const cacheService = require('../services/cache.service');
const crypto = require('crypto');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const userController = require('./user.controller');
const whatsappService = require('../services/whatsapp.service');
const mailService = require('../services/mail.service');
const { GoogleGenAI } = require("@google/genai");
const AppConfig = require('../models/config.model');
const User = require('../models/user.model');
const generateUniquePbId = require('../utils/generatePbId');
const PhoneLog = require('../models/phonelog.model');
const dbService = require('../services/db.service');
const { PLACEHOLDER_EMAIL, isIncompleteUser } = require('../utils/userHelpers');

const MAX_OTP_ATTEMPTS = 5;

const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET) {
  console.warn('[Warning] JWT_SECRET is not configured in backend environment variables.');
}

exports.sendOtp = async (req, res) => {
  try {
    const { phone } = req.body;

    // Security validation check - Indian mobile numbers start with 6-9
    if (!phone || typeof phone !== 'string' || !/^[6-9]\d{9}$/.test(phone)) {
      return res.status(400).json({
        status: 'error',
        message: 'Security check failed. Enter a valid 10-digit Indian mobile number starting with 6-9.'
      });
    }

    console.log(`[Auth] Received request to send OTP to +91 ${phone}`);

    // Log the phone number attempt
    try {
      await PhoneLog.create({ phone });
    } catch (logErr) {
      console.error('[Auth] Failed to log phone attempt:', logErr);
    }

    // If profile exists, block OTP login and direct to password login (unless they are resetting)
    const isProfileComplete = await userController.profileExists(phone);
    if (isProfileComplete && !req.body.reset) {
      return res.status(403).json({
        status: 'registered',
        message: 'You are already registered. Please login using your Password.'
      });
    }

    // Check for OTP cooldown to prevent WhatsApp bans
    const cooldownKey = `cooldown_${phone}`;
    const remainingCooldown = await cacheService.get(cooldownKey);
    if (remainingCooldown) {
      return res.status(429).json({
        status: 'error',
        message: `Please wait before requesting another OTP to avoid spam.`
      });
    }

    // Generate OTP
    const otp = crypto.randomInt(1000, 10000).toString();
    await cacheService.delete(`otp_attempts_${phone}`);

    // Store OTP: prefer MongoDB (survives restarts), fall back to RAM cache if DB is down
    if (dbService.ready) {
      const expiresAt = new Date(Date.now() + 300000); // 5 mins
      await User.findOneAndUpdate(
        { phone },
        { $set: { verificationOtp: otp, otpExpiresAt: expiresAt } },
        { upsert: true, returnDocument: 'after' }
      );
    } else {
      // DB not ready — store OTP in-memory so user is not blocked
      console.warn(`[Auth] ⚠️  DB unavailable — storing OTP for ${phone} in RAM cache (5 min TTL)`);
      await cacheService.set(`otp_${phone}`, otp, 300); // 5 minutes (300 seconds)
    }

    // Set 60 second cooldown to prevent WhatsApp spam ban
    await cacheService.set(cooldownKey, true, 60);

    // Dispatch OTP through isolated WhatsApp Service
    const otpSent = await whatsappService.sendOtp(phone, otp);

    if (!otpSent) {
      // WhatsApp is down — clear cooldown so user can retry sooner
      await cacheService.delete(cooldownKey);
      return res.status(503).json({
        status: 'error',
        message: 'WhatsApp service is temporarily unavailable. Please try again in a minute.'
      });
    }

    return res.status(200).json({
      status: 'success',
      message: 'OTP sent'
    });
  } catch (error) {
    console.error('[Auth Error]', error);
    return res.status(500).json({
      status: 'error',
      message: 'Server crashed processing request.'
    });
  }
};

exports.verifyOtp = async (req, res) => {
  try {
    const { phone, otp } = req.body;

    if (typeof phone !== 'string' || !phone || !otp) {
      return res.status(400).json({
        status: 'error',
        message: 'Phone number and OTP code are required.'
      });
    }

    // A 4-digit code is guessable, so allow only a few tries per code
    const attemptsKey = `otp_attempts_${phone}`;
    const attempts = ((await cacheService.get(attemptsKey)) || 0) + 1;
    if (attempts > MAX_OTP_ATTEMPTS) {
      return res.status(429).json({ status: 'error', message: 'Too many wrong attempts. Please request a new OTP.' });
    }
    await cacheService.set(attemptsKey, attempts, 300);

    const cleanOtp = String(otp).trim();

    // --- Primary: check MongoDB ---
    if (dbService.ready) {
      const userRecord = await User.findOne({ phone });

      if (userRecord && userRecord.verificationOtp && userRecord.otpExpiresAt) {
        if (new Date() > userRecord.otpExpiresAt) {
          return res.status(400).json({ status: 'error', message: 'OTP has expired. Please request a new one.' });
        }

        const cleanDbOtp = String(userRecord.verificationOtp).trim();
        if (cleanDbOtp === cleanOtp) {
          // Clear OTP from DB
          await User.updateOne(
            { _id: userRecord._id },
            { $unset: { verificationOtp: 1, otpExpiresAt: 1 } }
          );
          const token = jwt.sign({ phone }, JWT_SECRET, { expiresIn: '30d' });
          const isProfileComplete = await userController.profileExists(phone);
          return res.status(200).json({
            status: 'success',
            message: 'OTP verified successfully',
            token,
            isProfileComplete
          });
        }
      }
    }

    // --- Fallback: check RAM cache (used when DB was down during sendOtp) ---
    const cachedOtp = await cacheService.get(`otp_${phone}`);
    if (cachedOtp && String(cachedOtp).trim() === cleanOtp) {
      console.log(`[Auth] ✅ OTP verified from RAM cache for +91 ${phone}`);
      await cacheService.delete(`otp_${phone}`);
      const token = jwt.sign({ phone }, JWT_SECRET, { expiresIn: '30d' });
      // profileExists may still fail if DB is down — return minimal success
      let isProfileComplete = false;
      try { isProfileComplete = await userController.profileExists(phone); } catch (_) {}
      return res.status(200).json({
        status: 'success',
        message: 'OTP verified successfully',
        token,
        isProfileComplete
      });
    }

    return res.status(400).json({
      status: 'error',
      message: 'Invalid OTP code or OTP has expired. Please request a new one.'
    });
  } catch (error) {
    console.error('[Auth Error]', error);
    return res.status(500).json({
      status: 'error',
      message: 'Server error verifying OTP.'
    });
  }
};

exports.loginWithPassword = async (req, res) => {
  try {
    const { phone, password } = req.body;

    if (typeof phone !== 'string' || typeof password !== 'string' || !phone || !password) {
      return res.status(400).json({
        status: 'error',
        message: 'Phone and Password are required.'
      });
    }

    console.log(`[Auth] Validating password credentials for +91 ${phone}`);

    const adminPhone = process.env.ADMIN_PHONE;
    const adminPassword = process.env.ADMIN_PASSWORD;

    if (adminPhone && adminPassword && phone === adminPhone) {
      // Once the admin has changed the password from the panel, the old ENV password stops working
      const adminRecord = await User.findOne({ phone: adminPhone });
      const isAdminMatch = adminRecord && adminRecord.adminPasswordSet
        ? await bcrypt.compare(password, adminRecord.password)
        : password === adminPassword;
      if (isAdminMatch) {
        const token = jwt.sign({ phone, isAdmin: true }, JWT_SECRET, { expiresIn: '30d' });
        return res.status(200).json({
          status: 'success',
          message: 'Admin login successful',
          token,
          isAdmin: true,
          isProfileComplete: true
        });
      }
    }

    // Developer account logic is now handled via the database directly.

    // Support password login for any registered profile
    const userProfile = await userController.getProfile(phone);
    if (userProfile) {
      const dbPassword = userProfile.password || '';
      if (dbPassword) {
        let isMatch = false;
        // Check if it is a bcrypt hash
        if (/^\$2[aby]\$/.test(dbPassword)) {
          isMatch = await bcrypt.compare(password, dbPassword);
        } else {
          // Legacy plaintext fallback
          isMatch = (password === dbPassword);
          if (isMatch) {
            // Auto-upgrade to secure hash silently
            const salt = await bcrypt.genSalt(10);
            const hashedPassword = await bcrypt.hash(password, salt);
            await User.updateOne({ phone }, { $set: { password: hashedPassword } });
          }
        }

        if (isMatch) {
          const isAdminUser = userProfile.isDeveloper === true;
          const token = jwt.sign({ phone, isAdmin: isAdminUser }, JWT_SECRET, { expiresIn: '30d' });
          const isProfileComplete = await userController.profileExists(phone);
          return res.status(200).json({
            status: 'success',
            message: 'Login successful',
            token,
            isAdmin: isAdminUser,
            isProfileComplete
          });
        }
      }
    }
    return res.status(400).json({
      status: 'error',
      message: 'Incorrect mobile number or password. Please try again.'
    });
  } catch (error) {
    console.error('[Auth Error]', error);
    return res.status(500).json({
      status: 'error',
      message: 'Server error validating login credentials.'
    });
  }
};

exports.getFirebaseConfig = (req, res) => {
  try {
    return res.status(200).json({
      apiKey: process.env.FIREBASE_API_KEY || "",
      authDomain: process.env.FIREBASE_AUTH_DOMAIN || "",
      projectId: process.env.FIREBASE_PROJECT_ID || "",
      storageBucket: process.env.FIREBASE_STORAGE_BUCKET || "",
      messagingSenderId: process.env.FIREBASE_MESSAGING_SENDER_ID || "",
      appId: process.env.FIREBASE_APP_ID || "",
      measurementId: process.env.FIREBASE_MEASUREMENT_ID || ""
    });
  } catch (error) {
    console.error('[Config Error]', error);
    return res.status(500).json({
      status: 'error',
      message: 'Server error retrieving configuration.'
    });
  }
};

/** Decodes the Authorization header if there is a valid one; these routes also work without it. */
function readSession(req) {
  const header = req.headers.authorization || '';
  if (!header.startsWith('Bearer ')) return null;
  try {
    return jwt.verify(header.slice(7), JWT_SECRET);
  } catch (_) {
    return null;
  }
}

exports.setPassword = async (req, res) => {
  try {
    const { phone, password } = req.body;
    if (typeof phone !== 'string' || !/^[6-9]\d{9}$/.test(phone)) {
      return res.status(400).json({ status: 'error', message: 'Enter a valid 10-digit Indian mobile number starting with 6-9.' });
    }
    if (typeof password !== 'string' || password.length < 6) {
      return res.status(400).json({ status: 'error', message: 'Password must be at least 6 characters.' });
    }

    // This route is public for new sign-ups. For an existing profile it would let anyone take the
    // account over, so there it needs that user's own session or an admin's.
    const session = readSession(req);
    const isAdminSession = Boolean(session && session.isAdmin === true);
    if (phone === process.env.ADMIN_PHONE && !isAdminSession) {
      return res.status(403).json({ status: 'error', message: 'This number cannot be registered.' });
    }
    const existing = await User.findOne({ phone });
    if (!isIncompleteUser(existing) && !isAdminSession && !(session && session.phone === phone)) {
      return res.status(403).json({
        status: 'registered',
        message: 'This mobile number is already registered. Please login or use Forgot Password.'
      });
    }

    // Hash the password
    const salt = await bcrypt.genSalt(10);
    const hashedPassword = await bcrypt.hash(password, salt);

    let user = existing;
    if (!user) {
      // Skeleton account: only the required fields, so no made-up details can end up on a real profile.
      // PLACEHOLDER_EMAIL marks it as incomplete until onboarding is submitted.
      user = new User({
        phone,
        pbId: await generateUniquePbId(),
        password: hashedPassword,
        profileFor: 'Self',
        gender: 'Male',
        firstName: 'New',
        lastName: 'User',
        email: PLACEHOLDER_EMAIL
      });
      await user.save();
    } else {
      await User.updateOne({ phone }, { $set: { password: hashedPassword } });
    }
    console.log(`[Password Config] Saved custom password for +91 ${phone}`);
    return res.status(200).json({ status: 'success', message: 'Password set successfully.' });
  } catch (err) {
    console.error('[Auth setPassword Error]', err);
    return res.status(500).json({ status: 'error', message: 'Failed to configure account password.' });
  }
};

exports.generateBio = async (req, res) => {
  try {
    const data = req.body;
    console.log(`[Auth] Received AI bio generation request for name: ${data.firstName || 'Unknown'}`);
    
    // Check if API key exists, otherwise fallback to templates
    if (process.env.GEMINI_API_KEY) {
      try {
        const ai = new GoogleGenAI({ apiKey: process.env.GEMINI_API_KEY });
        const prompt = `Write a short, engaging, and professional matrimonial bio for a Sindhi matchmaking profile. 
        Name: ${data.firstName || 'Not specified'}
        Gender: ${data.gender || 'Not specified'}
        City: ${data.city || 'Not specified'}
        Education: ${data.education || 'Not specified'}
        Profession: ${data.profession !== 'Not Working' ? (data.jobPost || data.profession) : 'Not specified'}
        About Family: ${data.aboutFamily || 'Traditional Sindhi family'}
        
        The tone should be polite, respectful, and slightly modern while valuing Sindhi traditions. Do NOT use emojis. Keep it under 60 words. Speak in first-person (e.g. "I am...").`;

        const result = await ai.models.generateContent({
            model: 'gemini-2.5-flash',
            contents: prompt
        });
        let bioText = result.text.trim();
        // Remove markdown formatting if any
        bioText = bioText.replace(/\*/g, '');

        return res.status(200).json({
          status: 'success',
          bio: bioText
        });
      } catch (aiError) {
        console.error('[Gemini AI Error] Falling back to templates:', aiError.message);
      }
    }

    // Fallback logic
    const name = data.firstName || 'I';
    const city = data.city || 'a nice city';
    const profession = data.profession !== 'Not Working' ? (data.jobPost || data.profession) : 'a professional';
    const education = data.education || 'well-educated';
    const isFemale = data.gender === 'Female';
    const familyText = data.aboutFamily ? ' We are a traditional yet modern Sindhi family.' : ' Coming from a well-respected Sindhi family with strong cultural roots.';

    const templates = [
      `Jai Jhulelal! I am ${name}, currently working as ${profession} in ${city}. Having completed my education (${education}), I am looking for a partner who values our Sindhi traditions while balancing modern life.${familyText}`,
      `Hello! I'm ${name}, residing in ${city}. Professionally, I am ${profession} and have always valued hard work and family. My educational background is ${education}. I'm searching for a compassionate, understanding ${isFemale ? 'groom' : 'bride'} who shares similar family-oriented Sindhi values.${familyText}`,
      `Jai Jhulelal. Belonging to a decent Sindhi family in ${city}, I am ${name}. I am ${education} qualified and currently occupied as ${profession}. Family is my top priority, and I am looking for someone who will be a great addition to ours.${familyText}`,
      `Hi, I am ${name} from ${city}. I hold a degree in ${education} and am established as ${profession}. I believe in keeping our beautiful Sindhi heritage alive and am seeking a partner who is respectful, well-cultured, and family-oriented.${familyText}`,
      `Warm greetings! I am ${name}, working as ${profession} in ${city}. My academic background is ${education}. I am looking forward to starting a beautiful new chapter of life with an understanding and loving partner who respects our rich Sindhi culture.${familyText}`,
      `Jai Jhulelal! My name is ${name}. Raised with good Sindhi values, I am currently living in ${city} and working as ${profession}. After finishing my ${education}, my goal is to find a compatible companion who believes in mutual respect and strong family bonds.${familyText}`
    ];

    const randomIndex = Math.floor(Math.random() * templates.length);
    const bioText = templates[randomIndex];

    return res.status(200).json({
      status: 'success',
      bio: bioText
    });
  } catch (error) {
    console.error('[Generate Bio Error]', error);
    return res.status(500).json({ status: 'error', message: 'Failed to generate bio.' });
  }
};

/** Returns the Google account behind an ID token, or null if it is invalid or meant for another app. */
async function verifyGoogleToken(idToken) {
  try {
    const response = await fetch(`https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(idToken)}`);
    if (!response.ok) return null;
    const token = await response.json();

    // Client ids of our Google project start with the project number
    const projectNumber = process.env.FIREBASE_MESSAGING_SENDER_ID;
    const isOurClient =
      token.aud === process.env.GOOGLE_CLIENT_ID ||
      Boolean(projectNumber && String(token.aud).startsWith(`${projectNumber}-`));
    if (!isOurClient) {
      console.error('[Google Login] Rejected token for another client. Check GOOGLE_CLIENT_ID / FIREBASE_MESSAGING_SENDER_ID in .env.');
      return null;
    }
    return token;
  } catch (err) {
    console.error('[Google Login] Token check failed:', err.message);
    return null;
  }
}

exports.googleLogin = async (req, res) => {
  try {
    const { idToken } = req.body;
    if (!idToken) {
      return res.status(400).json({ status: 'error', message: 'ID Token is required.' });
    }

    const googleUser = await verifyGoogleToken(idToken);
    if (!googleUser) {
      return res.status(401).json({ status: 'error', message: 'Invalid Google Sign-In token.' });
    }
    if (String(googleUser.email_verified) !== 'true') {
      return res.status(401).json({ status: 'error', message: 'Google account email is not verified.' });
    }

    const { email, sub: googleId } = googleUser;
    if (!email) {
      return res.status(400).json({ status: 'error', message: 'Email not found in Google account.' });
    }

    // Check if user already exists by email or googleId
    let user = await User.findOne({ $or: [{ email }, { googleId }] });

    if (user) {
      // User exists, issue normal JWT
      const token = jwt.sign({ phone: user.phone }, JWT_SECRET, { expiresIn: '30d' });
      const isProfileComplete = await userController.profileExists(user.phone);
      return res.status(200).json({
        status: 'success',
        message: 'Google login successful',
        token,
        isProfileComplete
      });
    } else {
      // New user, issue special onboarding JWT
      const token = jwt.sign({ email, googleId, authProvider: 'google' }, JWT_SECRET, { expiresIn: '1d' });
      return res.status(200).json({
        status: 'success',
        message: 'Google auth successful. Proceed to onboarding.',
        token,
        isProfileComplete: false
      });
    }
  } catch (error) {
    console.error('[Auth Error - Google Login]', error);
    return res.status(500).json({ status: 'error', message: 'Server error during Google login.' });
  }
};

exports.checkPhone = async (req, res) => {
  try {
    const { phone } = req.body;
    if (typeof phone !== 'string' || !phone) {
      return res.status(400).json({ status: 'error', message: 'Phone number is required.' });
    }
    // Log the phone number attempt
    try {
      await PhoneLog.create({ phone });
    } catch (logErr) {
      console.error('[Check Phone] Failed to log phone attempt:', logErr);
    }

    const user = await User.findOne({ phone });
    // If the user exists and has a real first name (not a skeleton profile from setPassword)
    if (!isIncompleteUser(user)) {
      return res.status(200).json({ status: 'success', isRegistered: true, message: 'Phone number is already registered.' });
    }
    return res.status(200).json({ status: 'success', isRegistered: false });
  } catch (error) {
    console.error('[Check Phone Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server error checking phone number.' });
  }
};

// Helper: mask an email address like p************6@gmail.com
function maskEmail(email) {
  if (!email || !email.includes('@')) return null;
  const [local, domain] = email.split('@');
  if (local.length <= 2) return `${local[0]}*@${domain}`;
  const masked = local[0] + '*'.repeat(Math.max(local.length - 2, 4)) + local[local.length - 1];
  return `${masked}@${domain}`;
}

/**
 * GET EMAIL HINT
 * POST /auth/get-email-hint
 * Body: { phone }
 * Returns masked email so user can identify their account
 */
exports.getEmailHint = async (req, res) => {
  try {
    const { phone } = req.body;
    if (!phone || !/^[6-9]\d{9}$/.test(phone)) {
      return res.status(400).json({ status: 'error', message: 'Valid 10-digit Indian mobile number starting with 6-9 is required.' });
    }

    const user = await User.findOne({ phone });
    if (!user || !user.email || isIncompleteUser(user)) {
      return res.status(404).json({ status: 'error', message: 'No account found with this phone number.' });
    }

    const maskedEmail = maskEmail(user.email);
    console.log(`[Auth] Email hint requested for +91 ${phone} → ${maskedEmail}`);
    return res.status(200).json({
      status: 'success',
      maskedEmail,
    });
  } catch (error) {
    console.error('[Auth getEmailHint Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server error fetching email hint.' });
  }
};

const RESET_CODE_TTL_MS = 10 * 60 * 1000;
const RESET_CODE_RESEND_MS = 60 * 1000;
const MAX_RESET_ATTEMPTS = 5;

/**
 * FORGOT PASSWORD, STEP 1
 * POST /auth/forgot-password  Body: { phone }
 * Emails a 6-digit code to the registered address. When email is not set up on the server the app
 * offers only the Google check, so the response says which one is possible.
 */
exports.forgotPassword = async (req, res) => {
  try {
    const { phone } = req.body;
    if (typeof phone !== 'string' || !/^[6-9]\d{9}$/.test(phone)) {
      return res.status(400).json({ status: 'error', message: 'Enter a valid 10-digit mobile number.' });
    }
    const user = await User.findOne({ phone });
    if (!user || !user.email || isIncompleteUser(user)) {
      return res.status(404).json({ status: 'error', message: 'No account with an email was found for this number.' });
    }

    const maskedEmail = maskEmail(user.email);
    const sentRecently = user.resetCodeSentAt && Date.now() - user.resetCodeSentAt.getTime() < RESET_CODE_RESEND_MS;
    if (sentRecently) {
      return res.status(200).json({ status: 'success', maskedEmail, codeSent: true });
    }

    const code = crypto.randomInt(100000, 1000000).toString();
    const codeSent = await mailService.sendResetCode(user.email, code);
    if (codeSent) {
      await User.updateOne({ _id: user._id }, {
        $set: {
          resetCodeHash: await bcrypt.hash(code, 10),
          resetCodeExpiresAt: new Date(Date.now() + RESET_CODE_TTL_MS),
          resetCodeSentAt: new Date(),
          resetCodeAttempts: 0
        }
      });
    }
    return res.status(200).json({ status: 'success', maskedEmail, codeSent });
  } catch (error) {
    console.error('[Auth forgotPassword Error]', error);
    return res.status(500).json({ status: 'error', message: 'Could not start the password reset. Please try again.' });
  }
};

/**
 * FORGOT PASSWORD, STEP 2
 * POST /auth/reset-password  Body: { phone, newPassword, code } or { phone, newPassword, idToken }
 * Needs proof of access to the registered email: the emailed code, or a Google sign-in with it.
 */
exports.resetPassword = async (req, res) => {
  try {
    const { phone, newPassword, code, idToken } = req.body;
    if (typeof phone !== 'string' || !/^[6-9]\d{9}$/.test(phone)) {
      return res.status(400).json({ status: 'error', message: 'Enter a valid 10-digit mobile number.' });
    }
    if (typeof newPassword !== 'string' || newPassword.length < 6) {
      return res.status(400).json({ status: 'error', message: 'Password must be at least 6 characters.' });
    }

    let user;
    if (typeof idToken === 'string' && idToken) {
      const googleUser = await verifyGoogleToken(idToken);
      user = await User.findOne({ phone });
      const googleEmail = String((googleUser && googleUser.email) || '').toLowerCase();
      const isVerified = googleUser && String(googleUser.email_verified) === 'true';
      if (!user || !user.email || !isVerified || user.email.trim().toLowerCase() !== googleEmail) {
        return res.status(400).json({ status: 'error', message: 'This Google account does not match the email on your profile.' });
      }
    } else {
      // Counting the attempt in the same query keeps parallel guesses within the limit
      user = await User.findOneAndUpdate(
        { phone, resetCodeExpiresAt: { $gt: new Date() }, resetCodeAttempts: { $lt: MAX_RESET_ATTEMPTS } },
        { $inc: { resetCodeAttempts: 1 } },
        { returnDocument: 'after' }
      );
      if (!user || !user.resetCodeHash) {
        return res.status(400).json({ status: 'error', message: 'This code has expired. Please request a new one.' });
      }
      if (!(await bcrypt.compare(String(code || '').trim(), user.resetCodeHash))) {
        return res.status(400).json({ status: 'error', message: 'Wrong code. Please check your email and try again.' });
      }
    }

    await User.updateOne({ _id: user._id }, {
      $set: { password: await bcrypt.hash(newPassword, 10) },
      $unset: { resetCodeHash: 1, resetCodeExpiresAt: 1, resetCodeSentAt: 1, resetCodeAttempts: 1 }
    });
    return res.status(200).json({ status: 'success', message: 'Password reset successfully. Please login.' });
  } catch (error) {
    console.error('[Auth resetPassword Error]', error);
    return res.status(500).json({ status: 'error', message: 'Server error resetting password.' });
  }
};

/**
 * Old app versions reset a password with nothing but the phone number and email address, which
 * other people can know. That is no longer accepted.
 */
exports.resetPasswordWithEmail = (req, res) =>
  res.status(400).json({
    status: 'error',
    message: 'Please update the app from the Play Store to reset your password.'
  });
