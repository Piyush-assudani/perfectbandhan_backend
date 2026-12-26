const jwt = require('jsonwebtoken');
const { Server } = require('socket.io');
const { createAdapter } = require('@socket.io/redis-adapter');
const User = require('../models/user.model');
const redisService = require('./redis.service');
const chatService = require('./chat.service');

const MAX_MESSAGES_PER_SECOND = 3;
const SPAM_BLOCK_MS = 60 * 1000;

// Rate limiter trackers: userId -> state
const rateLimits = new Map();
const blockList = new Map();

let io;

const roomFor = (userId) => `user_${userId}`;

/** Returns an error message if the user is sending too fast, otherwise null. */
function checkSpam(userId) {
  const now = Date.now();
  if (now < (blockList.get(userId) || 0)) {
    return 'Rate limit exceeded. Blocked for 1 minute.';
  }
  blockList.delete(userId);

  const rate = rateLimits.get(userId);
  if (!rate || now - rate.startTime >= 1000) {
    rateLimits.set(userId, { count: 1, startTime: now });
    return null;
  }
  rate.count++;
  if (rate.count > MAX_MESSAGES_PER_SECOND) {
    blockList.set(userId, now + SPAM_BLOCK_MS);
    return 'Sending too fast! Blocked for 1 minute.';
  }
  return null;
}

exports.init = async (httpServer) => {
  io = new Server(httpServer, {
    path: '/api/socket.io',
    cors: {
      origin: '*',
      methods: ['GET', 'POST']
    }
  });

  // Initialize Redis adapter for multi-instance scaling
  if (redisService.isReady && redisService.client) {
    try {
      const pubClient = redisService.client.duplicate();
      const subClient = redisService.client.duplicate();
      await pubClient.connect();
      await subClient.connect();
      io.adapter(createAdapter(pubClient, subClient));
      console.log('[Socket.io] ✅ Redis adapter initialized for multi-instance scaling');
    } catch (err) {
      console.warn('[Socket.io] ⚠️ Redis adapter failed, using in-memory:', err.message);
    }
  }

  // The user is taken from the signed token. A userId sent by the client is never trusted.
  io.use(async (socket, next) => {
    try {
      const token = (socket.handshake.auth && socket.handshake.auth.token) || socket.handshake.query.token;
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      const user = decoded.phone
        ? await User.findOne({ phone: decoded.phone })
        : decoded.googleId
          ? await User.findOne({ googleId: decoded.googleId })
          : null;
      if (!user) return next(new Error('Unauthorized'));
      socket.data.userId = user._id.toString();
      socket.data.phone = user.phone;
      return next();
    } catch (_) {
      return next(new Error('Unauthorized'));
    }
  });

  io.on('connection', (socket) => {
    const { userId, phone } = socket.data;
    socket.join(roomFor(userId));

    socket.on('sendMessage', async (payload) => {
      const { id: localId, receiverId, text } = payload || {};
      try {
        const spamError = checkSpam(userId);
        if (spamError) return socket.emit('messageError', { error: spamError, localId });

        const message = await chatService.sendMessage({ callerPhone: phone, targetUserId: receiverId, text });
        socket.emit('messageSent', { ...message, localId });
      } catch (error) {
        if (!(error instanceof chatService.ChatError)) {
          console.error('Socket sendMessage Error:', error);
        }
        socket.emit('messageError', {
          error: error instanceof chatService.ChatError ? error.message : 'Failed to send message.',
          localId
        });
      }
    });

    // Typing dots. The permission is remembered for a minute so that not every keystroke hits the database.
    const typingAllowed = new Map();
    socket.on('typing', async (payload) => {
      const receiverId = payload && payload.receiverId;
      if (typeof receiverId !== 'string') return;
      try {
        let entry = typingAllowed.get(receiverId);
        if (!entry || Date.now() > entry.until) {
          entry = { isAllowed: await chatService.canChat(phone, receiverId), until: Date.now() + 60 * 1000 };
          if (typingAllowed.size > 50) typingAllowed.clear();
          typingAllowed.set(receiverId, entry);
        }
        if (entry.isAllowed) exports.emitToUser(receiverId, 'typing', { from: userId });
      } catch (error) {
        console.warn('[Socket.io] Typing failed:', error.message);
      }
    });

    socket.on('markRead', async (payload) => {
      try {
        await chatService.markRead({ callerId: userId, targetUserId: payload && payload.senderId });
      } catch (error) {
        console.warn('[Socket.io] markRead failed:', error.message);
      }
    });

    socket.on('disconnect', () => {
      rateLimits.delete(userId);
    });
  });
};

exports.isUserOnline = async (userId) => {
  if (!io) return false;
  try {
    const sockets = await io.in(roomFor(userId)).fetchSockets();
    return sockets.length > 0;
  } catch (err) {
    console.warn('[Socket.io] Presence check failed:', err.message);
    return false;
  }
};

exports.emitToUser = (userId, event, payload) => {
  if (io) io.to(roomFor(userId)).emit(event, payload);
};

exports.close = () => {
  if (io) io.disconnectSockets(true);
};
