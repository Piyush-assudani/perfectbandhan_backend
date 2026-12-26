/**
 * One-time repair for profiles created before the onboarding fix.
 *
 * set-password used to create every account as "Male, 1 Jan 2000", and onboarding then refused to
 * change either value. The real answers are still in the onboarding drafts, so restore them from there.
 *
 *   node src/scripts/repair_gender_dob.js            dry run, only lists what would change
 *   node src/scripts/repair_gender_dob.js --apply    writes the changes
 */
require('dotenv').config();
const mongoose = require('mongoose');
const User = require('../models/user.model');
const OnboardingProgress = require('../models/onboardingprogress.model');

const PLACEHOLDER_GENDER = 'Male';
const PLACEHOLDER_DOB = new Date('2000-01-01').getTime();

async function findRepairs() {
  const drafts = await OnboardingProgress.find({}).lean();
  const repairs = [];

  for (const { phone, data } of drafts) {
    const user = await User.findOne({ phone }).lean();
    if (!user || !data) continue;

    const set = {};
    if (user.gender === PLACEHOLDER_GENDER && data.gender === 'Female') set.gender = data.gender;

    const dob = data.dob ? new Date(data.dob) : null;
    const hasPlaceholderDob = user.dob && new Date(user.dob).getTime() === PLACEHOLDER_DOB;
    if (hasPlaceholderDob && dob && !isNaN(dob.getTime()) && dob.getTime() !== PLACEHOLDER_DOB) set.dob = dob;

    if (Object.keys(set).length > 0) repairs.push({ user, set });
  }
  return repairs;
}

async function run() {
  const apply = process.argv.includes('--apply');
  await mongoose.connect(process.env.MONGO_URI);

  const repairs = await findRepairs();
  for (const { user, set } of repairs) {
    const changes = [
      set.gender && `gender ${user.gender} -> ${set.gender}`,
      set.dob && `dob -> ${set.dob.toISOString().slice(0, 10)}`
    ].filter(Boolean).join(', ');
    console.log(`${user.firstName} ${user.lastName} (${user.pbId || user._id}): ${changes}`);
    if (apply) await User.updateOne({ _id: user._id }, { $set: set });
  }

  console.log(`${repairs.length} profiles ${apply ? 'repaired' : 'would be repaired. Run again with --apply to save.'}`);
  await mongoose.disconnect();
}

if (require.main === module) {
  run().catch((error) => {
    console.error(error);
    process.exit(1);
  });
}

module.exports = { findRepairs };
