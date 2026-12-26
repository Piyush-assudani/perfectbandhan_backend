const mongoose = require('mongoose');
const Post = require('../models/post.model');
const User = require('../models/user.model');
const Block = require('../models/block.model');
const cloudinaryService = require('../services/cloudinary.service');
const { isObjectId, publicPhoto } = require('../utils/userHelpers');

// Anti-spam tracker for comments (phone -> timestamp)
const recentCommentTimes = new Map();

// Members see each other's user id instead of the phone number
const publicAuthorId = (post, isMine) =>
  isMine ? post.authorPhone : (post.author ? post.author.toString() : '');

const formatPost = (post, currentPhone) => {
  const isMine = post.authorPhone === currentPhone;
  const likes = post.likes || [];
  const comments = post.comments || [];
  return {
    id: post._id.toString(),
    _id: post._id.toString(),
    authorPhone: publicAuthorId(post, isMine),
    authorName: post.authorName,
    authorPhoto: post.authorPhoto,
    authorCity: post.authorCity,
    location: post.location,
    mediaUrl: post.mediaUrl,
    caption: post.caption,
    createdAt: post.createdAt,
    likesCount: likes.length,
    commentsCount: comments.length,
    comments: comments.map((c) => ({
      phone: c.phone === currentPhone ? c.phone : '',
      name: c.name,
      text: c.text,
      createdAt: c.createdAt
    })),
    isLiked: likes.some((l) => l.phone === currentPhone),
    isMine
  };
};

/** Phones that blocked the user or were blocked by them. */
const getBlockedPhones = async (phone) => {
  const blocks = await Block.find({ $or: [{ blockerPhone: phone }, { blockedPhone: phone }] }).lean();
  return blocks.map((b) => (b.blockerPhone === phone ? b.blockedPhone : b.blockerPhone));
};

/**
 * Create a new Post (Instagram-style photo feed post)
 */
exports.createPost = async (req, res) => {
  try {
    const userPhone = req.user && req.user.phone;
    if (!userPhone) {
      return res.status(401).json({ status: 'error', message: 'Unauthorized. Phone missing in token.' });
    }

    let { mediaUrl, caption = '', location = '' } = req.body;

    if (!mediaUrl || typeof mediaUrl !== 'string' || !mediaUrl.trim()) {
      return res.status(400).json({ status: 'error', message: 'A post must have a valid media/image URL.' });
    }
    mediaUrl = mediaUrl.trim();

    // Sanitize string inputs
    caption = typeof caption === 'string' ? caption.trim() : '';
    location = typeof location === 'string' ? location.trim() : '';

    if (caption.length > 1000) {
      return res.status(400).json({ status: 'error', message: 'Caption is too long (maximum 1000 characters).' });
    }
    if (location.length > 100) {
      location = location.substring(0, 100);
    }

    // Retrieve author details from DB
    const authorUser = await User.findOne({ phone: userPhone }).lean();
    if (!authorUser) {
      return res.status(404).json({ status: 'error', message: 'User profile not found.' });
    }

    const authorName = `${authorUser.firstName || ''} ${authorUser.lastName || ''}`.trim() || 'Community Member';
    const authorPhoto = publicPhoto(authorUser);

    // Base64 from the gallery goes to Cloudinary; anything else must be a web URL
    if (mediaUrl.startsWith('data:image/')) {
      mediaUrl = await cloudinaryService.uploadImage(mediaUrl);
    } else if (!/^https?:\/\//i.test(mediaUrl)) {
      return res.status(400).json({ status: 'error', message: 'Please provide a valid image URL (starting with https://).' });
    }

    const newPost = new Post({
      author: authorUser._id,
      authorPhone: userPhone,
      authorName,
      authorPhoto,
      authorCity: location || authorUser.city || '',
      location,
      mediaUrl,
      caption
    });

    await newPost.save();

    return res.status(201).json({
      status: 'success',
      message: 'Post created successfully!',
      data: formatPost(newPost, userPhone)
    });
  } catch (error) {
    console.error('[Create Post Error]:', error);
    return res.status(500).json({ status: 'error', message: 'Failed to create post. Please try again.' });
  }
};

/**
 * Get Social Feed Posts (excluding blocked users)
 */
exports.getFeedPosts = async (req, res) => {
  try {
    const currentPhone = req.user ? req.user.phone : null;

    // Safe pagination bounds: guarantees never NaN or negative
    const rawPage = parseInt(req.query.page, 10);
    const rawLimit = parseInt(req.query.limit, 10);
    const page = !isNaN(rawPage) && rawPage > 0 ? Math.min(rawPage, 1000) : 1;
    const limit = !isNaN(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 50) : 20;
    const skip = (page - 1) * limit;

    const blockedPhones = await getBlockedPhones(currentPhone);
    const query = {
      authorPhone: { $nin: blockedPhones }
    };

    const posts = await Post.find(query)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean();

    const formattedPosts = posts.map((post) => formatPost(post, currentPhone));

    return res.status(200).json({
      status: 'success',
      page,
      data: formattedPosts
    });
  } catch (error) {
    console.error('[Get Feed Posts Error]:', error);
    return res.status(500).json({ status: 'error', message: 'Failed to load posts.' });
  }
};

/**
 * Get Posts of a Specific User (for profile page grid)
 */
exports.getUserPosts = async (req, res) => {
  try {
    const { phone } = req.params;
    const currentPhone = req.user ? req.user.phone : null;

    if (!phone || typeof phone !== 'string' || !phone.trim()) {
      return res.status(400).json({ status: 'error', message: 'Valid phone parameter required.' });
    }

    const identifier = phone.trim();
    const author = isObjectId(identifier) ? await User.findById(identifier).lean() : null;
    const authorPhone = author ? author.phone : identifier;
    if ((await getBlockedPhones(currentPhone)).includes(authorPhone)) {
      return res.status(200).json({ status: 'success', data: [] });
    }

    const posts = await Post.find({ authorPhone })
      .sort({ createdAt: -1 })
      .lean();

    const formattedPosts = posts.map((post) => formatPost(post, currentPhone));

    return res.status(200).json({
      status: 'success',
      data: formattedPosts
    });
  } catch (error) {
    console.error('[Get User Posts Error]:', error);
    return res.status(500).json({ status: 'error', message: 'Failed to load user posts.' });
  }
};

/**
 * Toggle Like on a Post (Atomic & spam protected)
 */
exports.likePost = async (req, res) => {
  try {
    const currentPhone = req.user ? req.user.phone : null;
    if (!currentPhone) {
      return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }

    const { id } = req.params;
    if (!id || !mongoose.isValidObjectId(id)) {
      return res.status(400).json({ status: 'error', message: 'Invalid post ID format.' });
    }

    // Atomic, so two quick taps cannot add the same like twice or lose someone else's
    let isLiked = true;
    let post = await Post.findOneAndUpdate(
      { _id: id, 'likes.phone': { $ne: currentPhone } },
      { $push: { likes: { phone: currentPhone, likedAt: new Date() } } },
      { returnDocument: 'after' }
    );
    if (!post) {
      isLiked = false;
      post = await Post.findOneAndUpdate(
        { _id: id },
        { $pull: { likes: { phone: currentPhone } } },
        { returnDocument: 'after' }
      );
    }
    if (!post) {
      return res.status(404).json({ status: 'error', message: 'Post not found.' });
    }

    return res.status(200).json({
      status: 'success',
      isLiked,
      likesCount: post.likes.length
    });
  } catch (error) {
    console.error('[Like Post Error]:', error);
    return res.status(500).json({ status: 'error', message: 'Failed to update like status.' });
  }
};

/**
 * Add Comment to a Post (Safe, sanitized, rate-limited against double tap spam)
 */
exports.addComment = async (req, res) => {
  try {
    const currentPhone = req.user ? req.user.phone : null;
    if (!currentPhone) {
      return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }

    const { id } = req.params;
    if (!id || !mongoose.isValidObjectId(id)) {
      return res.status(400).json({ status: 'error', message: 'Invalid post ID format.' });
    }

    let { text } = req.body;
    if (!text || typeof text !== 'string' || !text.trim()) {
      return res.status(400).json({ status: 'error', message: 'Comment text cannot be empty.' });
    }
    text = text.trim();

    if (text.length > 300) {
      text = text.substring(0, 300);
    }

    // Anti-comment spam: prevent duplicate comments within 1.5 seconds from same user
    const now = Date.now();
    const lastCommentTime = recentCommentTimes.get(currentPhone) || 0;
    if (now - lastCommentTime < 1500) {
      return res.status(429).json({ status: 'error', message: 'Posting too fast. Please wait a moment.' });
    }
    if (recentCommentTimes.size > 5000) recentCommentTimes.clear();
    recentCommentTimes.set(currentPhone, now);

    const user = await User.findOne({ phone: currentPhone }).lean();
    const name = user ? `${user.firstName || ''} ${user.lastName || ''}`.trim() || 'Member' : 'Member';

    const comment = {
      phone: currentPhone,
      name,
      text,
      createdAt: new Date()
    };

    const post = await Post.findOneAndUpdate(
      { _id: id },
      { $push: { comments: comment } },
      { returnDocument: 'after' }
    );
    if (!post) {
      return res.status(404).json({ status: 'error', message: 'Post not found.' });
    }

    return res.status(201).json({
      status: 'success',
      comment,
      commentsCount: post.comments.length
    });
  } catch (error) {
    console.error('[Add Comment Error]:', error);
    return res.status(500).json({ status: 'error', message: 'Failed to add comment.' });
  }
};

/**
 * Delete own post
 */
exports.deletePost = async (req, res) => {
  try {
    const currentPhone = req.user ? req.user.phone : null;
    if (!currentPhone) {
      return res.status(401).json({ status: 'error', message: 'Unauthorized' });
    }

    const { id } = req.params;
    if (!id || !mongoose.isValidObjectId(id)) {
      return res.status(400).json({ status: 'error', message: 'Invalid post ID format.' });
    }

    const post = await Post.findById(id);
    if (!post) {
      return res.status(404).json({ status: 'error', message: 'Post not found.' });
    }

    if (post.authorPhone !== currentPhone && !req.user.isAdmin) {
      return res.status(403).json({ status: 'error', message: 'You can only delete your own posts.' });
    }

    await Post.deleteOne({ _id: id });

    return res.status(200).json({
      status: 'success',
      message: 'Post deleted successfully.'
    });
  } catch (error) {
    console.error('[Delete Post Error]:', error);
    return res.status(500).json({ status: 'error', message: 'Failed to delete post.' });
  }
};
