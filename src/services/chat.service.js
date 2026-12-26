const User = require('../models/user.model');
const Interest = require('../models/interest.model');
const Message = require('../models/message.model');
const Conversation = require('../models/conversation.model');
const AppConfig = require('../models/config.model');
const { pushToUser } = require('./notify.service');
const cloudinaryService = require('./cloudinary.service');
const { CONTACT_PATTERN, isObjectId } = require('../utils/userHelpers');

const MAX_MESSAGE_LENGTH = 2000;
const MAX_NEW_CHATS_PER_DAY = 3;
const MAX_IMAGE_CHARS = 12 * 1024 * 1024; // about 9 MB once decoded
const REACTIONS = ['❤️', '😂', '😮', '🙏', '👍', '😢'];
// App versions without chat photos show this text, so a photo never looks like an empty message
const PHOTO_TEXT = '📷 Photo';
const DELETED_TEXT = 'This message was deleted';

class ChatError extends Error {
  constructor(httpStatus, status, message) {
    super(message);
    this.httpStatus = httpStatus;
    this.status = status;
  }
}

const formatMessage = (m) => ({
  id: m._id.toString(),
  sender: m.senderId.toString(),
  receiver: m.receiverId.toString(),
  text: m.text,
  image: m.image || '',
  replyTo: m.replyTo && m.replyTo.id ? { id: m.replyTo.id, text: m.replyTo.text, sender: m.replyTo.sender } : null,
  reactions: (m.reactions || []).map((r) => ({ userId: r.userId, emoji: r.emoji })),
  isDeleted: Boolean(m.isDeleted),
  status: m.status,
  createdAt: m.createdAt,
  timestamp: m.createdAt
});

async function assertChatEnabled() {
  const config = await AppConfig.findOne({});
  if (config && config.chatComingSoon) {
    throw new ChatError(403, 'error', 'We are launching this soon, stay tuned!');
  }
}

/** Single path for sending a message, shared by the HTTP route and the socket. */
async function sendMessage({ callerPhone, targetUserId, text, image, replyToId }) {
  await assertChatEnabled();

  const cleanText = typeof text === 'string' ? text.trim() : '';
  const hasImage = typeof image === 'string' && image.length > 0;
  if (hasImage && !/^data:image\/(jpeg|jpg|png|webp);base64,/.test(image)) {
    throw new ChatError(400, 'error', 'This photo cannot be sent. Please choose another one.');
  }
  if (hasImage && image.length > MAX_IMAGE_CHARS) {
    throw new ChatError(400, 'error', 'This photo is too large. Please choose a smaller one.');
  }
  if (!targetUserId || (!cleanText && !hasImage)) {
    throw new ChatError(400, 'error', 'targetUserId and text are required.');
  }
  if (cleanText.length > MAX_MESSAGE_LENGTH) {
    throw new ChatError(400, 'error', `Message is too long (maximum ${MAX_MESSAGE_LENGTH} characters).`);
  }

  const caller = await User.findOne({ phone: callerPhone });
  if (!caller) throw new ChatError(404, 'error', 'User not found.');
  const target = isObjectId(targetUserId) ? await User.findById(targetUserId) : null;
  if (!target) throw new ChatError(404, 'error', 'Target user not found.');

  const callerId = caller._id.toString();
  const targetId = target._id.toString();

  const isBlocked =
    (caller.blockedUsers || []).includes(target.phone) ||
    (target.blockedUsers || []).includes(caller.phone);
  if (isBlocked) throw new ChatError(403, 'locked', 'You can no longer message this user.');

  // Chat opens only after both sides have accepted
  const accepted = await Interest.find({
    status: 'accepted',
    $or: [
      { from_phone: callerPhone, to_phone: target.phone },
      { from_phone: target.phone, to_phone: callerPhone }
    ]
  });
  const isMutual =
    accepted.some((i) => i.from_phone === callerPhone) &&
    accepted.some((i) => i.from_phone === target.phone);
  if (!isMutual) {
    throw new ChatError(403, 'locked', 'Chat is locked. You must have an accepted mutual interest first.');
  }

  // Limit how many new chats can be started per 24 hours
  if (!(caller.chatConnections || []).includes(targetId)) {
    const lastReset = caller.chatResetDate ? new Date(caller.chatResetDate) : new Date(0);
    const isNewDay = Date.now() - lastReset.getTime() >= 24 * 60 * 60 * 1000;
    const startsToday = isNewDay ? [] : (caller.chatStartsToday || []).map(String);
    if (!startsToday.includes(targetId)) {
      if (startsToday.length >= MAX_NEW_CHATS_PER_DAY) {
        throw new ChatError(
          403,
          'limit_reached',
          `Daily chat limit reached (Max ${MAX_NEW_CHATS_PER_DAY} new chats per day). Please wait 24 hours.`
        );
      }
      startsToday.push(targetId);
    }
    const set = { chatStartsToday: startsToday };
    if (isNewDay) set.chatResetDate = new Date();
    await User.updateOne({ _id: caller._id }, { $set: set, $addToSet: { chatConnections: targetId } });
  }

  const isHidden = CONTACT_PATTERN.test(cleanText);
  const storedText = isHidden ? '[Contact Hidden for Safety]' : (cleanText || PHOTO_TEXT);
  const imageUrl = hasImage ? await uploadChatImage(image) : '';

  let conversation = await Conversation.findOne({ participants: { $all: [caller._id, target._id] } });
  if (!conversation) {
    conversation = await Conversation.create({
      participants: [caller._id, target._id],
      lastMessage: storedText
    });
  } else {
    await Conversation.updateOne({ _id: conversation._id }, { $set: { lastMessage: storedText } });
  }

  const replied = isObjectId(replyToId)
    ? await Message.findOne({ _id: replyToId, conversationId: conversation._id })
    : null;

  // Required here, not at the top: socket.service also depends on this module
  const socketService = require('./socket.service');
  const isOnline = await socketService.isUserOnline(targetId);

  const message = await Message.create({
    conversationId: conversation._id,
    senderId: caller._id,
    receiverId: target._id,
    text: storedText,
    image: imageUrl,
    ...(replied && !replied.isDeleted
      ? { replyTo: { id: replied._id.toString(), text: replied.text.slice(0, 140), sender: replied.senderId.toString() } }
      : {}),
    isHidden,
    status: isOnline ? 'delivered' : 'sent'
  });
  const payload = formatMessage(message);

  if (isOnline) {
    socketService.emitToUser(targetId, 'receiveMessage', payload);
  } else {
    pushToUser(
      target,
      'messages',
      'New Message',
      `${caller.firstName || 'Kisi'} ne aapko message bheja hai. Reply karne ke liye tap karein.`,
      { senderId: callerId, type: 'chat' }
    );
  }

  return payload;
}

async function uploadChatImage(image) {
  let url = '';
  try {
    url = await cloudinaryService.uploadImage(image);
  } catch (error) {
    console.error('[Chat] Photo upload failed:', error.message);
  }
  // On failure the service hands the raw photo back, which is far too big to keep inside a message
  if (!/^https?:\/\//.test(url)) throw new ChatError(503, 'error', 'Could not send the photo. Please try again.');
  return url;
}

/** The message with its caller, only for the two people in the conversation. */
async function findOwnMessage(callerPhone, messageId) {
  const caller = await User.findOne({ phone: callerPhone });
  const message = caller && isObjectId(messageId) ? await Message.findById(messageId) : null;
  const callerId = caller ? caller._id.toString() : '';
  if (!message || ![message.senderId.toString(), message.receiverId.toString()].includes(callerId)) {
    throw new ChatError(404, 'error', 'Message not found.');
  }
  const isMine = message.senderId.toString() === callerId;
  return { message, callerId, isMine, otherId: (isMine ? message.receiverId : message.senderId).toString() };
}

function announceUpdate(otherId, message) {
  const payload = formatMessage(message);
  require('./socket.service').emitToUser(otherId, 'messageUpdated', payload);
  return payload;
}

async function reactToMessage({ callerPhone, messageId, emoji }) {
  if (!REACTIONS.includes(emoji)) throw new ChatError(400, 'error', 'This reaction is not available.');
  const { message, callerId, otherId } = await findOwnMessage(callerPhone, messageId);
  if (message.isDeleted) throw new ChatError(400, 'error', 'This message was deleted.');
  if (!(await canChat(callerPhone, otherId))) throw new ChatError(403, 'locked', 'You are no longer connected.');

  const current = message.reactions.find((r) => r.userId === callerId);
  await Message.updateOne({ _id: message._id }, { $pull: { reactions: { userId: callerId } } });
  if (!current || current.emoji !== emoji) {
    await Message.updateOne({ _id: message._id }, { $push: { reactions: { userId: callerId, emoji } } });
  }
  return announceUpdate(otherId, await Message.findById(message._id));
}

/** Deletes the caller's own message for both sides. */
async function deleteMessage({ callerPhone, messageId }) {
  const { message, isMine, otherId } = await findOwnMessage(callerPhone, messageId);
  if (!isMine) throw new ChatError(403, 'error', 'You can delete only your own messages.');
  if (message.isDeleted) return formatMessage(message);

  await Message.updateOne(
    { _id: message._id },
    { $set: { text: DELETED_TEXT, image: '', reactions: [], isDeleted: true } }
  );
  // Replies carry a copy of the text
  await Message.updateMany(
    { conversationId: message.conversationId, 'replyTo.id': message._id.toString() },
    { $set: { 'replyTo.text': DELETED_TEXT } }
  );
  const [latest] = await Message.find({ conversationId: message.conversationId }).sort({ createdAt: -1, _id: -1 }).limit(1).lean();
  if (latest && latest._id.toString() === message._id.toString()) {
    await Conversation.updateOne({ _id: message.conversationId }, { $set: { lastMessage: DELETED_TEXT } }, { timestamps: false });
  }
  cloudinaryService.deleteImage(message.image)
    .catch((error) => console.error('[Chat] Could not delete the photo:', error.message));
  return announceUpdate(otherId, await Message.findById(message._id));
}

/** Marks everything the reader received as read and tells the sender, so their ticks update live. */
async function markConversationRead(conversationId, readerId, senderId) {
  const result = await Message.updateMany(
    { conversationId, receiverId: readerId, status: { $ne: 'read' } },
    { $set: { status: 'read', isRead: true } }
  );
  if (result && result.modifiedCount > 0) {
    require('./socket.service').emitToUser(String(senderId), 'messagesRead', { by: String(readerId) });
  }
}

async function markRead({ callerId, targetUserId }) {
  if (!isObjectId(targetUserId)) return;
  const conversation = await Conversation.findOne({ participants: { $all: [callerId, targetUserId] } });
  if (conversation) await markConversationRead(conversation._id, callerId, targetUserId);
}

/** Whether both sides accepted and neither blocked the other. */
async function canChat(callerPhone, targetUserId) {
  if (!isObjectId(targetUserId)) return false;
  const [caller, target] = await Promise.all([User.findOne({ phone: callerPhone }), User.findById(targetUserId)]);
  if (!caller || !target) return false;
  if ((caller.blockedUsers || []).includes(target.phone) || (target.blockedUsers || []).includes(callerPhone)) return false;
  const accepted = await Interest.find({
    status: 'accepted',
    $or: [
      { from_phone: callerPhone, to_phone: target.phone },
      { from_phone: target.phone, to_phone: callerPhone }
    ]
  });
  return accepted.some((i) => i.from_phone === callerPhone) && accepted.some((i) => i.from_phone === target.phone);
}

async function getMessages({ callerPhone, targetUserId, page, limit }) {
  await assertChatEnabled();

  const caller = await User.findOne({ phone: callerPhone });
  if (!caller) throw new ChatError(404, 'error', 'User not found.');
  if (!isObjectId(targetUserId)) throw new ChatError(400, 'error', 'Invalid user id.');

  const conversation = await Conversation.findOne({ participants: { $all: [caller._id, targetUserId] } });
  if (!conversation) return [];

  const safePage = Math.max(parseInt(page, 10) || 1, 1);
  const safeLimit = Math.min(Math.max(parseInt(limit, 10) || 50, 1), 100);

  await markConversationRead(conversation._id, caller._id, targetUserId);

  const messages = await Message.find({ conversationId: conversation._id })
    .sort({ createdAt: -1, _id: -1 })
    .skip((safePage - 1) * safeLimit)
    .limit(safeLimit)
    .lean();

  return messages.reverse().map(formatMessage);
}

module.exports = {
  ChatError,
  assertChatEnabled,
  canChat,
  deleteMessage,
  getMessages,
  markRead,
  reactToMessage,
  sendMessage
};
