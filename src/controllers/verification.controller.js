const User = require('../models/user.model');
const cloudinaryService = require('../services/cloudinary.service');
const cacheService = require('../services/cache.service');
const { notifyUser } = require('../services/notify.service');
const { calculateAge, isObjectId } = require('../utils/userHelpers');

// The pose changes per request, so an old photo of somebody else does not pass
const POSES = [
  'Touch your left ear with your left hand',
  'Show two fingers next to your face',
  'Place one hand flat on top of your head',
  'Give a thumbs up next to your chin',
  'Touch your nose with one finger',
  'Hold your open palm beside your face'
];
const MAX_SELFIE_CHARS = 12 * 1024 * 1024; // about 9 MB once decoded

const verificationState = (user) => {
  const v = user.verification || {};
  return {
    status: v.status || 'none',
    pose: v.pose || '',
    reason: v.status === 'rejected' ? v.reason || '' : '',
    hasPhoto: Boolean((user.uploadedPhotos || []).find(Boolean))
  };
};

const removeSelfie = (selfieId) =>
  cloudinaryService.deletePrivateImage(selfieId)
    .catch((error) => console.error('[Verification] Could not delete a selfie:', error.message));

// GET /api/v1/user/verification
exports.getVerification = async (req, res) => {
  try {
    let user = await User.findOne({ phone: req.user.phone });
    if (!user) return res.status(404).json({ status: 'error', message: 'User not found.' });

    const { status, pose } = user.verification || {};
    if (!pose && status !== 'pending' && status !== 'verified') {
      const next = POSES[Math.floor(Math.random() * POSES.length)];
      user = await User.findOneAndUpdate(
        { _id: user._id },
        { $set: { 'verification.pose': next } },
        { returnDocument: 'after' }
      );
    }
    return res.status(200).json({ status: 'success', data: verificationState(user) });
  } catch (error) {
    console.error('[Verification Controller getVerification Error]', error);
    return res.status(500).json({ status: 'error', message: 'Could not load your verification.' });
  }
};

// POST /api/v1/user/verification  { selfie: data URI }
exports.submitVerification = async (req, res) => {
  try {
    const { selfie } = req.body;
    if (typeof selfie !== 'string' || !/^data:image\/(jpeg|jpg|png|webp);base64,/.test(selfie)) {
      return res.status(400).json({ status: 'error', message: 'Please take a selfie first.' });
    }
    if (selfie.length > MAX_SELFIE_CHARS) {
      return res.status(400).json({ status: 'error', message: 'This photo is too large. Please take it again.' });
    }

    const user = await User.findOne({ phone: req.user.phone });
    if (!user) return res.status(404).json({ status: 'error', message: 'User not found.' });
    const { status, pose } = user.verification || {};
    if (status === 'pending' || status === 'verified') {
      return res.status(409).json({
        status: 'error',
        message: status === 'pending' ? 'Your selfie is already being checked.' : 'Your photo is already verified.',
        data: verificationState(user)
      });
    }
    if (!verificationState(user).hasPhoto) {
      return res.status(400).json({ status: 'error', message: 'Add a profile photo first. Your selfie is compared with it.' });
    }
    if (!pose) {
      return res.status(400).json({ status: 'error', message: 'Please open the verification screen again.' });
    }

    let selfieId;
    try {
      selfieId = await cloudinaryService.uploadPrivateImage(selfie);
    } catch (error) {
      console.error('[Verification] Selfie upload failed:', error.message);
      return res.status(503).json({ status: 'error', message: 'Could not send your selfie. Please try again.' });
    }

    const updated = await User.findOneAndUpdate(
      { _id: user._id, 'verification.status': { $nin: ['pending', 'verified'] } },
      {
        $set: {
          'verification.status': 'pending',
          'verification.selfieId': selfieId,
          'verification.reason': '',
          'verification.submittedAt': new Date()
        }
      },
      { returnDocument: 'after' }
    );
    if (!updated) {
      await removeSelfie(selfieId); // sent twice: the other request was first
      return res.status(409).json({ status: 'error', message: 'Your selfie is already being checked.' });
    }
    return res.status(200).json({ status: 'success', data: verificationState(updated) });
  } catch (error) {
    console.error('[Verification Controller submitVerification Error]', error);
    return res.status(500).json({ status: 'error', message: 'Could not send your selfie. Please try again.' });
  }
};

// GET /api/v1/user/admin/verifications
exports.getPendingVerifications = async (req, res) => {
  try {
    const users = await User.find({ 'verification.status': 'pending' })
      .select('firstName lastName pbId dob city uploadedPhotos verification')
      .sort({ 'verification.submittedAt': 1 })
      .limit(100)
      .lean();
    return res.status(200).json({
      status: 'success',
      data: users.map((user) => ({
        id: user._id.toString(),
        name: `${user.firstName || ''} ${user.lastName || ''}`.trim(),
        pbId: user.pbId || '',
        age: calculateAge(user.dob),
        city: user.city || '',
        photos: (user.uploadedPhotos || []).filter(Boolean),
        selfieUrl: cloudinaryService.privateImageUrl(user.verification.selfieId),
        pose: user.verification.pose,
        submittedAt: user.verification.submittedAt
      }))
    });
  } catch (error) {
    console.error('[Verification Controller getPendingVerifications Error]', error);
    return res.status(500).json({ status: 'error', message: 'Could not load the verification requests.' });
  }
};

// POST /api/v1/user/admin/verifications/:userId  { isApproved, photo, reason }
// `photo` is the main photo the admin compared with, so a photo swapped meanwhile is never approved
exports.decideVerification = async (req, res) => {
  try {
    const { userId } = req.params;
    const { isApproved, photo } = req.body;
    if (!isObjectId(userId) || typeof isApproved !== 'boolean' || (isApproved && typeof photo !== 'string')) {
      return res.status(400).json({ status: 'error', message: 'Please choose approve or reject.' });
    }
    const reason = typeof req.body.reason === 'string' ? req.body.reason.trim().slice(0, 200) : '';

    // Returns the user as they were, which still has the selfie to delete
    const user = await User.findOneAndUpdate(
      { _id: userId, 'verification.status': 'pending', ...(isApproved ? { 'uploadedPhotos.0': photo } : {}) },
      {
        $set: {
          'verification.status': isApproved ? 'verified' : 'rejected',
          'verification.reason': isApproved ? '' : reason || 'The selfie did not clearly match your profile photo.',
          'verification.selfieId': '',
          'verification.pose': '' // the next try gets a new pose
        }
      },
      { returnDocument: 'before' }
    );
    if (!user) return res.status(404).json({ status: 'error', message: 'This request was already handled, or the member changed their photo. Please refresh the list.' });

    await removeSelfie(user.verification.selfieId);
    await cacheService.delete('adminAllUsers');
    await notifyUser(user, 'matches', isApproved
      ? {
          title: 'Photo verified ✅',
          body: 'Aapki photo verify ho gayi. Ab aapki profile par verified badge dikhega.',
          type: 'info',
          data: { type: 'verification' }
        }
      : {
          title: 'Photo verification failed',
          body: 'Aapki selfie verify nahi ho payi. My Profile se dobara koshish karein.',
          type: 'info',
          data: { type: 'verification' }
        });
    return res.status(200).json({ status: 'success' });
  } catch (error) {
    console.error('[Verification Controller decideVerification Error]', error);
    return res.status(500).json({ status: 'error', message: 'Could not save the decision.' });
  }
};
