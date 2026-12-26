const cron = require('node-cron');
const User = require('../models/user.model');
const fcmService = require('./fcm.service');
const { wantsPush } = require('./notify.service');
const { isIncompleteUser } = require('../utils/userHelpers');

const DAY_MS = 24 * 60 * 60 * 1000;

const countNewProfiles = (gender) =>
  User.countDocuments({
    gender,
    createdAt: { $gte: new Date(Date.now() - DAY_MS) },
    isActive: { $ne: false },
    profileHidden: { $ne: true },
    email: { $ne: 'temp@sindhishadi.com' }
  });

/** Daily push. Every number in a message is a real count; users with nothing new get nothing. */
async function runDailyHooks() {
  const [newMales, newFemales] = await Promise.all([countNewProfiles('Male'), countNewProfiles('Female')]);
  const users = await User.find({ fcmToken: { $nin: ['', null] }, isActive: { $ne: false } }).lean();

  for (const user of users) {
    if (!wantsPush(user, 'dailyPicks')) continue;
    if (isIncompleteUser(user)) {
      await fcmService.sendPushNotification(
        user.fcmToken,
        'Incomplete Profile',
        'Aapki profile abhi adhuri hai. Ise poora karein taaki sahi rishte aap tak pahunchein.',
        { type: 'retention_incomplete' }
      );
      continue;
    }

    const visits = user.profileVisits || 0;
    const newVisits = visits - (user.notifiedProfileVisits || 0);
    if (newVisits > 0) {
      await fcmService.sendPushNotification(
        user.fcmToken,
        'Profile Views',
        `Aapki profile ko ${newVisits} naye visit mile hain. Dekhein aapko kaun pasand kar raha hai.`,
        { type: 'retention_views' }
      );
      await User.updateOne({ _id: user._id }, { $set: { notifiedProfileVisits: visits } });
    }

    const newMatches = user.gender === 'Male' ? newFemales : newMales;
    if (newMatches > 0) {
      await fcmService.sendPushNotification(
        user.fcmToken,
        'Daily Matches',
        `Aaj ${newMatches} naye rishte jude hain. Abhi check karein!`,
        { type: 'retention_picks' }
      );
    }
  }
}

class CronService {
  start() {
    // PM2 runs one process per CPU core; without this every user gets the same push once per core
    const instance = process.env.NODE_APP_INSTANCE;
    if (instance !== undefined && instance !== '0') return;

    cron.schedule('0 19 * * *', async () => {
      try {
        await runDailyHooks();
        console.log('[Cron Service] Daily hooks finished.');
      } catch (error) {
        console.error('[Cron Service Error] Failed to execute daily hooks:', error);
      }
    }, { timezone: 'Asia/Kolkata' });

    console.log('[Cron Service] Cron jobs initialized (7:00 PM IST hooks).');
  }
}

module.exports = new CronService();
module.exports.runDailyHooks = runDailyHooks;
