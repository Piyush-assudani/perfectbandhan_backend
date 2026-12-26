const User = require('../models/user.model');
const { matchKundali, parseBirthTime } = require('./kundali');

// Email given to the skeleton account that /auth/set-password creates before onboarding.
const PLACEHOLDER_EMAIL = 'temp@sindhishadi.com';

// Indian mobile numbers, UPI handles and "phone: ..." style hints
const CONTACT_PATTERN = /(\b[6-9]\d{9}\b|@ybl\b|@okaxis\b|@okhdfc\b|@okicici\b|@paytm\b|@upi\b|(?:phone|mobile|whatsapp)\s*:?\s*[6-9]\d{9})/i;

const PHOTOS_AFTER_ACCEPT = 'Accepted Only';
const MAX_SUPER_INTERESTS_PER_DAY = 3;

const escapeRegex = (value) => String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const isObjectId = (value) => typeof value === 'string' && /^[0-9a-fA-F]{24}$/.test(value);

/** Admin rights come only from the signed token, never from a phone number match. */
const isAdminRequest = (req) => Boolean(req.user && req.user.isAdmin === true);

/** True until the user has submitted onboarding with their real details. */
const isIncompleteUser = (user) =>
  !user || !user.firstName || user.email === PLACEHOLDER_EMAIL;

function calculateAge(dob) {
  if (!dob) return null;
  const birth = dob instanceof Date ? dob : new Date(dob);
  if (isNaN(birth.getTime())) return null;
  const today = new Date();
  let age = today.getFullYear() - birth.getFullYear();
  const monthDiff = today.getMonth() - birth.getMonth();
  if (monthDiff < 0 || (monthDiff === 0 && today.getDate() < birth.getDate())) age--;
  return age;
}

/**
 * Profiles that are not connected yet are sent to the app with their _id in the `phone` field,
 * so every endpoint that takes a "targetPhone" accepts a phone number, an _id or a pbId.
 */
function userLookup(identifier) {
  const value = String(identifier || '').trim();
  if (isObjectId(value)) return { _id: value };
  if (/^PB-/i.test(value)) return { pbId: value.toUpperCase() };
  return { phone: value };
}

const findUserByIdentifier = (identifier) => User.findOne(userLookup(identifier));

// Fields a user may write on their own profile. Everything else (isDeveloper, adminRankScore,
// connects, password, blockedBy...) is server-controlled.
const EDITABLE_PROFILE_FIELDS = [
  'profileFor', 'gender', 'firstName', 'lastName', 'surname', 'email', 'caste', 'nukh', 'sindhiType',
  'dob', 'birthTime', 'birthPlace', 'height', 'weight', 'complexion', 'city', 'state', 'district',
  'properAddress', 'cityOfOrigin', 'maritalStatus', 'education', 'profession', 'professionSector',
  'company', 'jobPost', 'bio', 'incomeBracket', 'monthlyIncome', 'yearlyIncome',
  'fatherName', 'fatherStatus', 'fathersOccupation', 'motherName', 'motherStatus', 'mothersOccupation',
  'siblingsCount', 'siblingsDetails', 'familyType', 'aboutFamily', 'manglikStatus', 'otherGrah',
  'medicalFit', 'medicalIssue', 'liveWithFamily', 'liveWithWhom', 'ownHouse', 'housePhoto',
  'uploadedPhotos', 'hobbies', 'requirements', 'whatWeProvide', 'physicalDisability',
  'whatsappNumber', 'whatsappPrivacy', 'profileHidden', 'incomeHidden', 'photosVisibility',
  'partnerPreferences', 'notificationPrefs', 'prompts'
];

const ADMIN_EDITABLE_FIELDS = [
  ...EDITABLE_PROFILE_FIELDS,
  'phone', 'isActive', 'isSeriousSeeker', 'adminRankScore', 'connects', 'superLikes', 'compatibilityScore'
];

/** Copies only the allowed fields, dropping null/undefined and an empty dob. */
function pickFields(source, allowed) {
  const picked = {};
  for (const field of allowed) {
    const value = source ? source[field] : undefined;
    if (value === undefined || value === null) continue;
    if (field === 'dob' && (value === '' || isNaN(new Date(value).getTime()))) continue;
    picked[field] = value;
  }
  return picked;
}

/** Turns partnerPreferences into dotted paths so a partial update keeps the other preferences. */
function toUpdateSet(fields) {
  const { partnerPreferences, ...rest } = fields;
  if (partnerPreferences && typeof partnerPreferences === 'object' && !Array.isArray(partnerPreferences)) {
    for (const [key, value] of Object.entries(partnerPreferences)) {
      if (value !== undefined && value !== null) rest[`partnerPreferences.${key}`] = value;
    }
  }
  return rest;
}

/** Up to three question and answer pairs, as plain text. */
function cleanPrompts(prompts) {
  if (!Array.isArray(prompts)) return [];
  return prompts
    .filter((p) => p && typeof p.question === 'string' && typeof p.answer === 'string' && p.answer.trim())
    .map((p) => ({ question: p.question.trim().slice(0, 80), answer: p.answer.trim().slice(0, 200) }))
    .slice(0, 3);
}

/** The badge vouches for the main photo, so a new main photo has to be verified again. */
function verificationReset(user, fields) {
  if (!user || !Array.isArray(fields.uploadedPhotos)) return {};
  const status = user.verification && user.verification.status;
  const isSamePhoto = fields.uploadedPhotos[0] === (user.uploadedPhotos || [])[0];
  return status === 'verified' && !isSamePhoto ? { 'verification.status': 'none' } : {};
}

const recentSuperInterests = (user) =>
  (user.superInterestsAt || []).filter((date) => Date.now() - new Date(date).getTime() < DAY_MS);

const superInterestsLeft = (user) => Math.max(MAX_SUPER_INTERESTS_PER_DAY - recentSuperInterests(user).length, 0);

/** Main photo for places everyone can see. Empty when the member keeps photos for connections. */
const publicPhoto = (user) =>
  (user.photosVisibility === PHOTOS_AFTER_ACCEPT ? '' : (user.uploadedPhotos || []).find(Boolean)) || '';

/** How much two profiles have in common, from what both have actually filled in: a 0-100 score and why. */
function compatibilityWith(viewer, p) {
  if (!viewer) return { score: 0, reasons: [] };
  const prefs = viewer.partnerPreferences || {};
  const age = calculateAge(p.dob);
  const same = (a, b) => Boolean(a && b && String(a).trim().toLowerCase() === String(b).trim().toLowerCase());
  const hobbies = new Set((viewer.hobbies || []).map((h) => h.toLowerCase()));

  let score = 0;
  const reasons = [];
  if (age !== null && age >= (prefs.minAge || 18) && age <= (prefs.maxAge || 70)) {
    score += 35;
    if (prefs.minAge && prefs.maxAge) reasons.push(`In your age range, ${prefs.minAge} to ${prefs.maxAge}`);
  }
  if (same(viewer.city, p.city)) reasons.push(`Both live in ${p.city}`);
  else if (same(viewer.state, p.state)) reasons.push(`Both in ${p.state}`);
  if (same(viewer.state, p.state)) score += 20;
  if (same(viewer.city, p.city)) score += 10;
  if (same(viewer.maritalStatus, p.maritalStatus)) score += 15;
  if (viewer.caste && p.caste && !same(viewer.caste, p.caste)) { // same Nukh is traditionally avoided
    score += 10;
    reasons.push('Different Nukh');
  }
  const shared = (p.hobbies || []).filter((h) => hobbies.has(h.toLowerCase()));
  if (shared.length > 0) {
    score += 10;
    reasons.push(`Both enjoy ${shared.slice(0, 2).join(' and ')}`);
  }
  if (same(viewer.education, p.education)) reasons.push(`Both studied ${p.education}`);
  // Not professionSector: it has a default, so it says nothing about members who never chose one
  if (same(viewer.profession, p.profession)) reasons.push(`Same line of work: ${p.profession}`);
  return { score, reasons };
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** Deliberately rough, so nobody can follow when exactly a member is online. */
function activityLabel(p) {
  if (!p.lastActiveAt || p.profileHidden) return '';
  const age = Date.now() - new Date(p.lastActiveAt).getTime();
  if (age < DAY_MS) return 'Active today';
  if (age < 7 * DAY_MS) return 'Active this week';
  return '';
}

/** 36 guna matching, or which side still has to add a birth time. Null when it does not apply. */
function kundaliFor(viewer, p) {
  const genders = [viewer && viewer.gender, p.gender].sort().join();
  if (genders !== 'Female,Male') return null;
  const result = matchKundali(viewer, p);
  if (result) return result;
  return { score: null, missing: parseBirthTime(viewer.birthTime) === null || !viewer.dob ? 'you' : 'them' };
}

/**
 * Shape of a profile as other members see it. Contact details are included only when `isOwn`
 * or when the interest is mutually accepted.
 */
function serializeProfile(p, { interestStatus = 'none', isOwn = false, viewer = null, received = null } = {}) {
  const unlocked = isOwn || interestStatus === 'accepted';
  const id = p._id.toString();
  const hideIncome = p.incomeHidden && !isOwn;
  const photos = (p.uploadedPhotos || []).filter(Boolean);
  // 'incoming' means this member asked first, so the viewer may see who is asking
  const photosLocked =
    p.photosVisibility === PHOTOS_AFTER_ACCEPT && !unlocked && interestStatus !== 'incoming' && photos.length > 0;
  const isIncoming = interestStatus === 'incoming' && received;
  const compatibility = compatibilityWith(viewer, p);
  const kundali = kundaliFor(viewer, p);

  return {
    id,
    pbId: p.pbId || '',
    name: `${p.firstName || ''} ${p.lastName || ''}`.trim() || 'Member',
    age: calculateAge(p.dob),
    height: p.height || '',
    caste: p.caste || '',
    maritalStatus: p.maritalStatus || '',
    profession: p.profession || '',
    company: p.company || 'Self',
    location: p.location || '',
    education: p.education || '',
    bio: p.bio || '',
    compatibilityScore: compatibility.score,
    matchReasons: compatibility.reasons,
    kundali,
    kundaliScore: kundali ? kundali.score : null,
    activeStatus: activityLabel(p),
    hobbies: p.hobbies || [],
    initials: p.initials || '',
    fathersOccupation: p.fathersOccupation || '',
    incomeBracket: hideIncome ? 'Private' : (p.incomeBracket || ''),
    professionSector: p.professionSector || '',
    gradientColors: p.gradientColors && p.gradientColors.length ? p.gradientColors : ['#C5A059', '#DFBA73'],
    photos: photosLocked ? [] : photos,
    photosLocked,
    isVerified: Boolean(p.verification && p.verification.status === 'verified'),
    prompts: cleanPrompts(p.prompts),
    isSuperInterest: Boolean(isIncoming && received.isSuper),
    interestNote: (isIncoming && received.note) || '',
    // Locked profiles carry their id here: the app only uses it to address interest/block/report calls.
    phone: unlocked ? (p.phone || '') : id,
    whatsappNumber: unlocked ? (p.whatsappNumber || '') : (p.whatsappNumber ? '**********' : ''),
    whatsappPrivacy: unlocked ? 'public' : 'private',
    properAddress: unlocked ? (p.properAddress || '') : '',
    interestStatus,
    monthlyIncome: hideIncome ? 'Private' : (p.monthlyIncome || ''),
    yearlyIncome: hideIncome ? 'Private' : (p.yearlyIncome || ''),
    district: p.district || '',
    jobPost: p.jobPost || '',
    ownHouse: p.ownHouse || '',
    housePhoto: p.housePhoto || '',
    surname: p.surname || '',
    nukh: p.nukh || p.caste || '',
    requirements: p.requirements || '',
    whatWeProvide: p.whatWeProvide || '',
    physicalDisability: p.physicalDisability || '',
    complexion: p.complexion || '',
    weight: p.weight || '',
    fatherStatus: p.fatherStatus || 'Alive',
    motherStatus: p.motherStatus || 'Alive',
    mothersOccupation: p.mothersOccupation || '',
    siblingsCount: p.siblingsCount || '0',
    siblingsDetails: p.siblingsDetails || '',
    sindhiType: p.sindhiType || 'Sindhi Hindu',
    birthTime: p.birthTime || '',
    birthPlace: p.birthPlace || '',
    profileHidden: p.profileHidden || false,
    incomeHidden: p.incomeHidden || false,
    photosVisibility: p.photosVisibility || 'All Matches',
    isSeriousSeeker: p.isSeriousSeeker || false,
    isFallback: p.isFallback || false
  };
}

/** Interest status between the caller and every other phone in `interests`. */
function buildInterestStatusMap(interests, callerPhone) {
  const rank = { none: 0, incoming: 1, pending: 2, accepted: 3 };
  const statuses = new Map();
  for (const interest of interests) {
    const sentByCaller = interest.from_phone === callerPhone;
    const other = sentByCaller ? interest.to_phone : interest.from_phone;
    let status = 'none';
    if (interest.status === 'accepted') status = 'accepted';
    else if (interest.status === 'pending') status = sentByCaller ? 'pending' : 'incoming';
    if (rank[status] > rank[statuses.get(other) || 'none']) statuses.set(other, status);
  }
  return statuses;
}

/** Interests sent to the caller that are waiting for an answer, by sender phone. */
const receivedInterests = (interests, callerPhone) =>
  new Map(interests.filter((i) => i.to_phone === callerPhone && i.status === 'pending').map((i) => [i.from_phone, i]));

module.exports = {
  CONTACT_PATTERN,
  PHOTOS_AFTER_ACCEPT,
  MAX_SUPER_INTERESTS_PER_DAY,
  cleanPrompts,
  verificationReset,
  recentSuperInterests,
  superInterestsLeft,
  publicPhoto,
  receivedInterests,
  PLACEHOLDER_EMAIL,
  EDITABLE_PROFILE_FIELDS,
  ADMIN_EDITABLE_FIELDS,
  escapeRegex,
  isObjectId,
  isAdminRequest,
  isIncompleteUser,
  calculateAge,
  userLookup,
  findUserByIdentifier,
  pickFields,
  toUpdateSet,
  compatibilityWith,
  serializeProfile,
  buildInterestStatusMap
};
