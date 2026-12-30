const User = require('../models/user.model');
const generateUniquePbId = require('../utils/generatePbId');
const AppConfig = require('../models/config.model');
const https = require('https');
const bcrypt = require('bcryptjs');
const jwt = require('jsonwebtoken');

const Interest = require('../models/interest.model');
const Conversation = require('../models/conversation.model');
const Message = require('../models/message.model');
const Block = require('../models/block.model');
const Report = require('../models/report.model');
const Post = require('../models/post.model');
const Story = require('../models/story.model');
const Notification = require('../models/notification.model');
const PhoneLog = require('../models/phonelog.model');
const OnboardingProgress = require('../models/onboardingprogress.model');
const fcmService = require('../services/fcm.service');
const cloudinaryService = require('../services/cloudinary.service');
const cacheService = require('../services/cache.service');
const chatService = require('../services/chat.service');
const { purgeUserData } = require('../services/account.service');
const { notifyUser } = require('../services/notify.service');
const {
  CONTACT_PATTERN,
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
} = require('../utils/userHelpers');

const MAX_BOOSTED_PICKS = 3;
const BOOST_DURATION_MS = 24 * 60 * 60 * 1000;
const BOOST_COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

const DEFAULT_STORE_URL = 'https://play.google.com/store/apps/details?id=com.piyush.assudani';

const denyNonAdmin = (res) =>
  res.status(403).json({ status: 'error', message: 'Access denied. Admins only.' });

const findInterestsOf = (phone) =>
  Interest.find({ $or: [{ from_phone: phone }, { to_phone: phone }] }).lean();

/** Uploads any base64 photos in place and drops empty slots. */
async function processPhotoFields(fields) {
  if (typeof fields.housePhoto === 'string' && fields.housePhoto.startsWith('data:image/')) {
    fields.housePhoto = await cloudinaryService.uploadImage(fields.housePhoto);
  }
  if (Array.isArray(fields.uploadedPhotos)) {
    const photos = fields.uploadedPhotos.filter(
      (photo) => typeof photo === 'string' && /^(https?:\/\/|data:image\/)/.test(photo.trim())
    );
    fields.uploadedPhotos = await Promise.all(
      photos.map((photo) => (photo.startsWith('data:image/') ? cloudinaryService.uploadImage(photo) : photo.trim()))
    );
  }
}

exports.profileExists = async (phone) => {
  try {
    const user = await User.findOne({ phone });
    // Skeleton accounts created by setPassword do not count as profiles
    return !isIncompleteUser(user);
  } catch (error) {
    console.error('[User Controller profileExists Error]', error);
    return false;
  }
};

exports.getMyProfile = async (req, res) => {
  try {
    // A Google sign-up has no phone until onboarding is submitted: that is "no profile yet", not a bad session
    const user = req.user.phone ? await User.findOne({ phone: req.user.phone }) : null;
    if (!user) {
      return res.status(404).json({ status: 'error', message: 'Profile not found. Please complete onboarding.' });
    }
    const age = calculateAge(user.dob) || 0;

    return res.status(200).json({
      status: 'success',
      data: {
        id: user._id.toString(),
        pbId: user.pbId || '',
        isActive: user.isActive !== false,
        ...boostState(user),
        notificationPrefs: user.notificationPrefs || {},
        phone: user.phone,
        email: user.email === PLACEHOLDER_EMAIL ? '' : (user.email || ''),
        firstName: user.firstName || 'Member',
        lastName: user.lastName || '',
        name: `${user.firstName || 'Member'} ${user.lastName || ''}`.trim(),
        age,
        gender: user.gender || 'Male',
        height: user.height || '',
        city: user.city || '',
        state: user.state || '',
        location: user.location || '',
        maritalStatus: user.maritalStatus || '',
        education: user.education || '',
        profession: user.profession || '',
        company: user.company || '',
        incomeBracket: user.incomeBracket || '',
        dob: user.dob || null,
        birthTime: user.birthTime || '',
        birthPlace: user.birthPlace || '',
        nukh: user.nukh || user.caste || '',
        caste: user.caste || '',
        bio: user.bio || '',
        hobbies: user.hobbies || [],
        professionSector: user.professionSector || '',
        manglikStatus: user.manglikStatus || '',
        otherGrah: user.otherGrah || '',
        medicalFit: user.medicalFit || '',
        medicalIssue: user.medicalIssue || '',
        liveWithFamily: user.liveWithFamily || '',
        liveWithWhom: user.liveWithWhom || '',
        aboutFamily: user.aboutFamily || '',
        fatherName: user.fatherName || '',
        motherName: user.motherName || '',
        fathersOccupation: user.fathersOccupation || '',
        familyType: user.familyType || '',
        cityOfOrigin: user.cityOfOrigin || '',
        initials: user.initials || 'DA',
        photos: user.uploadedPhotos || [],
        gradientColors: user.gradientColors || [],
        profileHidden: user.profileHidden,
        incomeHidden: user.incomeHidden,
        photosVisibility: user.photosVisibility,
        prompts: cleanPrompts(user.prompts),
        verificationStatus: (user.verification && user.verification.status) || 'none',
        superInterestsLeft: superInterestsLeft(user),
        connects: user.connects,
        superLikes: user.superLikes,
        profileFor: user.profileFor,
        compatibilityScore: user.compatibilityScore,
        monthlyIncome: user.monthlyIncome || '',
        yearlyIncome: user.yearlyIncome || '',
        district: user.district || '',
        properAddress: user.properAddress || '',
        jobPost: user.jobPost || '',
        ownHouse: user.ownHouse || '',
        housePhoto: user.housePhoto || '',
        surname: user.surname || '',
        requirements: user.requirements || '',
        whatWeProvide: user.whatWeProvide || '',
        physicalDisability: user.physicalDisability || '',
        complexion: user.complexion || '',
        weight: user.weight || '',
        fatherStatus: user.fatherStatus || 'Alive',
        motherStatus: user.motherStatus || 'Alive',
        mothersOccupation: user.mothersOccupation || '',
        siblingsCount: user.siblingsCount || '0',
        siblingsDetails: user.siblingsDetails || '',
        sindhiType: user.sindhiType || 'Sindhi Hindu',
        whatsappNumber: user.whatsappNumber || '',
        whatsappPrivacy: user.whatsappPrivacy || 'private',
        whatsappRequests: user.whatsappRequests || [],
        whatsappApproved: user.whatsappApproved || [],
        partnerPreferences: user.partnerPreferences || {},
        astrologyInsight: user.astrologyInsight || null
      }
    });
  } catch (error) {
    console.error('[User Controller getMyProfile Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server failed to retrieve your profile.' });
  }
};

// POST /api/v1/user/boost (one free 24-hour boost every 30 days)
exports.activateBoost = async (req, res) => {
  try {
    const now = new Date();
    // The date check is part of the update, so two quick taps cannot use it twice
    const user = await User.findOneAndUpdate(
      {
        phone: req.user.phone,
        $or: [{ lastBoostAt: null }, { lastBoostAt: { $lte: new Date(now.getTime() - BOOST_COOLDOWN_MS) } }]
      },
      { $set: { lastBoostAt: now, boostedUntil: new Date(now.getTime() + BOOST_DURATION_MS) } },
      { returnDocument: 'after' }
    );
    if (user) {
      return res.status(200).json({ status: 'success', data: boostState(user) });
    }

    const existing = await User.findOne({ phone: req.user.phone });
    if (!existing) return res.status(404).json({ status: 'error', message: 'User not found.' });
    return res.status(409).json({
      status: 'error',
      message: 'You have already used your free boost.',
      data: boostState(existing)
    });
  } catch (error) {
    console.error('[User Controller activateBoost Error]', error);
    return res.status(500).json({ status: 'error', message: 'Could not start your boost. Please try again.' });
  }
};

const boostState = (user) => ({
  boostedUntil: user.boostedUntil || null,
  nextBoostAt: user.lastBoostAt ? new Date(user.lastBoostAt.getTime() + BOOST_COOLDOWN_MS) : null
});

exports.getProfile = async (phone) => {
  try {
    return await User.findOne({ phone });
  } catch (error) {
    console.error('[User Controller getProfile Error]', error);
    return null;
  }
};

exports.createProfile = async (req, res) => {
  try {
    // Only known profile fields are accepted, so a client can never set isDeveloper, rank or connects
    const fields = pickFields(req.body, EDITABLE_PROFILE_FIELDS);
    const isGoogleSignup = !req.user.phone && req.user.authProvider === 'google';

    let phone = req.user.phone;
    if (isGoogleSignup) {
      // The Google token has no phone yet, so the app sends it with onboarding
      phone = req.body.phone;
      if (typeof phone !== 'string' || !/^[6-9]\d{9}$/.test(phone)) {
        return res.status(400).json({ status: 'error', message: 'Valid 10-digit Indian mobile number starting with 6-9 is required.' });
      }
      fields.email = req.user.email;
    }
    if (!phone) {
      return res.status(401).json({ status: 'error', message: 'Unauthorized.' });
    }

    const existingUser = await User.findOne({ phone });
    if (isGoogleSignup && existingUser && existingUser.googleId !== req.user.googleId) {
      return res.status(403).json({
        status: 'error',
        message: 'This phone number is already registered to another account.'
      });
    }

    const isOnboarding = isIncompleteUser(existingUser);

    // Backward compatibility mappings
    if (!fields.lastName && fields.surname) fields.lastName = fields.surname;
    if (!fields.incomeBracket && fields.yearlyIncome) fields.incomeBracket = fields.yearlyIncome;
    if (fields.nukh) fields.caste = fields.nukh;

    if (isOnboarding) {
      const missingFields = ['profileFor', 'gender', 'firstName', 'lastName'].filter((field) => !fields[field]);
      if (missingFields.length > 0) {
        return res.status(400).json({
          status: 'error',
          message: `Validation failed. Missing required fields: ${missingFields.join(', ')}`
        });
      }
      // Clears the placeholder email, which is what marks the account as incomplete
      if (!fields.email || fields.email === PLACEHOLDER_EMAIL) fields.email = '';
    } else {
      // Gender and date of birth are fixed once the profile is complete. The placeholder values
      // that set-password writes must NOT be protected here, or every sign-up stays "Male, 2000-01-01".
      if (existingUser.gender) delete fields.gender;
      if (existingUser.dob) delete fields.dob;
      if (fields.email === '' || fields.email === PLACEHOLDER_EMAIL) delete fields.email;
      if (fields.firstName === '') delete fields.firstName;
      if (fields.lastName === '') delete fields.lastName;
    }

    // Derived values used by search
    if (fields.city !== undefined || fields.state !== undefined) {
      const city = fields.city !== undefined ? fields.city : (existingUser && existingUser.city);
      const state = fields.state !== undefined ? fields.state : (existingUser && existingUser.state);
      fields.location = [city, state].filter(Boolean).join(', ');
    }
    if (fields.firstName || fields.lastName) {
      const firstName = fields.firstName || (existingUser && existingUser.firstName) || '';
      const lastName = fields.lastName || (existingUser && existingUser.lastName) || '';
      fields.initials = `${firstName[0] || ''}${lastName[0] || ''}`.toUpperCase();
    }

    if (fields.prompts !== undefined) {
      fields.prompts = cleanPrompts(fields.prompts);
      if (fields.prompts.some((p) => CONTACT_PATTERN.test(p.answer))) {
        return res.status(400).json({ status: 'error', message: 'Please keep phone numbers and UPI ids out of your answers.' });
      }
    }

    await processPhotoFields(fields);

    let user;
    if (existingUser) {
      const update = { ...toUpdateSet(fields), ...verificationReset(existingUser, fields) };
      if (!existingUser.pbId) update.pbId = await generateUniquePbId();
      user = await User.findOneAndUpdate({ _id: existingUser._id }, { $set: update }, { returnDocument: 'after' });
    } else {
      user = await User.create({
        ...fields,
        phone,
        pbId: await generateUniquePbId(),
        ...(isGoogleSignup ? { googleId: req.user.googleId, authProvider: 'google' } : {})
      });
    }

    await cacheService.delete('adminAllUsers');

    // Posts and stories carry a copy of the main photo, which has to follow the photo privacy setting
    if (existingUser && fields.photosVisibility !== undefined && fields.photosVisibility !== existingUser.photosVisibility) {
      const authorPhoto = publicPhoto(user);
      await Promise.all([
        Post.updateMany({ authorPhone: phone }, { $set: { authorPhoto } }),
        Story.updateMany({ authorPhone: phone }, { $set: { authorPhoto } })
      ]);
    }

    if (isOnboarding && user.fcmToken) {
      fcmService
        .sendPushNotification(
          user.fcmToken,
          'Profile Completed! 🎉',
          `Welcome ${user.firstName}, your premium profile is now live. Let's find your Perfect Bandhan!`
        )
        .catch((err) => console.error('[Profile] Push failed:', err.message));
    }

    return res.status(200).json({
      status: 'success',
      message: 'Profile completed successfully and saved to database.',
      // The Google onboarding token expires in a day and has no phone, so hand out a normal session
      ...(isGoogleSignup ? { token: jwt.sign({ phone }, process.env.JWT_SECRET, { expiresIn: '30d' }) } : {}),
      data: {
        phone,
        name: `${user.firstName} ${user.lastName}`
      }
    });
  } catch (error) {
    console.error('[User Controller createProfile Error]', error);
    if (error.name === 'ValidationError' || error.name === 'CastError') {
      return res.status(400).json({ status: 'error', message: error.message });
    }
    return res.status(500).json({ status: 'error', message: 'Server failed to save your profile. Please try again.' });
  }
};

// GET /api/v1/user/profile/:id
exports.getProfileById = async (req, res) => {
  try {
    const profileId = req.params.id;
    if (!isObjectId(profileId) && !/^PB-/i.test(profileId)) {
      return res.status(404).json({ status: 'error', message: 'Profile not found' });
    }
    const p = await User.findOne(userLookup(profileId)).select('-password').lean();
    const callerPhone = req.user.phone;
    const isOwn = Boolean(p && callerPhone && p.phone === callerPhone);
    const isBlocked = Boolean(
      p && ((p.blockedBy || []).includes(callerPhone) || (p.blockedUsers || []).includes(callerPhone))
    );

    if (!p || (!isOwn && (isBlocked || p.isActive === false))) {
      return res.status(404).json({ status: 'error', message: 'Profile not found' });
    }

    const interests = await findInterestsOf(callerPhone);
    const statuses = buildInterestStatusMap(interests, callerPhone);
    const received = receivedInterests(interests, callerPhone).get(p.phone);
    const interestStatus = statuses.get(p.phone) || 'none';
    const viewer = isOwn ? null : await User.findOne({ phone: callerPhone }).lean();
    const profile = serializeProfile(p, { interestStatus, isOwn, viewer, received });

    if (!isOwn && interestStatus !== 'accepted') {
      return res.status(403).json({
        status: 'locked',
        message: 'This profile is locked. Send an interest request and wait for mutual acceptance to view contact details and chat.',
        data: profile
      });
    }

    return res.status(200).json({ status: 'success', data: profile });
  } catch (error) {
    console.error('[User Controller getProfileById Error]', error);
    return res.status(500).json({ status: 'error', message: 'Failed to fetch profile' });
  }
};

/** Heights are stored as text like 5'4", so a cm range becomes the list of matching texts. */
function heightsBetween(minCm, maxCm) {
  if (!(minCm > 0) || !(maxCm >= minCm)) return null; // older profiles hold text here: no filter
  const min = Math.round(minCm / 2.54);
  const max = Math.round(maxCm / 2.54);
  if (min <= 54 && max >= 84) return null; // slider at both ends means any height
  return Array.from({ length: max - min + 1 }, (_, i) => `${Math.floor((min + i) / 12)}'${(min + i) % 12}"`);
}

/** Members the caller may be shown at all: right gender, visible, not blocked or reported. */
function visibleTo(caller, callerPhone) {
  // Without a profile (e.g. the admin account) fall back to the "Male" view
  const oppositeGender = !caller || !caller.gender || caller.gender === 'Male' ? 'Female' : 'Male';
  const excludedPhones = [callerPhone, ...((caller && caller.blockedUsers) || []), ...((caller && caller.blockedBy) || [])];
  return [
    {
      gender: oppositeGender,
      profileHidden: { $ne: true },
      isActive: { $ne: false },
      phone: { $nin: excludedPhones },
      reportedBy: { $ne: callerPhone },
      firstName: { $nin: ['', null] },
      email: { $ne: PLACEHOLDER_EMAIL }
    },
    { maritalStatus: { $ne: 'Married' } }
  ];
}

// GET /api/v1/user/profile/:id/similar
exports.getSimilarProfiles = async (req, res) => {
  try {
    const callerPhone = req.user.phone;
    const [caller, target] = await Promise.all([
      User.findOne({ phone: callerPhone }).lean(),
      isObjectId(req.params.id) ? User.findById(req.params.id).lean() : null
    ]);
    if (!caller || !target || target.gender === caller.gender) return res.status(200).json({ status: 'success', data: [] });

    const interests = await findInterestsOf(callerPhone);
    const statuses = buildInterestStatusMap(interests, callerPhone);
    const handled = [...statuses].filter(([, status]) => status !== 'none').map(([phone]) => phone);
    const conditions = [...visibleTo(caller, callerPhone), { phone: { $nin: [...handled, target.phone] } }];
    if (target.dob) {
      const born = new Date(target.dob).getTime();
      const range = 4 * 365.25 * 24 * 60 * 60 * 1000;
      conditions.push({ dob: { $gte: new Date(born - range), $lte: new Date(born + range) } });
    }
    const candidates = await User.find({ $and: conditions })
      .select('-password')
      .sort({ activityScore: -1, _id: -1 })
      .limit(100)
      .lean();

    const weights = { city: 3, state: 2, education: 2, profession: 2, maritalStatus: 1, sindhiType: 1 };
    const likeness = (p) =>
      Object.entries(weights).reduce((sum, [field, weight]) => sum + (p[field] && p[field] === target[field] ? weight : 0), 0);
    const data = candidates
      .sort((a, b) => likeness(b) - likeness(a))
      .slice(0, 8)
      .map((p) => serializeProfile(p, { viewer: caller }));
    return res.status(200).json({ status: 'success', data });
  } catch (error) {
    console.error('[User Controller getSimilarProfiles Error]', error);
    return res.status(500).json({ status: 'error', message: 'Could not load similar profiles.' });
  }
};

// GET /api/v1/user/shortlist
exports.getShortlist = async (req, res) => {
  try {
    const callerPhone = req.user.phone;
    const caller = await User.findOne({ phone: callerPhone }).lean();
    if (!caller) return res.status(404).json({ status: 'error', message: 'User not found.' });

    const ids = (caller.shortlist || []).filter(isObjectId);
    if (ids.length === 0) return res.status(200).json({ status: 'success', data: [] });

    const interests = await findInterestsOf(callerPhone);
    const statuses = buildInterestStatusMap(interests, callerPhone);
    const received = receivedInterests(interests, callerPhone);
    const users = await User.find({
      _id: { $in: ids },
      isActive: { $ne: false },
      blockedBy: { $ne: callerPhone },
      blockedUsers: { $ne: callerPhone }
    }).lean();
    const data = users
      // A member who went private is shown only to people they are in touch with
      .filter((p) => !p.profileHidden || ['accepted', 'incoming'].includes(statuses.get(p.phone)))
      .sort((a, b) => ids.indexOf(b._id.toString()) - ids.indexOf(a._id.toString()))
      .map((p) => serializeProfile(p, {
        interestStatus: statuses.get(p.phone) || 'none',
        viewer: caller,
        received: received.get(p.phone)
      }));
    return res.status(200).json({ status: 'success', data });
  } catch (error) {
    console.error('[User Controller getShortlist Error]', error);
    return res.status(500).json({ status: 'error', message: 'Could not load your shortlist.' });
  }
};

const MAX_SHORTLIST = 500;

// PUT /api/v1/user/shortlist/:id  { isShortlisted }
exports.updateShortlist = async (req, res) => {
  try {
    const { id } = req.params;
    if (!isObjectId(id)) return res.status(400).json({ status: 'error', message: 'Invalid profile.' });

    if (req.body.isShortlisted === false) {
      await User.updateOne({ phone: req.user.phone }, { $pull: { shortlist: id } });
      return res.status(200).json({ status: 'success' });
    }
    const [caller, target] = await Promise.all([User.findOne({ phone: req.user.phone }), User.findById(id)]);
    if (!caller || !target) return res.status(404).json({ status: 'error', message: 'Profile not found.' });
    if (caller.shortlist.length >= MAX_SHORTLIST) {
      return res.status(400).json({ status: 'error', message: `You can shortlist up to ${MAX_SHORTLIST} profiles.` });
    }
    await User.updateOne({ _id: caller._id }, { $addToSet: { shortlist: id } });
    return res.status(200).json({ status: 'success' });
  } catch (error) {
    console.error('[User Controller updateShortlist Error]', error);
    return res.status(500).json({ status: 'error', message: 'Could not update your shortlist.' });
  }
};

const SEARCH_SORTS = {
  new: { createdAt: -1, _id: -1 },
  active: { lastActiveAt: -1, _id: -1 }
};
const MAX_MATCH_SORTED = 300;

// GET /api/v1/user/profiles (Filtered, Paginated & Gender-Segregated Feed)
exports.getProfiles = async (req, res) => {
  try {
    if (!req.user || !req.user.phone) {
      return res.status(401).json({
        status: 'error',
        message: 'Unauthorized. Authentication token is missing.'
      });
    }

    const callerPhone = req.user.phone;
    const caller = await User.findOne({ phone: callerPhone })
      .select('phone gender dob city state caste maritalStatus hobbies blockedUsers blockedBy partnerPreferences')
      .lean();

    // Repeated query params arrive as arrays; use the last value
    const param = (name) => {
      const raw = req.query[name];
      const value = Array.isArray(raw) ? raw[raw.length - 1] : raw;
      return typeof value === 'string' ? value.trim() : '';
    };
    const contains = (value) => ({ $regex: escapeRegex(value), $options: 'i' });

    const isRecommendations = param('recommendations') === 'true';
    const interests = await findInterestsOf(callerPhone);
    const statuses = buildInterestStatusMap(interests, callerPhone);
    const received = receivedInterests(interests, callerPhone);
    const limitVal = Math.min(Math.max(parseInt(param('limit'), 10) || 10, 1), 50);
    const offsetVal = Math.max(parseInt(param('offset'), 10) || 0, 0);

    const baseConditions = () => visibleTo(caller, callerPhone);

    const ageCondition = (minAge, maxAge) => {
      const today = new Date();
      const yearsAgo = (years) => new Date(today.getFullYear() - years, today.getMonth(), today.getDate());
      const dob = {};
      if (minAge > 0) dob.$lte = yearsAgo(minAge);
      if (maxAge > 0) dob.$gt = yearsAgo(maxAge + 1);
      return Object.keys(dob).length > 0 ? { dob } : null;
    };

    // Filters the user picked explicitly. These are never relaxed.
    const filters = [];
    const explicitAge = ageCondition(parseInt(param('min_age'), 10), parseInt(param('max_age'), 10));
    if (explicitAge) filters.push(explicitAge);
    if (param('city')) filters.push({ location: contains(param('city')) });
    if (param('exclude_nukh')) {
      const nukh = escapeRegex(param('exclude_nukh'));
      filters.push({ caste: { $not: new RegExp(`^${nukh}$`, 'i') } });
      filters.push({ lastName: { $not: new RegExp(`^${nukh}$`, 'i') } });
    }
    if (param('profession')) {
      const profession = contains(param('profession'));
      filters.push({ $or: [{ professionSector: profession }, { profession }] });
    }
    if (param('incomeBracket')) filters.push({ incomeBracket: contains(param('incomeBracket')) });
    if (param('maritalStatus')) filters.push({ maritalStatus: param('maritalStatus') });
    if (param('education')) {
      const levels = param('education').split(',').map((e) => e.trim()).filter(Boolean);
      if (levels.length > 0) filters.push({ $or: levels.map((level) => ({ education: contains(level) })) });
    }
    if (param('sindhiType')) filters.push({ sindhiType: contains(param('sindhiType')) });
    if (param('verified') === 'true') filters.push({ 'verification.status': 'verified' });
    if (param('with_photo') === 'true') filters.push({ 'uploadedPhotos.0': { $exists: true } });
    const daysAgo = (name) => {
      const days = parseInt(param(name), 10);
      return days > 0 ? new Date(Date.now() - Math.min(days, 365) * 24 * 60 * 60 * 1000) : null;
    };
    if (daysAgo('active_days')) filters.push({ lastActiveAt: { $gte: daysAgo('active_days') } });
    if (daysAgo('new_days')) filters.push({ createdAt: { $gte: daysAgo('new_days') } });
    const heightRange = heightsBetween(Number(param('min_height')), Number(param('max_height')));
    if (heightRange) filters.push({ height: { $in: heightRange } });
    if (/^PB-/i.test(param('search'))) {
      filters.push({ pbId: param('search').toUpperCase() });
    } else if (param('search')) {
      // Every word must match, so "Riya Lalwani" and "Riya Pune" both work
      for (const word of param('search').split(/\s+/)) {
        const match = contains(word);
        filters.push({ $or: [{ firstName: match }, { lastName: match }, { surname: match }, { location: match }] });
      }
    }

    let profiles = [];
    let count = 0;

    if (isRecommendations) {
      // Daily picks is a single random batch, so there is nothing after the first page
      if (offsetVal === 0) {
        // Daily picks is for new people: skip anyone already connected or waiting for a reply
        const handled = [...statuses].filter(([, status]) => status === 'accepted' || status === 'pending');
        const candidates = [...baseConditions(), { phone: { $nin: handled.map(([phone]) => phone) } }, ...filters];
        const preferences = [];
        const prefs = (caller && caller.partnerPreferences) || {};
        if (!explicitAge) {
          const prefAge = ageCondition(parseInt(prefs.minAge, 10), parseInt(prefs.maxAge, 10));
          if (prefAge) preferences.push(prefAge);
        }
        if (!param('city') && prefs.state && prefs.state !== 'Not set') {
          const state = String(prefs.state).replace('- All', '').trim();
          if (state) preferences.push({ location: contains(state) });
        }
        if (Array.isArray(prefs.maritalStatus) && prefs.maritalStatus.length > 0) {
          preferences.push({ maritalStatus: { $in: prefs.maritalStatus } });
        }
        const heights = heightsBetween(Number(prefs.minHeight), Number(prefs.maxHeight));
        if (heights) preferences.push({ height: { $in: heights } });

        const sample = (conditions, size) =>
          User.aggregate([
            { $match: { $and: conditions } },
            { $sort: { adminRankScore: -1, isSeriousSeeker: -1, activityScore: -1 } },
            { $limit: 150 }, // Only sample from the top 150 active profiles
            { $sample: { size } },
            { $project: { password: 0 } }
          ]);

        // Boosted members come first, a few at a time so the feed stays varied
        const pick = async (conditions, size) => {
          const boosted = await sample(
            [...conditions, { boostedUntil: { $gt: new Date() } }],
            Math.min(MAX_BOOSTED_PICKS, size)
          );
          if (boosted.length === size) return boosted;
          const rest = await sample([...conditions, { _id: { $nin: boosted.map((p) => p._id) } }], size - boosted.length);
          return [...boosted, ...rest];
        };

        profiles = await pick([...candidates, ...preferences], limitVal);

        // Saved preferences can be too strict: top up with profiles outside them,
        // while still respecting everything the user filtered for on screen.
        if (preferences.length > 0 && profiles.length < limitVal) {
          const extra = await pick(
            [...candidates, { _id: { $nin: profiles.map((p) => p._id) } }],
            limitVal - profiles.length
          );
          profiles = [...profiles, ...extra.map((p) => ({ ...p, isFallback: true }))];
        }
        count = profiles.length;
      }
    } else {
      const query = { $and: [...baseConditions(), ...filters] };
      count = await User.countDocuments(query);
      const isMatchSort = param('sort') === 'match';
      profiles = await User.find(query)
        .select('-password')
        // _id keeps the order stable so pages never repeat or skip a profile
        .sort(Object.hasOwn(SEARCH_SORTS, param('sort'))
          ? SEARCH_SORTS[param('sort')]
          : { adminRankScore: -1, isSeriousSeeker: -1, activityScore: -1, createdAt: -1, _id: -1 })
        .skip(isMatchSort ? 0 : offsetVal)
        .limit(isMatchSort ? MAX_MATCH_SORTED : limitVal)
        .lean();
      if (isMatchSort) {
        // The score depends on who is looking, so the database cannot sort by it
        count = Math.min(count, MAX_MATCH_SORTED);
        profiles = profiles
          .map((p) => ({ p, score: compatibilityWith(caller, p).score }))
          .sort((a, b) => b.score - a.score)
          .slice(offsetVal, offsetVal + limitVal)
          .map(({ p }) => p);
      }
    }

    const data = profiles.map((p) =>
      serializeProfile(p, {
        interestStatus: statuses.get(p.phone) || 'none',
        viewer: caller,
        received: received.get(p.phone)
      })
    );

    return res.status(200).json({
      status: 'success',
      count,
      limit: limitVal,
      offset: offsetVal,
      data
    });
  } catch (error) {
    console.error('[User Controller getProfiles Error]', error);
    return res.status(500).json({
      status: 'error',
      message: 'Server failed to query profiles.'
    });
  }
};

// Helper function to update serious seeker score on reply
const updateSeriousSeekerScore = async (phone, interestCreatedAt) => {
  try {
    const repliedIn24h = interestCreatedAt && Date.now() - new Date(interestCreatedAt).getTime() <= 24 * 60 * 60 * 1000;
    const user = await User.findOneAndUpdate(
      { phone },
      { $inc: { activityScore: 10, totalInterestsRepliedIn24h: repliedIn24h ? 1 : 0 } },
      { returnDocument: 'after' }
    );
    // Serious Seeker threshold: Activity Score > 50 and replied in 24h >= 2
    if (user && !user.isSeriousSeeker && user.activityScore > 50 && user.totalInterestsRepliedIn24h >= 2) {
      await User.updateOne({ phone }, { $set: { isSeriousSeeker: true } });
    }
  } catch (error) {
    console.error('[Anti-Ghosting System] Failed to update serious seeker score:', error);
  }
};

/** Marks both directions as accepted, which is what unlocks chat and contact details. */
const connectUsers = (phoneA, phoneB) =>
  Promise.all(
    [[phoneA, phoneB], [phoneB, phoneA]].map(([from_phone, to_phone]) =>
      Interest.findOneAndUpdate(
        { from_phone, to_phone },
        { $set: { status: 'accepted' } },
        { upsert: true, returnDocument: 'after' }
      )
    )
  );

// POST /api/v1/user/interest (Send or accept interest)
exports.sendInterest = async (req, res) => {
  try {
    const callerPhone = req.user.phone;
    if (!callerPhone) {
      return res.status(401).json({ status: 'error', message: 'Unauthorized. Authentication token is missing.' });
    }
    if (!req.body.toPhone) {
      return res.status(400).json({ status: 'error', message: 'Target profile phone number is required.' });
    }

    const [caller, target] = await Promise.all([
      User.findOne({ phone: callerPhone }),
      findUserByIdentifier(req.body.toPhone)
    ]);
    if (!target || target.isActive === false) {
      return res.status(404).json({ status: 'error', message: 'Profile not found.' });
    }
    if (!caller) {
      return res.status(404).json({ status: 'error', message: 'Please complete your profile first.' });
    }
    const toPhone = target.phone;
    if (callerPhone === toPhone) {
      return res.status(400).json({ status: 'error', message: 'You cannot send interest to yourself.' });
    }
    if ((caller.blockedUsers || []).includes(toPhone) || (target.blockedUsers || []).includes(callerPhone)) {
      return res.status(403).json({ status: 'error', message: 'You cannot send interest to this profile.' });
    }

    const [sent, received] = await Promise.all([
      Interest.findOne({ from_phone: callerPhone, to_phone: toPhone }),
      Interest.findOne({ from_phone: toPhone, to_phone: callerPhone })
    ]);

    if ((sent && sent.status === 'accepted') || (received && received.status === 'accepted')) {
      return res.status(200).json({ status: 'success', message: 'You are already connected.', interestStatus: 'accepted' });
    }

    const isSuper = req.body.isSuper === true;
    const note = isSuper && typeof req.body.note === 'string' ? req.body.note.trim().slice(0, 200) : '';
    if (CONTACT_PATTERN.test(note)) {
      return res.status(400).json({ status: 'error', message: 'Please keep phone numbers and UPI ids out of your note.' });
    }

    // They already asked (even if the caller declined earlier): this is the mutual yes
    if (received) {
      await connectUsers(callerPhone, toPhone);
      await updateSeriousSeekerScore(callerPhone, received.createdAt);
      await notifyUser(target, 'matches', {
        title: "It's a match! 💛",
        body: `${caller.firstName} aur aap ab connected hain. Chat aur contact details unlock ho gaye.`,
        type: 'match',
        data: { fromUserId: caller._id.toString(), status: 'accepted' }
      });
      return res.status(200).json({
        status: 'success',
        message: 'Mutual interest accepted! WhatsApp contact details unlocked.',
        interestStatus: 'accepted'
      });
    }

    const isNewSuper = isSuper && !(sent && sent.isSuper);
    if (isNewSuper) {
      const recent = recentSuperInterests(caller);
      if (recent.length >= MAX_SUPER_INTERESTS_PER_DAY) {
        return res.status(429).json({
          status: 'limit_reached',
          message: `You can send ${MAX_SUPER_INTERESTS_PER_DAY} super interests a day. A normal interest has no limit.`
        });
      }
      await User.updateOne({ _id: caller._id }, { $set: { superInterestsAt: [...recent, new Date()] } });
    }

    if (sent && isNewSuper) await Interest.updateOne({ _id: sent._id }, { $set: { isSuper: true, note } });
    // Someone who declined is not disturbed again, and the sender is not told
    const shouldNotify = !sent || (isNewSuper && sent.status === 'pending');
    if (!sent) {
      await Interest.create({ from_phone: callerPhone, to_phone: toPhone, status: 'pending', isSuper, note });
      await User.updateOne({ phone: toPhone }, { $inc: { totalInterestsReceived: 1 } });
    }
    if (shouldNotify) {
      await notifyUser(target, 'matches', {
        title: isSuper ? 'You got a super interest ⭐' : 'New interest received ❤️',
        body: isSuper
          ? `${caller.firstName} ko aapki profile bahut pasand aayi. Likes tab mein dekhein.`
          : `${caller.firstName} ne aapki profile mein interest dikhaya hai. Likes tab mein dekhein.`,
        type: 'interest',
        data: { fromUserId: caller._id.toString(), status: 'pending' }
      });
    }

    return res.status(200).json({
      status: 'success',
      message: 'Interest request sent successfully.',
      interestStatus: 'pending'
    });
  } catch (error) {
    // Double tap: the other request already created the same interest
    if (error.code === 11000) {
      return res.status(200).json({ status: 'success', message: 'Interest request sent successfully.', interestStatus: 'pending' });
    }
    console.error('[User Controller sendInterest Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server failed to record interest.' });
  }
};

// POST /api/v1/user/interest/cancel (Cancel pending interest)
exports.cancelInterest = async (req, res) => {
  try {
    if (!req.user || !req.user.phone) {
      return res.status(401).json({ status: 'error', message: 'Unauthorized. Authentication token is missing.' });
    }

    const callerPhone = req.user.phone;
    const { targetPhone } = req.body;

    if (!targetPhone) {
      return res.status(400).json({ status: 'error', message: 'targetPhone is required.' });
    }

    const target = await findUserByIdentifier(targetPhone);
    // A declined request still shows as pending to the sender, so it can be withdrawn too
    const deleted = target && await Interest.findOneAndDelete({
      from_phone: callerPhone,
      to_phone: target.phone,
      status: { $in: ['pending', 'rejected'] }
    });

    if (!deleted) {
      return res.status(404).json({ status: 'error', message: 'Pending interest request not found.' });
    }

    return res.status(200).json({
      status: 'success',
      message: 'Interest request cancelled successfully.',
      interestStatus: 'none'
    });
  } catch (error) {
    console.error('[User Controller cancelInterest Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server failed to cancel interest.' });
  }
};


/** Profiles whose interest status with the caller is `wantedStatus`, without blocked or disabled users. */
async function profilesWithStatus(callerPhone, wantedStatus, interests = null) {
  const all = interests || await findInterestsOf(callerPhone);
  const statuses = buildInterestStatusMap(all, callerPhone);
  const received = receivedInterests(all, callerPhone);
  const phones = [...statuses].filter(([, status]) => status === wantedStatus).map(([phone]) => phone);
  if (phones.length === 0) return [];
  const viewer = await User.findOne({ phone: callerPhone }).lean();
  const users = await User.find({
    phone: { $in: phones },
    isActive: { $ne: false },
    blockedBy: { $ne: callerPhone },
    blockedUsers: { $ne: callerPhone }
  }).lean();
  const newest = new Map();
  for (const interest of all) {
    const other = interest.from_phone === callerPhone ? interest.to_phone : interest.from_phone;
    newest.set(other, Math.max(newest.get(other) || 0, new Date(interest.updatedAt || 0).getTime()));
  }
  return users
    .sort((a, b) => newest.get(b.phone) - newest.get(a.phone))
    .map((user) => serializeProfile(user, { interestStatus: wantedStatus, viewer, received: received.get(user.phone) }))
    .sort((a, b) => Number(b.isSuperInterest) - Number(a.isSuperInterest));
}

// GET /api/v1/user/interests (Get interests by type: incoming, sent, accepted)
exports.getInterests = async (req, res) => {
  try {
    const callerPhone = req.user.phone;
    if (!callerPhone) {
      return res.status(401).json({ status: 'error', message: 'Unauthorized. Authentication token is missing.' });
    }

    const wantedStatus = { sent: 'pending', accepted: 'accepted' }[req.query.type] || 'incoming';
    const data = await profilesWithStatus(callerPhone, wantedStatus);
    return res.status(200).json({ status: 'success', data });
  } catch (error) {
    console.error('[User Controller getInterests Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server failed to query interests.' });
  }
};

// POST /api/v1/user/interest/accept (Accept incoming interest request)
exports.acceptInterest = async (req, res) => {
  try {
    const callerPhone = req.user.phone;
    if (!callerPhone) {
      return res.status(401).json({ status: 'error', message: 'Unauthorized. Authentication token is missing.' });
    }
    if (!req.body.fromPhone) {
      return res.status(400).json({ status: 'error', message: 'Sender profile phone number is required.' });
    }

    const sender = await findUserByIdentifier(req.body.fromPhone);
    const interest = sender &&
      await Interest.findOne({ from_phone: sender.phone, to_phone: callerPhone, status: 'pending' });
    if (!interest) {
      return res.status(404).json({ status: 'error', message: 'Pending interest request not found.' });
    }

    await connectUsers(callerPhone, sender.phone);
    await updateSeriousSeekerScore(callerPhone, interest.createdAt);

    const caller = await User.findOne({ phone: callerPhone });
    await notifyUser(sender, 'matches', {
      title: 'Interest accepted! 🎉',
      body: `Badhai ho! ${(caller && caller.firstName) || 'Kisi'} ne aapka interest accept kar liya hai. Ab aap chat kar sakte hain.`,
      type: 'match',
      data: { fromUserId: caller ? caller._id.toString() : '', status: 'accepted' }
    });

    return res.status(200).json({
      status: 'success',
      message: 'Interest accepted successfully! WhatsApp contact details unlocked.',
      interestStatus: 'accepted'
    });
  } catch (error) {
    console.error('[User Controller acceptInterest Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server failed to accept interest.' });
  }
};

exports.getAllUsersAdmin = async (req, res) => {
  try {
    if (!isAdminRequest(req)) return denyNonAdmin(res);

    const cacheKey = 'adminAllUsers';
    const cachedUsers = await cacheService.get(cacheKey);
    if (cachedUsers) {
      return res.status(200).json({ status: 'success', data: cachedUsers });
    }

    const users = await User.find({})
      .select('-password -verificationOtp -otpExpiresAt -fcmToken')
      .sort({ createdAt: -1 })
      .lean();
    await cacheService.set(cacheKey, users, 30);

    return res.status(200).json({ status: 'success', data: users });
  } catch (error) {
    console.error('[User Controller getAllUsersAdmin Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server failed to retrieve user list.' });
  }
};

// POST /api/v1/user/password
exports.changePassword = async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
      return res.status(400).json({ status: 'error', message: 'Current password and new password are required.' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ status: 'error', message: 'New password must be at least 6 characters.' });
    }

    const user = await User.findOne({ phone: req.user.phone });
    if (!user) {
      return res.status(404).json({ status: 'error', message: 'User profile not found.' });
    }

    const dbPassword = user.password || '';
    const isValid = /^\$2[aby]\$/.test(dbPassword)
      ? await bcrypt.compare(currentPassword, dbPassword)
      : Boolean(dbPassword) && currentPassword === dbPassword; // legacy plaintext
    if (!isValid) {
      return res.status(400).json({ status: 'error', message: 'Incorrect current password.' });
    }

    await User.updateOne({ _id: user._id }, { $set: { password: await bcrypt.hash(newPassword, 10) } });
    return res.status(200).json({ status: 'success', message: 'Password changed successfully.' });
  } catch (error) {
    console.error('[User Controller changePassword Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server failed to change password.' });
  }
};

function sendChatError(res, error, fallbackMessage) {
  if (error instanceof chatService.ChatError) {
    return res.status(error.httpStatus).json({ status: error.status, message: error.message });
  }
  console.error('[Chat Error]', error);
  return res.status(500).json({ status: 'error', message: fallbackMessage });
}

// GET /api/v1/user/chat/:targetUserId
exports.getChatMessages = async (req, res) => {
  try {
    const data = await chatService.getMessages({
      callerPhone: req.user.phone,
      targetUserId: req.params.targetUserId,
      page: req.query.page,
      limit: req.query.limit
    });
    return res.status(200).json({ status: 'success', data });
  } catch (error) {
    return sendChatError(res, error, 'Server failed to load messages.');
  }
};

// POST /api/v1/user/chat/send
exports.sendChatMessage = async (req, res) => {
  try {
    const data = await chatService.sendMessage({
      callerPhone: req.user.phone,
      targetUserId: req.body.targetUserId,
      text: req.body.text,
      image: req.body.image,
      replyToId: req.body.replyToId
    });
    return res.status(200).json({ status: 'success', data });
  } catch (error) {
    return sendChatError(res, error, 'Server failed to send message.');
  }
};

// POST /api/v1/user/chat/message/:id/react  { emoji } (the same emoji again removes it)
exports.reactToMessage = async (req, res) => {
  try {
    const data = await chatService.reactToMessage({
      callerPhone: req.user.phone,
      messageId: req.params.id,
      emoji: req.body.emoji
    });
    return res.status(200).json({ status: 'success', data });
  } catch (error) {
    return sendChatError(res, error, 'Could not add your reaction.');
  }
};

// DELETE /api/v1/user/chat/message/:id
exports.deleteMessage = async (req, res) => {
  try {
    const data = await chatService.deleteMessage({ callerPhone: req.user.phone, messageId: req.params.id });
    return res.status(200).json({ status: 'success', data });
  } catch (error) {
    return sendChatError(res, error, 'Could not delete the message.');
  }
};

// POST /api/v1/user/admin/push
exports.adminBroadcastPush = async (req, res) => {
  try {
    if (!isAdminRequest(req)) return denyNonAdmin(res);

    const { message, title } = req.body;
    if (!message) {
      return res.status(400).json({ status: 'error', message: 'Message is required.' });
    }

    const heading = title || 'Perfect Bandhan';
    await Notification.create({ title: heading, body: message, targetPhone: null, type: 'info' });
    const deviceCount = await fcmService.broadcast(heading, message);

    return res.status(200).json({
      status: 'success',
      message: `Broadcast queued for ${deviceCount} devices.`
    });
  } catch (error) {
    console.error('[User Controller adminBroadcastPush Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server failed to broadcast notification.' });
  }
};

// PUT /api/v1/user/admin/user/:userId
exports.adminEditUser = async (req, res) => {
  try {
    if (!isAdminRequest(req)) return denyNonAdmin(res);

    const user = await findUserByIdentifier(req.params.userId);
    if (!user) {
      return res.status(404).json({ status: 'error', message: 'User not found.' });
    }

    const fields = pickFields(req.body, ADMIN_EDITABLE_FIELDS);
    if (fields.phone !== undefined && !/^[6-9]\d{9}$/.test(fields.phone)) {
      return res.status(400).json({ status: 'error', message: 'Valid 10-digit Indian mobile number starting with 6-9 is required.' });
    }
    if (fields.city !== undefined || fields.state !== undefined) {
      fields.location = [fields.city ?? user.city, fields.state ?? user.state].filter(Boolean).join(', ');
    }
    if (fields.firstName || fields.lastName) {
      const first = fields.firstName || user.firstName || '';
      const last = fields.lastName || user.lastName || '';
      fields.initials = `${first[0] || ''}${last[0] || ''}`.toUpperCase();
    }
    // An admin filling in a skeleton account completes it, so it must lose the placeholder email
    if (user.email === PLACEHOLDER_EMAIL && fields.email === undefined && fields.firstName && fields.firstName !== 'New') {
      fields.email = '';
    }
    await processPhotoFields(fields);
    if (fields.prompts !== undefined) fields.prompts = cleanPrompts(fields.prompts);
    await User.updateOne({ _id: user._id }, { $set: { ...toUpdateSet(fields), ...verificationReset(user, fields) } });

    // Interests, blocks, posts and stories are keyed by phone, so they have to follow a number change
    if (fields.phone && fields.phone !== user.phone) {
      const from = user.phone;
      const to = fields.phone;
      await Promise.all([
        Interest.updateMany({ from_phone: from }, { $set: { from_phone: to } }),
        Interest.updateMany({ to_phone: from }, { $set: { to_phone: to } }),
        Block.updateMany({ blockerPhone: from }, { $set: { blockerPhone: to } }),
        Block.updateMany({ blockedPhone: from }, { $set: { blockedPhone: to } }),
        Post.updateMany({ authorPhone: from }, { $set: { authorPhone: to } }),
        Story.updateMany({ authorPhone: from }, { $set: { authorPhone: to } }),
        ...['blockedUsers', 'blockedBy', 'reportedBy', 'visitedBy', 'contactViewedBy'].map((list) =>
          User.updateMany({ [list]: from }, { $set: { [`${list}.$`]: to } })
        )
      ]);
    }

    await cacheService.delete('adminAllUsers');
    return res.status(200).json({
      status: 'success',
      message: 'User profile updated successfully by Admin.'
    });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(400).json({ status: 'error', message: 'This phone number is already used by another account.' });
    }
    if (error.name === 'CastError' || error.name === 'ValidationError') {
      return res.status(400).json({ status: 'error', message: error.message });
    }
    console.error('[User Controller adminEditUser Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server failed to update user profile.' });
  }
};

// PUT /api/v1/user/admin/change-password
exports.adminChangePassword = async (req, res) => {
  try {
    if (!isAdminRequest(req)) return denyNonAdmin(res);

    // Developer accounts are admins with their own login, so they change their own password
    const adminPhone = process.env.ADMIN_PHONE;
    if (req.user.phone !== adminPhone) return exports.changePassword(req, res);

    const { currentPassword, newPassword } = req.body;
    if (typeof currentPassword !== 'string' || typeof newPassword !== 'string' || !currentPassword || !newPassword) {
      return res.status(400).json({ status: 'error', message: 'Current password and new password are required.' });
    }
    if (newPassword.length < 6) {
      return res.status(400).json({ status: 'error', message: 'New password must be at least 6 characters.' });
    }

    const adminRecord = await User.findOne({ phone: adminPhone });
    const isValid = adminRecord && adminRecord.adminPasswordSet
      ? await bcrypt.compare(currentPassword, adminRecord.password)
      : currentPassword === process.env.ADMIN_PASSWORD;
    if (!isValid) {
      return res.status(400).json({ status: 'error', message: 'Incorrect current admin password.' });
    }

    const password = await bcrypt.hash(newPassword, 10);
    if (adminRecord) {
      await User.updateOne({ _id: adminRecord._id }, { $set: { password, adminPasswordSet: true } });
    } else {
      await User.create({
        phone: adminPhone,
        profileFor: 'Self',
        gender: 'Male',
        firstName: 'Admin',
        lastName: 'Account',
        email: 'admin@perfectbandhan.in',
        profileHidden: true, // never shown to members
        password,
        adminPasswordSet: true
      });
    }

    return res.status(200).json({ status: 'success', message: 'Admin password updated successfully.' });
  } catch (error) {
    console.error('[User Controller adminChangePassword Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server failed to update admin password.' });
  }
};

exports.getConversations = async (req, res) => {
  try {
    await chatService.assertChatEnabled();

    const callerPhone = req.user.phone;
    const caller = await User.findOne({ phone: callerPhone });
    if (!caller) {
      return res.status(404).json({ status: 'error', message: 'User not found.' });
    }

    const [chats, connected] = await Promise.all([
      Conversation.find({ participants: caller._id }).lean(),
      profilesWithStatus(callerPhone, 'accepted')
    ]);

    const unread = await Message.find({ receiverId: caller._id, status: { $ne: 'read' } }).select('senderId').lean();
    const unreadFrom = (userId) => unread.filter((m) => m.senderId.toString() === userId).length;

    // Most recent conversation first, then connections that have not chatted yet
    const chatByUser = new Map();
    for (const chat of chats) {
      const otherId = chat.participants.map(String).find((id) => id !== caller._id.toString());
      if (otherId) chatByUser.set(otherId, chat);
    }
    const lastActivity = (profile) => {
      const chat = chatByUser.get(profile.id);
      return chat ? new Date(chat.updatedAt).getTime() : 0;
    };
    const data = connected
      .sort((a, b) => lastActivity(b) - lastActivity(a))
      .map((profile) => ({
        ...profile,
        lastMessage: (chatByUser.get(profile.id) || {}).lastMessage || '',
        lastMessageAt: (chatByUser.get(profile.id) || {}).updatedAt || null,
        unreadCount: unreadFrom(profile.id)
      }));

    return res.status(200).json({ status: 'success', data });
  } catch (error) {
    return sendChatError(res, error, 'Server failed to retrieve chat list.');
  }
};

// ─── App Version & Update Management ─────────────────────────────────────────

const OLDEST_SUPPORTED_VERSION = '2.0.0';

function newerVersion(a, b) {
  const parse = (v) => String(v || '').split('.').map((part) => parseInt(part, 10) || 0);
  const [left, right] = [parse(a), parse(b)];
  for (let i = 0; i < Math.max(left.length, right.length); i++) {
    const diff = (left[i] || 0) - (right[i] || 0);
    if (diff !== 0) return diff > 0 ? a : b;
  }
  return a;
}

// GET /api/v1/user/app-config  (Public - client checks this on startup)
exports.getAppConfig = async (req, res) => {
  try {
    const cacheKey = 'appConfig';
    const cachedConfig = await cacheService.get(cacheKey);
    if (cachedConfig) {
      return res.status(200).json({ status: 'success', data: cachedConfig });
    }

    // Get the first (and only) config document, or return defaults
    let config = await AppConfig.findOne({});
    if (!config) {
      config = await AppConfig.create({});
    }
    
    const configData = {
      latestVersion: config.latestVersion,
      minVersion: config.minVersion,
      // The app compares itself against these two. V1 stays blocked whatever the admin saves, and
      // versions above that are blocked only while "force update" is on.
      currentVersion: newerVersion(config.latestVersion, OLDEST_SUPPORTED_VERSION),
      minimumVersion: config.forceUpdate
        ? newerVersion(config.minVersion, OLDEST_SUPPORTED_VERSION)
        : OLDEST_SUPPORTED_VERSION,
      forceUpdate: Boolean(config.forceUpdate),
      updateMessage: config.updateMessage || "A critical update is required. Please update the app from the Play Store to continue.",
      // Older config documents were saved with a package name that does not exist on the Play Store
      downloadUrl: !config.downloadUrl || config.downloadUrl.includes('com.perfectbandhan.app')
        ? DEFAULT_STORE_URL
        : config.downloadUrl,
      chatComingSoon: config.chatComingSoon || false,
      isMaintenanceMode: config.isMaintenanceMode || false,
      maintenanceMessage: config.maintenanceMessage || 'Software under maintenance, come back later.',
      globalBannerEnabled: config.globalBannerEnabled || false,
      globalBannerMessage: config.globalBannerMessage || 'Welcome to Perfect Bandhan!',
      globalBannerImageUrl: config.globalBannerImageUrl || '',
    };
    
    // Short TTL: each PM2 worker has its own memory cache that an admin update cannot clear
    await cacheService.set(cacheKey, configData, 60);

    return res.status(200).json({
      status: 'success',
      data: configData
    });
  } catch (error) {
    console.error('[User Controller getAppConfig Error]', error);
    return res.status(500).json({ status: 'error', message: 'Failed to retrieve app config.' });
  }
};

// PUT /api/v1/user/admin/app-config  (Admin only)
exports.updateAppConfig = async (req, res) => {
  try {
    if (!isAdminRequest(req)) return denyNonAdmin(res);

    const { 
      latestVersion, minVersion, forceUpdate, updateMessage, downloadUrl,
      isMaintenanceMode, maintenanceMessage,
      globalBannerEnabled, globalBannerMessage, globalBannerImageUrl,
      developerBypassPassword, chatComingSoon
    } = req.body;

    const updateFields = {};
    if (latestVersion !== undefined) updateFields.latestVersion = latestVersion;
    if (minVersion !== undefined) updateFields.minVersion = minVersion;
    if (forceUpdate !== undefined) updateFields.forceUpdate = Boolean(forceUpdate);
    if (updateMessage !== undefined) updateFields.updateMessage = updateMessage;
    if (downloadUrl !== undefined) updateFields.downloadUrl = downloadUrl;
    
    if (isMaintenanceMode !== undefined) updateFields.isMaintenanceMode = Boolean(isMaintenanceMode);
    if (maintenanceMessage !== undefined) updateFields.maintenanceMessage = maintenanceMessage;
    if (globalBannerEnabled !== undefined) updateFields.globalBannerEnabled = Boolean(globalBannerEnabled);
    if (globalBannerMessage !== undefined) updateFields.globalBannerMessage = globalBannerMessage;
    if (developerBypassPassword !== undefined) updateFields.developerBypassPassword = developerBypassPassword;
    if (chatComingSoon !== undefined) updateFields.chatComingSoon = Boolean(chatComingSoon);

    // Handle Image Upload for Banner
    if (globalBannerImageUrl !== undefined) {
      if (String(globalBannerImageUrl).startsWith('data:image/')) {
        // Upload to Cloudinary
        const url = await cloudinaryService.uploadImage(globalBannerImageUrl);
        updateFields.globalBannerImageUrl = url;
      } else {
        updateFields.globalBannerImageUrl = globalBannerImageUrl;
      }
    }

    // Upsert: create if not exists, update if exists
    const config = await AppConfig.findOneAndUpdate(
      {},
      { $set: updateFields },
      { upsert: true, returnDocument: 'after' }
    );

    await cacheService.delete('appConfig'); // Invalidate config cache
    
    console.log(`[Admin] App config updated:`, updateFields);
    return res.status(200).json({
      status: 'success',
      message: 'App version config updated successfully.',
      data: config
    });
  } catch (error) {
    console.error('[User Controller updateAppConfig Error]', error);
    return res.status(500).json({ status: 'error', message: 'Failed to update app config.' });
  }
};

// POST /api/v1/user/fcm-token
exports.updateFcmToken = async (req, res) => {
  try {
    if (!req.user || !req.user.phone) {
      return res.status(401).json({ status: 'error', message: 'Unauthorized.' });
    }

    const { fcmToken } = req.body;
    if (typeof fcmToken !== 'string') {
      return res.status(400).json({ status: 'error', message: 'FCM token is required.' });
    }

    const user = await User.findOne({ phone: req.user.phone });
    if (!fcmToken) {
      // Empty token clears push registration on logout
      if (user && user.fcmToken) {
        await User.updateOne({ _id: user._id }, { $set: { fcmToken: '' } });
      }
      return res.status(200).json({ status: 'success', message: 'FCM token cleared.' });
    }
    if (user && user.fcmToken !== fcmToken) {
      // One device, one account: after switching accounts the previous one must stop getting pushes here
      await User.updateMany({ fcmToken, _id: { $ne: user._id } }, { $set: { fcmToken: '' } });
      await User.updateOne({ _id: user._id }, { $set: { fcmToken } });
    }

    return res.status(200).json({
      status: 'success',
      message: 'FCM token updated successfully.'
    });
  } catch (error) {
    console.error('[User Controller updateFcmToken Error]', error);
    return res.status(500).json({ status: 'error', message: 'Failed to update FCM token.' });
  }
};

exports.deleteAccount = async (req, res) => {
  try {
    const userPhone = req.user.phone;
    if (!userPhone) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    
    // Hard delete, including chats, posts, stories and interests
    const deletedUser = await User.findOneAndDelete({ phone: userPhone });
    if (!deletedUser) {
      console.warn(`[User Controller] User ${userPhone} not found during deletion. Treating as success for idempotent logout.`);
      return res.status(200).json({ status: 'success', message: 'Account permanently deleted.' });
    }
    
    await purgeUserData(deletedUser);
    
    console.log(`[User Controller] Account deleted for user: ${deletedUser._id}`);
    return res.status(200).json({ status: 'success', message: 'Account permanently deleted.' });
  } catch (error) {
    console.error('[User Controller] Error deleting account:', error);
    return res.status(500).json({ status: 'error', message: 'Failed to delete account' });
  }
};

exports.updatePartnerPreferences = async (req, res) => {
  try {
    const userPhone = req.user.phone;
    const preferences = req.body;
    
    if (!userPhone) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    
    await User.findOneAndUpdate(
      { phone: userPhone },
      { $set: toUpdateSet({ partnerPreferences: preferences }) }
    );
    
    return res.status(200).json({ status: 'success', message: 'Preferences updated.' });
  } catch (error) {
    console.error('[User Controller] Error updating preferences:', error);
    return res.status(500).json({ status: 'error', message: 'Failed to update preferences' });
  }
};

exports.updateHobbies = async (req, res) => {
  try {
    const userPhone = req.user.phone;
    const { hobbies } = req.body;
    
    if (!userPhone) return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    
    await User.findOneAndUpdate(
      { phone: userPhone },
      { $set: { hobbies: hobbies || [] } }
    );
    
    return res.status(200).json({ status: 'success', message: 'Hobbies updated.' });
  } catch (error) {
    console.error('[User Controller] Error updating hobbies:', error);
    return res.status(500).json({ status: 'error', message: 'Failed to update hobbies' });
  }
};

// GET /api/v1/user/activity
exports.getActivity = async (req, res) => {
  try {
    const callerPhone = req.user.phone;
    const user = await User.findOne({ phone: callerPhone }).lean();
    if (!user) return res.status(404).json({ status: 'error', message: 'User not found' });

    const interests = await findInterestsOf(callerPhone);
    const statuses = buildInterestStatusMap(interests, callerPhone);

    const visitorsOf = async (phones) => {
      const visitors = await User.find({
        phone: { $in: (phones || []).filter((phone) => phone !== callerPhone) },
        isActive: { $ne: false },
        blockedBy: { $ne: callerPhone },
        blockedUsers: { $ne: callerPhone }
      }).lean();
      return visitors.map((p) => serializeProfile(p, { interestStatus: statuses.get(p.phone) || 'none', viewer: user }));
    };

    const [profileVisitsList, contactViewsList, sentInterests, acceptedInterests] = await Promise.all([
      visitorsOf(user.visitedBy),
      visitorsOf(user.contactViewedBy),
      profilesWithStatus(callerPhone, 'pending', interests),
      profilesWithStatus(callerPhone, 'accepted', interests)
    ]);

    return res.status(200).json({
      status: 'success',
      data: {
        profileVisits: user.profileVisits || 0,
        contactViews: user.contactViews || 0,
        profileVisitsList,
        contactViewsList,
        sentInterests,
        acceptedInterests
      }
    });
  } catch (error) {
    console.error('[User Controller getActivity Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server error' });
  }
};

// POST /api/v1/user/track-activity
exports.trackActivity = async (req, res) => {
  try {
    const { targetPhone, type } = req.body;
    if (!targetPhone || !type) {
      return res.status(400).json({ status: 'error', message: 'Missing fields' });
    }
    
    const target = await findUserByIdentifier(targetPhone);
    // Looking at your own profile is not a visit
    if (!target || target.phone === req.user.phone) {
      return res.status(200).json({ status: 'success' });
    }

    if (type === 'profile_visit') {
      await User.updateOne({ _id: target._id }, { 
        $inc: { profileVisits: 1 },
        $addToSet: { visitedBy: req.user.phone }
      });
    } else if (type === 'contact_view') {
      await User.updateOne({ _id: target._id }, { 
        $inc: { contactViews: 1 },
        $addToSet: { contactViewedBy: req.user.phone }
      });
    }
    
    return res.status(200).json({ status: 'success' });
  } catch (error) {
    console.error('[User Controller trackActivity Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server error' });
  }
};

// --- MODERATION ---

// POST /api/v1/user/block
exports.blockUser = async (req, res) => {
  try {
    const callerPhone = req.user.phone;
    const { targetPhone, reason, details } = req.body;

    if (!targetPhone || !reason) {
      return res.status(400).json({ status: 'error', message: 'Target phone and reason are required.' });
    }

    const [caller, target] = await Promise.all([
      User.findOne({ phone: callerPhone }),
      findUserByIdentifier(targetPhone)
    ]);
    if (!target) {
      return res.status(404).json({ status: 'error', message: 'User not found.' });
    }
    if (target.phone === callerPhone) {
      return res.status(400).json({ status: 'error', message: 'You cannot block yourself.' });
    }

    await Promise.all([
      User.updateOne(
        { phone: callerPhone },
        { $addToSet: { blockedUsers: target.phone }, $pull: { chatConnections: target._id.toString() } }
      ),
      User.updateOne(
        { _id: target._id },
        {
          $addToSet: { blockedBy: callerPhone },
          ...(caller ? { $pull: { chatConnections: caller._id.toString() } } : {})
        }
      ),
      Block.findOneAndUpdate(
        { blockerPhone: callerPhone, blockedPhone: target.phone },
        { $set: { reason, details: details || '' } },
        { upsert: true, returnDocument: 'after' }
      )
    ]);

    return res.status(200).json({ status: 'success', message: 'User blocked successfully.' });
  } catch (error) {
    console.error('[User Controller blockUser Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server error' });
  }
};

// POST /api/v1/user/unblock
exports.unblockUser = async (req, res) => {
  try {
    const callerPhone = req.user.phone;
    const { targetPhone } = req.body;
    
    if (!targetPhone) return res.status(400).json({ status: 'error', message: 'Target phone required.' });
    
    const target = await findUserByIdentifier(targetPhone);
    const phone = target ? target.phone : String(targetPhone);
    await Promise.all([
      User.updateOne({ phone: callerPhone }, { $pull: { blockedUsers: phone } }),
      User.updateOne({ phone }, { $pull: { blockedBy: callerPhone } }),
      // Posts and stories are hidden based on these records, so they have to go as well
      Block.deleteMany({ blockerPhone: callerPhone, blockedPhone: phone })
    ]);
    
    return res.status(200).json({ status: 'success', message: 'User unblocked successfully.' });
  } catch (error) {
    console.error('[User Controller unblockUser Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server error' });
  }
};

// GET /api/v1/user/blocked
exports.getBlockedUsers = async (req, res) => {
  try {
    const callerPhone = req.user.phone;
    const caller = await User.findOne({ phone: callerPhone }).lean();
    if (!caller) return res.status(404).json({ status: 'error', message: 'User not found' });
    
    const blockedPhones = caller.blockedUsers || [];
    const users = await User.find({ phone: { $in: blockedPhones } }).lean();
    
    const formatted = users.map(p => ({
      id: p._id.toString(),
      name: `${p.firstName} ${p.lastName}`,
      phone: p._id.toString(), // accepted by /unblock, without exposing the number
      location: p.location,
      photos: (p.uploadedPhotos || []).filter(Boolean)
    }));
    
    return res.status(200).json({ status: 'success', data: formatted });
  } catch (error) {
    console.error('[User Controller getBlockedUsers Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server error' });
  }
};

// POST /api/v1/user/report
exports.reportUser = async (req, res) => {
  try {
    const callerPhone = req.user.phone;
    const { targetPhone, reason, details, chatDump } = req.body;
    
    if (!targetPhone || !reason) {
      return res.status(400).json({ status: 'error', message: 'Target phone and reason are required.' });
    }
    
    const target = await findUserByIdentifier(targetPhone);
    if (!target) {
      return res.status(404).json({ status: 'error', message: 'User not found.' });
    }
    const newReport = new Report({
      reporterPhone: callerPhone,
      reportedPhone: target.phone,
      reason,
      details,
      chatDump: chatDump || []
    });
    await newReport.save();
    
    return res.status(200).json({ status: 'success', message: 'User reported successfully.' });
  } catch (error) {
    console.error('[User Controller reportUser Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server error' });
  }
};

// GET /api/v1/user/reports (Admin)
exports.getReports = async (req, res) => {
  try {
    if (!isAdminRequest(req)) return denyNonAdmin(res);
    const reports = await Report.find().sort({ createdAt: -1 }).lean();
    return res.status(200).json({ status: 'success', data: reports });
  } catch (error) {
    console.error('[User Controller getReports Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server error' });
  }
};

// GET /api/v1/user/blocks (Admin)
exports.getBlocks = async (req, res) => {
  try {
    if (!isAdminRequest(req)) return denyNonAdmin(res);
    const blocks = await Block.find().sort({ createdAt: -1 }).lean();
    return res.status(200).json({ status: 'success', data: blocks });
  } catch (error) {
    console.error('[User Controller getBlocks Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server error' });
  }
};


exports.adminDeleteUser = async (req, res) => {
  try {
    if (!isAdminRequest(req)) return denyNonAdmin(res);

    const deletedUser = isObjectId(req.params.userId) ? await User.findByIdAndDelete(req.params.userId) : null;
    if (!deletedUser) {
      return res.status(404).json({ status: 'error', message: 'User not found' });
    }
    await purgeUserData(deletedUser);

    return res.status(200).json({ status: 'success', message: 'User permanently deleted.' });
  } catch (error) {
    console.error('[Admin] Error deleting user:', error);
    return res.status(500).json({ status: 'error', message: 'Internal server error.' });
  }
};

// POST /api/v1/user/interest/reject
exports.rejectInterest = async (req, res) => {
  try {
    const callerPhone = req.user.phone;
    if (!callerPhone) {
      return res.status(401).json({ status: 'error', message: 'Unauthorized. Authentication token is missing.' });
    }
    if (!req.body.fromPhone) {
      return res.status(400).json({ status: 'error', message: 'Sender profile phone number is required.' });
    }

    const other = await findUserByIdentifier(req.body.fromPhone);
    if (!other) {
      return res.status(404).json({ status: 'error', message: 'Interest request not found.' });
    }

    const pending = await Interest.findOneAndUpdate(
      { from_phone: other.phone, to_phone: callerPhone, status: 'pending' },
      { $set: { status: 'rejected' } }
    );
    if (pending) {
      await updateSeriousSeekerScore(callerPhone, pending.createdAt);
      return res.status(200).json({
        status: 'success',
        message: 'Interest rejected successfully.',
        interestStatus: 'rejected'
      });
    }

    // "Remove" on an existing connection: drop both directions so chat and contacts lock again
    const removed = await Interest.deleteMany({
      status: 'accepted',
      $or: [
        { from_phone: other.phone, to_phone: callerPhone },
        { from_phone: callerPhone, to_phone: other.phone }
      ]
    });
    if (removed.deletedCount > 0) {
      return res.status(200).json({ status: 'success', message: 'Connection removed.', interestStatus: 'none' });
    }

    return res.status(404).json({ status: 'error', message: 'Interest request not found.' });
  } catch (error) {
    console.error('[User Controller rejectInterest Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server failed to reject interest.' });
  }
};


// GET /api/v1/user/chat/icebreakers/:targetPhone
exports.getIcebreakers = async (req, res) => {
  try {
    if (!req.user || !req.user.phone) {
      return res.status(401).json({ status: 'error', message: 'Unauthorized.' });
    }

    const callerPhone = req.user.phone;
    const { targetPhone } = req.params;

    if (!targetPhone) {
      return res.status(400).json({ status: 'error', message: 'targetPhone is required.' });
    }

    const callerProfile = await User.findOne({ phone: callerPhone });
    const targetProfile = await findUserByIdentifier(targetPhone);

    if (!callerProfile || !targetProfile) {
      return res.status(404).json({ status: 'error', message: 'Profiles not found.' });
    }
    
    let icebreakers = [];
    
    if (process.env.GEMINI_API_KEY) {
      try {
        const { GoogleGenAI } = require('@google/genai');
        const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
        
        const prompt = `You are an expert AI matchmaker helping two users start a conversation.
        User A (Sender): ${callerProfile.gender}, ${calculateAge(callerProfile.dob) || 'unknown'} yrs old, lives in ${callerProfile.city}. Works as ${callerProfile.profession}. Hobbies/Bio: ${callerProfile.bio}
        User B (Receiver): ${targetProfile.gender}, ${calculateAge(targetProfile.dob) || 'unknown'} yrs old, lives in ${targetProfile.city}. Works as ${targetProfile.profession}. Hobbies/Bio: ${targetProfile.bio}
        
        Find common ground and write exactly 3 natural, polite, and slightly modern conversation starters (icebreakers) that User A can send to User B.
        Do not use emojis. Output ONLY a valid JSON array of strings. No markdown formatting, just the raw JSON array.`;
        
        const result = await ai.models.generateContent({
            model: 'gemini-2.5-flash',
            contents: prompt
        });
        
        let text = result.text.trim();
        // Remove markdown formatting if any
        text = text.replace(/```json/g, '').replace(/```/g, '').trim();
        
        const parsed = JSON.parse(text);
        icebreakers = Array.isArray(parsed) ? parsed.filter((line) => typeof line === 'string') : [];
      } catch (aiError) {
        console.error('[Gemini AI Icebreakers Error]', aiError.message);
      }
    }
    
    // Fallback if AI fails or key not present
    if (!icebreakers || icebreakers.length === 0) {
       icebreakers = [
         `Hi ${targetProfile.firstName}, how is your work going these days?`,
         `Hello! I really liked your profile. Would love to connect and know more about you.`,
         targetProfile.city
           ? `Jai Jhulelal! I see you're from ${targetProfile.city}. I'd love to chat!`
           : `Jai Jhulelal! I'd love to chat with you.`
       ];
    }

    return res.status(200).json({
      status: 'success',
      icebreakers
    });
  } catch (error) {
    console.error('[User Controller getIcebreakers Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server failed to generate icebreakers.' });
  }
};

exports.requestWhatsappUnlock = async (req, res) => {
  try {
    const callerPhone = req.user.phone;
    const { targetUserId } = req.body;
    
    const caller = await User.findOne({ phone: callerPhone });
    const target = await findUserByIdentifier(targetUserId);
    
    if (!target || !caller) return res.status(404).json({ status: 'error', message: 'User not found' });
    
    await User.updateOne({ _id: target._id }, { $addToSet: { whatsappRequests: caller._id } });
    
    return res.status(200).json({ status: 'success', message: 'Request sent successfully' });
  } catch (error) {
    console.error('[User Controller requestWhatsappUnlock Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server error' });
  }
};

exports.approveWhatsappUnlock = async (req, res) => {
  try {
    const callerPhone = req.user.phone;
    const { requesterUserId } = req.body;
    
    if (!isObjectId(requesterUserId)) {
      return res.status(400).json({ status: 'error', message: 'Invalid user id.' });
    }
    await User.updateOne(
      { phone: callerPhone },
      { $pull: { whatsappRequests: requesterUserId }, $addToSet: { whatsappApproved: requesterUserId } }
    );

    return res.status(200).json({ status: 'success', message: 'Request approved' });
  } catch (error) {
    console.error('[User Controller approveWhatsappUnlock Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server error' });
  }
};

// POST /api/v1/user/astrology-insight
exports.getAstrologyInsight = async (req, res) => {
  try {
    const callerPhone = req.user.phone;
    let { dob, birthTime, birthPlace } = req.body;
    const user = await User.findOne({ phone: callerPhone });
    
    if (!user) {
      return res.status(404).json({ status: 'error', message: 'User not found' });
    }

    let updated = false;
    if (dob && isNaN(new Date(dob).getTime())) {
      return res.status(400).json({ status: 'error', message: 'Invalid date of birth.' });
    }
    // The saved date of birth is fixed; a different one is only used for this reading
    if (dob && !user.dob) { user.dob = new Date(dob); updated = true; }
    else if (!dob) { dob = user.dob; }

    if (birthTime) { user.birthTime = birthTime; updated = true; }
    else { birthTime = user.birthTime; }

    if (birthPlace) { user.birthPlace = birthPlace; updated = true; }
    else { birthPlace = user.birthPlace; }

    if (updated) {
      await user.save({ validateBeforeSave: false });
    }

    if (!dob || !birthTime || !birthPlace) {
      return res.status(400).json({ status: 'error', message: 'Incomplete birth details.' });
    }

    const dobStr = new Date(dob).toLocaleDateString('en-GB');

    const prompt = `You are an expert astrologer. The user was born on ${dobStr} at ${birthTime} in ${birthPlace}. 
Give a premium, positive astrological personality insight strictly formatted as a 5-point bulleted list in both English and Hindi.
The 5 points must be:
1. Personality
2. Career
3. Relationship
4. Health
5. Future

Provide the response in JSON format exactly like this:
{
  "english": "1. Personality: ...\\n2. Career: ...\\n3. Relationship: ...\\n4. Health: ...\\n5. Future: ...",
  "hindi": "1. व्यक्तित्व: ...\\n2. करियर: ...\\n3. रिश्ते: ...\\n4. स्वास्थ्य: ...\\n5. भविष्य: ..."
}`;

    const apiKey = process.env.GROQ_API_KEY;
    if (!apiKey) {
      return res.status(503).json({ status: 'error', message: 'Astrology insights are not available right now.' });
    }

    const postData = JSON.stringify({
      model: 'llama-3.1-8b-instant',
      messages: [{ role: 'user', content: prompt }],
      response_format: { type: "json_object" },
      temperature: 0.7
    });

    const options = {
      hostname: 'api.groq.com',
      path: '/openai/v1/chat/completions',
      method: 'POST',
      headers: {
        'Authorization': `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(postData)
      }
    };

    const dataRaw = await new Promise((resolve, reject) => {
      const req = https.request(options, (res) => {
        let body = '';
        res.on('data', chunk => body += chunk);
        res.on('end', () => resolve({ status: res.statusCode, body }));
      });
      req.on('error', reject);
      req.write(postData);
      req.end();
    });

    let data;
    try {
      data = JSON.parse(dataRaw.body);
    } catch (e) {
      console.error("Groq JSON Parse Error:", e);
      return res.status(500).json({ status: 'error', message: 'Invalid response from AI.' });
    }

    if (dataRaw.status !== 200) {
       console.error("Groq Error:", data);
       return res.status(500).json({ status: 'error', message: 'Failed to fetch AI insights.' });
    }

    let result;
    try {
       result = JSON.parse(data.choices[0].message.content);
    } catch(e) {
       result = { english: data.choices[0].message.content, hindi: "Hindi version unavailable." };
    }

    user.astrologyInsight = result;
    await user.save({ validateBeforeSave: false });

    return res.status(200).json({ status: 'success', data: result });
  } catch (error) {
    console.error('[User Controller getAstrologyInsight Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server error' });
  }
};

exports.getPhoneLogs = async (req, res) => {
  try {
    if (!isAdminRequest(req)) return denyNonAdmin(res);

    const logs = await PhoneLog.find().sort({ createdAt: -1 }).limit(500);
    return res.status(200).json({ status: 'success', data: logs });
  } catch (error) {
    console.error('[Admin] Get Phone Logs Error:', error);
    return res.status(500).json({ status: 'error', message: 'Server error' });
  }
};

/** Drafts are only used for drop-off analytics; base64 photos would bloat every document. */
function withoutImages(data) {
  const isImage = (value) => typeof value === 'string' && value.startsWith('data:image/');
  return Object.fromEntries(
    Object.entries(data && typeof data === 'object' ? data : {}).map(([key, value]) => {
      if (Array.isArray(value)) return [key, value.filter((item) => !isImage(item))];
      return [key, isImage(value) ? '' : value];
    })
  );
}

exports.updateOnboardingProgress = async (req, res) => {
  try {
    const { step, stepName, data } = req.body;
    let phone = req.user.phone;
    
    // In case of google login, phone is inside the data payload
    if (!phone && req.user.authProvider === 'google' && data && data.phone) {
        phone = data.phone;
    }
    
    if (!phone) {
        return res.status(400).json({ status: 'error', message: 'Phone number is required.' });
    }

    const progress = await OnboardingProgress.findOneAndUpdate(
      { phone },
      { 
        currentStep: Number(step) || 0,
        stepName: stepName || '',
        data: withoutImages(data),
        lastActiveAt: new Date()
      },
      { upsert: true, returnDocument: 'after' }
    );

    res.json({ status: 'success', data: { currentStep: progress.currentStep } });
  } catch (error) {
    console.error('[User Controller updateOnboardingProgress Error]', error);
    res.status(500).json({ status: 'error', message: 'Internal server error' });
  }
};

exports.getOnboardingProgress = async (req, res) => {
  try {
    if (!isAdminRequest(req)) return denyNonAdmin(res);

    const records = await OnboardingProgress.find().sort({ lastActiveAt: -1 }).limit(100);
    res.json({ status: 'success', data: records });
  } catch (error) {
    console.error('[User Controller getOnboardingProgress Error]', error);
    res.status(500).json({ status: 'error', message: 'Internal server error' });
  }
};

exports.createDeveloperAccount = async (req, res) => {
  try {
    if (!isAdminRequest(req)) return denyNonAdmin(res);

    const { phone, password, firstName, lastName, gender } = req.body;
    if (!phone || !password || !firstName || !lastName || !gender) {
      return res.status(400).json({ status: 'error', message: 'All fields are required.' });
    }

    if (!/^[6-9]\d{9}$/.test(phone) || password.length < 6) {
      return res.status(400).json({ status: 'error', message: 'Enter a valid mobile number and a password of at least 6 characters.' });
    }

    const existingUser = await User.findOne({ phone });
    if (existingUser) {
      return res.status(400).json({ status: 'error', message: 'Phone number already registered.' });
    }

    const hashedPassword = await bcrypt.hash(password, 10);

    const newUser = new User({
      phone,
      pbId: await generateUniquePbId(),
      password: hashedPassword,
      firstName,
      lastName,
      gender,
      isDeveloper: true,
      profileFor: 'Self',
      email: `${phone}@perfectbandhan.com`,
      dob: new Date('1990-01-01'),
      height: "5'5\"",
      city: 'Developer City',
      state: 'Developer State',
      maritalStatus: 'Never Married',
      education: 'Developer',
      profession: 'Corporate Job',
      incomeBracket: '10 LPA +',
      nukh: 'Dev',
      bio: 'Developer Account',
      uploadedPhotos: ['https://res.cloudinary.com/dwp8pl2n6/image/upload/v1783682151/sindhi_shadi/profiles/default.jpg'],
      surname: lastName,
      monthlyIncome: '100000',
      yearlyIncome: '10 LPA +',
      district: 'Developer District',
      properAddress: 'Developer Address',
      ownHouse: 'Yes',
      complexion: 'Fair',
      weight: '60',
      fatherStatus: 'Alive',
      motherStatus: 'Alive',
      siblingsCount: '0',
      sindhiType: 'Sindhi Hindu',
      whatsappNumber: phone
    });

    await newUser.save();
    await cacheService.delete('adminAllUsers');
    return res.status(200).json({ status: 'success', message: 'Developer account created successfully.' });
  } catch (error) {
    console.error('[Admin] Create Developer Error:', error);
    return res.status(500).json({ status: 'error', message: 'Server error' });
  }
};
