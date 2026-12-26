const User = require('../models/user.model');
const Interest = require('../models/interest.model');
const Message = require('../models/message.model');
const Conversation = require('../models/conversation.model');
const Block = require('../models/block.model');
const Post = require('../models/post.model');
const Story = require('../models/story.model');
const Notification = require('../models/notification.model');
const OnboardingProgress = require('../models/onboardingprogress.model');
const PhoneLog = require('../models/phonelog.model');
const cacheService = require('./cache.service');
const cloudinaryService = require('./cloudinary.service');

/**
 * Removes everything a deleted user owned. Moderation reports are kept on purpose.
 */
async function purgeUserData(user) {
  const { _id, phone } = user;
  const byPhone = { phone };

  await Promise.all([
    Interest.deleteMany({ $or: [{ from_phone: phone }, { to_phone: phone }] }),
    Message.deleteMany({ $or: [{ senderId: _id }, { receiverId: _id }] }),
    Conversation.deleteMany({ participants: _id }),
    Block.deleteMany({ $or: [{ blockerPhone: phone }, { blockedPhone: phone }] }),
    Post.deleteMany({ authorPhone: phone }),
    Post.updateMany({}, { $pull: { likes: byPhone, comments: byPhone } }),
    Story.deleteMany({ authorPhone: phone }),
    Story.updateMany({}, { $pull: { likes: byPhone, views: byPhone } }),
    Notification.deleteMany({ targetPhone: phone }),
    OnboardingProgress.deleteMany(byPhone),
    PhoneLog.deleteMany(byPhone),
    User.updateMany(
      {},
      {
        $pull: {
          blockedUsers: phone,
          blockedBy: phone,
          reportedBy: phone,
          visitedBy: phone,
          contactViewedBy: phone,
          shortlist: _id.toString(),
          chatConnections: _id.toString()
        }
      }
    )
  ]);

  if (user.verification && user.verification.selfieId) {
    await cloudinaryService.deletePrivateImage(user.verification.selfieId)
      .catch((err) => console.error('[Account] Could not delete the selfie:', err.message));
  }

  await cacheService.delete('adminAllUsers');
}

module.exports = { purgeUserData };
