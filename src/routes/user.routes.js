const express = require('express');
const router = express.Router();
const userController = require('../controllers/user.controller');
const verificationController = require('../controllers/verification.controller');
const auth = require('../middleware/auth.middleware');
const admin = require('../middleware/admin.middleware');
const { createDedupeMiddleware } = require('../middleware/dedupe.middleware');

// Dedupe middleware for profile reads (prevents duplicate simultaneous requests)
const profileDedupe = createDedupeMiddleware(
  (req) => req.user ? `profile:${req.user.phone}:${req.path}` : null,
  3000
);

const searchDedupe = createDedupeMiddleware(
  (req) => req.user ? `search:${req.user.phone}:${JSON.stringify(req.query)}` : null,
  2000
);

router.post('/profile', auth, userController.createProfile);
router.get('/profile/me', auth, userController.getMyProfile);
router.post('/boost', auth, userController.activateBoost);
router.get('/profile/:id', auth, profileDedupe, userController.getProfileById);
router.get('/profile/:id/similar', auth, userController.getSimilarProfiles);
router.get('/shortlist', auth, userController.getShortlist);
router.put('/shortlist/:id', auth, userController.updateShortlist);
router.get('/profiles', auth, searchDedupe, userController.getProfiles);

// Astrology Insight
router.post('/astrology-insight', auth, userController.getAstrologyInsight);

// Double Opt-In Interest Routes
router.post('/interest', auth, userController.sendInterest);
router.get('/interests', auth, userController.getInterests);
router.get('/activity', auth, userController.getActivity);
router.post('/track-activity', auth, userController.trackActivity);
router.post('/interest/accept', auth, userController.acceptInterest);
router.post('/interest/reject', auth, userController.rejectInterest);
router.post('/interest/cancel', auth, userController.cancelInterest);

// Contextual AI Icebreakers Route
router.get('/chat/icebreakers/:targetPhone', auth, userController.getIcebreakers);

// --- MODERATION ---
router.post('/block', auth, userController.blockUser);
router.post('/unblock', auth, userController.unblockUser);
router.get('/blocked', auth, userController.getBlockedUsers);
router.post('/report', auth, userController.reportUser);
router.get('/reports', auth, userController.getReports);
router.get('/blocks', auth, userController.getBlocks);

// Admin Portal Routes
router.post('/admin/create-developer', auth, userController.createDeveloperAccount);
router.get('/admin/users', auth, userController.getAllUsersAdmin);

// Password Management
router.post('/password', auth, userController.changePassword);

// FCM Token Management
router.post('/fcm-token', auth, userController.updateFcmToken);

// Account Deletion
router.delete('/account', auth, userController.deleteAccount);

// Preferences & Hobbies
router.put('/partner-preferences', auth, userController.updatePartnerPreferences);
router.put('/hobbies', auth, userController.updateHobbies);

// In-App Chat Routes
router.get('/chats', auth, userController.getConversations);
router.get('/chat/:targetUserId', auth, userController.getChatMessages);
router.post('/chat/send', auth, userController.sendChatMessage);
router.post('/chat/message/:id/react', auth, userController.reactToMessage);
router.delete('/chat/message/:id', auth, userController.deleteMessage);

// Photo verification
router.get('/verification', auth, verificationController.getVerification);
router.post('/verification', auth, verificationController.submitVerification);
router.get('/admin/verifications', auth, admin, verificationController.getPendingVerifications);
router.post('/admin/verifications/:userId', auth, admin, verificationController.decideVerification);

// Admin Control Panel Routes
router.post('/admin/push', auth, userController.adminBroadcastPush);
router.put('/admin/user/:userId', auth, userController.adminEditUser);
router.delete('/admin/user/:userId', auth, userController.adminDeleteUser);
router.put('/admin/change-password', auth, userController.adminChangePassword);
router.get('/admin/phone-logs', auth, userController.getPhoneLogs);

// App Version & Update Management
router.get('/app-config', userController.getAppConfig);              // Public: client checks for updates
router.put('/admin/app-config', auth, userController.updateAppConfig); // Admin: set version rules

// Onboarding Progress
router.post('/onboarding-progress', auth, userController.updateOnboardingProgress);
router.get('/admin/onboarding-progress', auth, userController.getOnboardingProgress);

// WhatsApp Unlock
router.post('/whatsapp/request', auth, userController.requestWhatsappUnlock);
router.post('/whatsapp/approve', auth, userController.approveWhatsappUnlock);

module.exports = router;
