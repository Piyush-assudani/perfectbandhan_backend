const { initializeApp, cert } = require('firebase-admin/app');
const { getMessaging } = require('firebase-admin/messaging');
const path = require('path');
const fs = require('fs');
const User = require('../models/user.model');

const BROADCAST_BATCH_SIZE = 100;

class FcmService {
  constructor() {
    this.isInitialized = false;

    // Check for service account credentials
    const credentialsPath = process.env.FIREBASE_CREDENTIALS_PATH
      ? path.resolve(process.env.FIREBASE_CREDENTIALS_PATH)
      : path.join(__dirname, '../../firebase-key.json');

    if (fs.existsSync(credentialsPath)) {
      try {
        const serviceAccount = require(credentialsPath);
        this.app = initializeApp({
          credential: cert(serviceAccount)
        });
        this.isInitialized = true;
        console.log('[FCM Service] Firebase Admin SDK initialized successfully.');
      } catch (err) {
        console.error('[FCM Service] Failed to initialize Firebase Admin cert:', err.message);
      }
    } else {
      console.warn('[FCM Service] Firebase credentials JSON missing. Operating in Fallback Mock Mode.');
    }
  }

  /** Returns true only when Firebase accepted the message. */
  async sendPushNotification(token, title, body, data = {}) {
    if (!token) return false;
    if (!this.isInitialized) {
      console.log(`[FCM Service] Not configured, push skipped: "${title}"`);
      return false;
    }

    try {
      const message = {
        notification: { 
          title, 
          body,
          imageUrl: process.env.APP_LOGO_URL || 'https://cdn-icons-png.flaticon.com/512/3257/3257321.png'
        },
        // FCM rejects the whole message if any data value is not a string
        data: Object.fromEntries(Object.entries(data).map(([key, value]) => [key, String(value)])),
        token
      };
      await getMessaging(this.app).send(message);
      return true;
    } catch (err) {
      console.error('[FCM Notification] Sending failed:', err.message);
      if (err.code === 'messaging/registration-token-not-registered') {
        // App was uninstalled or the token expired: stop sending to it
        await User.updateMany({ fcmToken: token }, { $set: { fcmToken: '' } }).catch(() => {});
      }
      return false;
    }
  }

  /** Sends to every registered device in the background. Returns how many were queued. */
  async broadcast(title, body, data = {}) {
    const users = await User.find({ fcmToken: { $nin: ['', null] }, isActive: { $ne: false } })
      .select('fcmToken')
      .lean();
    const tokens = [...new Set(users.map((user) => user.fcmToken))];

    (async () => {
      let sent = 0;
      for (let i = 0; i < tokens.length; i += BROADCAST_BATCH_SIZE) {
        const batch = tokens.slice(i, i + BROADCAST_BATCH_SIZE);
        const results = await Promise.all(batch.map((token) => this.sendPushNotification(token, title, body, data)));
        sent += results.filter(Boolean).length;
      }
      console.log(`[FCM Service] Broadcast finished: ${sent}/${tokens.length} delivered.`);
    })().catch((err) => console.error('[FCM Service] Broadcast failed:', err));

    return tokens.length;
  }
}

module.exports = new FcmService();
