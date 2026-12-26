const Notification = require('../models/notification.model');
const fcmService = require('./fcm.service');

/** Whether the user still wants this kind of alert: 'matches', 'messages' or 'dailyPicks'. */
const wantsPush = (user, category) =>
  !user.notificationPrefs || user.notificationPrefs[category] !== false;

/** Sends a push in the background if the user has a device and has not switched this category off. */
function pushToUser(user, category, title, body, data) {
  if (!user || !user.fcmToken || !wantsPush(user, category)) return;
  fcmService
    .sendPushNotification(user.fcmToken, title, body, data)
    .catch((err) => console.error('[Notify] Push failed:', err.message));
}

/** Adds an entry to the in-app bell list and sends the matching push. */
async function notifyUser(user, category, { title, body, type, data }) {
  if (!user) return;
  await Notification.create({ title, body, type, targetPhone: user.phone })
    .catch((err) => console.error('[Notify] Could not save notification:', err.message));
  pushToUser(user, category, title, body, data);
}

module.exports = { wantsPush, pushToUser, notifyUser };
