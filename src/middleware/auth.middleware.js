const jwt = require('jsonwebtoken');
const User = require('../models/user.model');

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.warn('[Warning] JWT_SECRET is not configured in auth middleware.');
}

const ACTIVITY_INTERVAL_MS = 15 * 60 * 1000;
const lastActivitySaved = new Map(); // phone -> when it was last written

/** Remembers that the member used the app today. Written at most once per 15 minutes, never blocks. */
function recordActivity(phone) {
  const now = Date.now();
  if (!phone || now - (lastActivitySaved.get(phone) || 0) < ACTIVITY_INTERVAL_MS) return;
  if (lastActivitySaved.size > 50000) lastActivitySaved.clear();
  lastActivitySaved.set(phone, now);
  Promise.resolve(User.updateOne({ phone }, { $set: { lastActiveAt: new Date(now) } }, { timestamps: false }))
    .catch((error) => console.warn('[Auth Middleware] Could not save activity:', error.message));
}

module.exports = async (req, res, next) => {
  let decoded;
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      console.warn('[Auth Middleware] Unauthorized: Missing or invalid Authorization header.');
      return res.status(401).json({
        status: 'error',
        message: 'Access denied. Authentication token is required.'
      });
    }

    const token = authHeader.split(' ')[1];
    decoded = jwt.verify(token, JWT_SECRET);
  } catch (error) {
    console.error('[Auth Middleware Error] Invalid token:', error.message);
    return res.status(401).json({
      status: 'error',
      message: 'Access denied. Invalid or expired token.'
    });
  }

  // Google sign-ups get a token without a phone. Once their profile exists, resolve it here so the
  // session keeps working after onboarding.
  if (!decoded.phone && decoded.googleId) {
    const user = await User.findOne({ googleId: decoded.googleId });
    if (user) decoded.phone = user.phone;
  }

  req.user = decoded;
  recordActivity(decoded.phone);
  next();
};
