// server/data/store.js
// MongoDB-backed data store
require('dotenv').config();

const mongoose   = require('mongoose');
const { slugify } = require('../utils/slug');
const Post       = require('../models/post');
const Comment    = require('../models/Comment');
const Subscriber = require('../models/Subscriber');
const Message    = require('../models/Message');
const Settings   = require('../models/Settings');
const AuditLog   = require('../models/AuditLog');

// ─────────────────────────────────────────────────────────────────────────────
// Admin credentials
// ─────────────────────────────────────────────────────────────────────────────
const adminUser = {
  username: process.env.ADMIN_USERNAME || 'admin',
  password: process.env.ADMIN_PASSWORD || 'changeme',
  name:     process.env.ADMIN_NAME     || 'Site Administrator'
};

// ─────────────────────────────────────────────────────────────────────────────
// Default site settings
// ─────────────────────────────────────────────────────────────────────────────
const DEFAULT_SETTINGS = {
  heroTitle:    'Hon. Leke Abejide',
  heroSubtitle: 'Member, House of Representatives - Yagba Federal Constituency - Chairman, House Committee on Customs & Excise',
  footerAbout:  'Rt. Hon. Elder Leke Joseph Abejide - Member, House of Representatives, Yagba Federal Constituency, Kogi State.',
  facebookUrl:  'https://www.facebook.com/profile.php?id=100051326707777',
  instagramUrl: 'https://www.instagram.com/hon.lekeabejide',
  twitterUrl:   '#',
  contactEmail: 'ayanisolomon1@gmail.com',
  navLinks: [
    { label: 'Blog',    href: '/' },
    { label: 'About',   href: '/about' },
    { label: 'Contact', href: '/contact' }
  ]
};

// ─────────────────────────────────────────────────────────────────────────────
// Seed posts
// ─────────────────────────────────────────────────────────────────────────────
const SEED_POSTS = [];

// ─────────────────────────────────────────────────────────────────────────────
// Seed on first boot
// ─────────────────────────────────────────────────────────────────────────────
async function seedIfEmpty() {
  const count = await Post.countDocuments();
  if (count === 0) {
    await Post.insertMany(SEED_POSTS);
    console.log('Seeded', SEED_POSTS.length, 'initial posts.');
  }
  const sc = await Settings.countDocuments({ key: 'site' });
  if (sc === 0) {
    await Settings.create({ key: 'site', value: DEFAULT_SETTINGS });
    console.log('Seeded default site settings.');
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Slug helpers & toPlain
// ─────────────────────────────────────────────────────────────────────────────
async function ensureUniqueSlug(base, excludeId) {
  const root = base || 'post';
  let candidate = root;
  let suffix = 1;

  while (true) {
    const query = {
      $or: [{ slug: candidate }, { slugHistory: candidate }]
    };
    if (excludeId) query._id = { $ne: excludeId };

    const clash = await Post.exists(query);
    if (!clash) return candidate;

    suffix += 1;
    candidate = `${root}-${suffix}`;
  }
}

function toPlain(doc) {
  if (!doc) return null;
  if (Array.isArray(doc)) return doc.map(toPlain);
  let obj   = doc.toObject ? doc.toObject() : doc;
  const plain = JSON.parse(JSON.stringify(obj));
  if (obj._id) plain.id = obj._id.toString();
  return plain;
}

// ─────────────────────────────────────────────────────────────────────────────
// POSTS
// ─────────────────────────────────────────────────────────────────────────────

// Sort: manually-ordered posts (order > 0) first by order DESC, then unordered by date DESC
async function getAllPosts() {
  const docs = await Post.find({ status: { $ne: 'draft' } })
    .sort({ order: -1, createdAt: -1 }).lean();
  return toPlain(docs);
}

async function getAllPostsAdmin() {
  const docs = await Post.find().sort({ order: -1, createdAt: -1 }).lean();
  return toPlain(docs);
}

async function getPostById(id) {
  try {
    const doc = await Post.findById(id).lean();
    return toPlain(doc);
  } catch (e) {
    return null;
  }
}

async function resolvePostReference(value) {
  if (!value) return null;
  try {
    let doc = await Post.findOne({ slug: value }).lean();
    if (doc) return { post: toPlain(doc), matchedBy: 'slug' };

    doc = await Post.findOne({ slugHistory: value }).lean();
    if (doc) return { post: toPlain(doc), matchedBy: 'slugHistory' };

    if (mongoose.Types.ObjectId.isValid(value)) {
      doc = await Post.findById(value).lean();
      if (doc) return { post: toPlain(doc), matchedBy: 'id' };
    }
    return null;
  } catch (e) {
    return null;
  }
}

async function getPostBySlugOrId(slugOrId) {
  const resolved = await resolvePostReference(slugOrId);
  return resolved ? resolved.post : null;
}

async function getPostsPage({
  category,
  search,
  tag,
  dateFrom,
  dateTo,
  sort,
  page = 1,
  limit = 9,
  full = false,
} = {}) {
  const query = { status: { $ne: 'draft' } };

  if (category && category !== 'all') {
    query.category = { $regex: `^${escapeRegex(category)}$`, $options: 'i' };
  }

  if (search) {
    const rx = new RegExp(escapeRegex(search), 'i');
    query.$or = [{ title: rx }, { excerpt: rx }, { content: rx }];
  }

  if (tag) {
    query.tags = { $regex: `^${escapeRegex(tag)}$`, $options: 'i' };
  }

  if (dateFrom || dateTo) {
    query.createdAt = {};
    if (dateFrom) query.createdAt.$gte = new Date(dateFrom);
    if (dateTo) {
      const to = new Date(dateTo);
      to.setHours(23, 59, 59, 999);
      query.createdAt.$lte = to;
    }
  }

  const safePage  = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 9));
  const skip      = (safePage - 1) * safeLimit;

  let finder = Post.find(query);
  if (!full) finder = finder.select('-blocks -content -slugHistory');
  finder = finder
    .sort(sort === 'popular' ? { views: -1 } : { order: -1, createdAt: -1 })
    .skip(skip)
    .limit(safeLimit);

  const [docs, total] = await Promise.all([
    finder.lean(),
    Post.countDocuments(query),
  ]);

  return {
    posts: toPlain(docs),
    total,
    page: safePage,
    pages: Math.ceil(total / safeLimit) || 0,
  };
}

async function getLatestPostsForHome(limit = 12) {
  const docs = await Post.find({ status: { $ne: 'draft' } })
    .sort({ createdAt: -1 })
    .limit(limit)
    .select('title slug excerpt image category createdAt')
    .lean();
  return toPlain(docs);
}

async function createPost(data) {
  const dateStr = data.date ||
    new Date().toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });

  let tags = [];
  if (Array.isArray(data.tags)) {
    tags = data.tags.map(t => t.trim()).filter(Boolean);
  } else if (typeof data.tags === 'string' && data.tags.trim()) {
    tags = data.tags.split(',').map(t => t.trim()).filter(Boolean);
  }

  const slug = await ensureUniqueSlug(slugify(data.title));
  delete data.slugHistory;
  delete data.regenerateSlug;

  const doc = await Post.create({
    ...data,
    slug,
    date:     dateStr,
    featured: data.featured === true || data.featured === 'true',
    hasVideo: data.hasVideo === true || data.hasVideo === 'true',
    images:   data.images || (data.image ? [data.image] : []),
    status:   data.status || 'published',
    tags,
    views:    0,
    likes:    0,
  });
  return toPlain(doc);
}

async function updatePost(id, data) {
  try {
    data = Object.assign({}, data);
    const regenerateSlug = data.regenerateSlug === true || data.regenerateSlug === 'true';
    delete data.regenerateSlug;
    delete data.slugHistory;

    if (data.featured !== undefined) data.featured = (data.featured === true || data.featured === 'true');
    if (data.hasVideo !== undefined) data.hasVideo = (data.hasVideo === true || data.hasVideo === 'true');

    if (data.tags !== undefined) {
      if (Array.isArray(data.tags)) {
        data.tags = data.tags.map(t => t.trim()).filter(Boolean);
      } else if (typeof data.tags === 'string' && data.tags.trim()) {
        data.tags = data.tags.split(',').map(t => t.trim()).filter(Boolean);
      } else {
        data.tags = [];
      }
    }

    const existing = await Post.findById(id).lean();
    if (!existing) return null;

    if (regenerateSlug) {
      const newSlug = await ensureUniqueSlug(slugify(data.title || existing.title), id);
      const oldSlug = existing.slug;

      if (oldSlug && oldSlug !== newSlug) {
        const history = Array.isArray(existing.slugHistory) ? existing.slugHistory.slice() : [];
        if (!history.includes(oldSlug)) history.push(oldSlug);
        data.slugHistory = history;
      }
      data.slug = newSlug;
    } else {
      delete data.slug;
    }

    const doc = await Post.findByIdAndUpdate(id, data, { new: true }).lean();
    return toPlain(doc);
  } catch (e) {
    console.error('Store updatePost error:', e);
    return null;
  }
}

async function deletePost(id) {
  try {
    const res = await Post.findByIdAndDelete(id);
    if (res) await Comment.deleteMany({ postId: id });
    return !!res;
  } catch (e) {
    return false;
  }
}

async function toggleFeatured(id) {
  try {
    const post = await Post.findById(id);
    if (!post) return null;
    post.featured = !post.featured;
    await post.save();
    return toPlain(post);
  } catch (e) {
    return null;
  }
}

// Reorder posts: orderedIds is an array of post IDs in desired display order (index 0 = top of page)
async function reorderPosts(orderedIds) {
  if (!Array.isArray(orderedIds) || !orderedIds.length) return;
  const total = orderedIds.length;
  // Assign order values: first ID gets highest order value (appears first on sort DESC)
  const ops = orderedIds.map((id, index) =>
    Post.findByIdAndUpdate(id, { order: total - index }, { new: false }).lean()
  );
  await Promise.all(ops);
}

async function getSliderPosts() {
  const docs = await Post.find({ featured: true, status: { $ne: 'draft' } })
    .sort({ order: -1, createdAt: -1 }).lean();
  return toPlain(docs).map(p => ({
    id:    p.id,
    image: p.image,
    title: p.title,
    link:  '/post/' + p.slug
  }));
}

async function getPopularPosts(limit = 5) {
  const docs = await Post.find({ status: { $ne: 'draft' } })
    .sort({ views: -1 })
    .limit(limit)
    .lean();
  return toPlain(docs);
}

// ─────────────────────────────────────────────────────────────────────────────
// NEW CATEGORY MANAGEMENT METHODS
// ─────────────────────────────────────────────────────────────────────────────

async function getCategories() {
  const settings = await getSettings();
  if (settings.categories && settings.categories.length) {
    return settings.categories;
  }
  // first-run fallback: seed from existing posts
  const posts = await getAllPosts();
  const derived = [...new Set(posts.map(p => p.category).filter(Boolean))].sort();
  return derived;
}

async function addCategory(name) {
  const trimmed = (name || '').trim();
  if (!trimmed) throw new Error('Category name is required.');

  const current = await getSettings();
  const cats    = current.categories ? [...current.categories] : await getCategories();

  if (cats.some(c => c.toLowerCase() === trimmed.toLowerCase())) {
    throw new Error(`Category "${trimmed}" already exists.`);
  }

  cats.push(trimmed);
  cats.sort((a, b) => a.localeCompare(b));

  await updateSettings({ ...current, categories: cats });
  return cats;
}

async function renameCategory(oldName, newName) {
  const old  = (oldName || '').trim();
  const next = (newName || '').trim();
  if (!old || !next) throw new Error('Both old and new names are required.');

  const current = await getSettings();
  const cats    = current.categories ? [...current.categories] : await getCategories();

  if (old.toLowerCase() === next.toLowerCase()) return cats; // no-op, return current list

  const idx = cats.findIndex(c => c.toLowerCase() === old.toLowerCase());
  if (idx === -1) throw new Error(`Category "${old}" not found.`);

  if (cats.some((c, i) => i !== idx && c.toLowerCase() === next.toLowerCase())) {
    throw new Error(`Category "${next}" already exists.`);
  }

  cats[idx] = next;
  cats.sort((a, b) => a.localeCompare(b));

  // Bulk-update all posts that had the old category name
  await Post.updateMany(
    { category: { $regex: new RegExp(`^${escapeRegex(old)}$`, 'i') } },
    { $set: { category: next } }
  );

  await updateSettings({ ...current, categories: cats });
  return cats;
}

async function deleteCategory(name, { force = false } = {}) {
  const trimmed = (name || '').trim();
  if (!trimmed) throw new Error('Category name is required.');

  const current = await getSettings();
  const cats    = current.categories ? [...current.categories] : await getCategories();

  const idx = cats.findIndex(c => c.toLowerCase() === trimmed.toLowerCase());
  if (idx === -1) throw new Error(`Category "${trimmed}" not found.`);

  cats.splice(idx, 1);

  if (force) {
    await Post.updateMany(
      { category: { $regex: new RegExp(`^${escapeRegex(trimmed)}$`, 'i') } },
      { $set: { category: '' } }
    );
  }

  await updateSettings({ ...current, categories: cats });
  return cats;
}

function escapeRegex(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

// ─────────────────────────────────────────────────────────────────────────────
// COUNTERS
// ─────────────────────────────────────────────────────────────────────────────
async function incrementViews(postId) {
  try {
    const mongoose = require('mongoose');
    const query = mongoose.Types.ObjectId.isValid(postId)
      ? { _id: postId }
      : { slug: postId };
    const doc = await Post.findOneAndUpdate(
      query,
      { $inc: { views: 1 } },
      { returnDocument: 'after' }
    ).lean();
    return toPlain(doc);
  } catch (e) {
    console.error('incrementViews error:', e);
    return null;
  }
}

async function incrementLikes(postId) {
  try {
    const doc = await Post.findByIdAndUpdate(
      postId,
      { $inc: { likes: 1 } },
      { new: true }
    ).lean();
    return toPlain(doc);
  } catch (e) {
    console.error('incrementLikes error:', e);
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// COMMENTS
// ─────────────────────────────────────────────────────────────────────────────
async function getCommentsByPost(postId) {
  try {
    // Comments were historically keyed by whichever URL segment was used
    // (ObjectId or slug). Match every identifier this post has ever had.
    const ids = new Set([String(postId)]);
    let post = null;

    if (mongoose.Types.ObjectId.isValid(postId)) {
      post = await Post.findById(postId).lean();
    }
    if (!post) post = await Post.findOne({ slug: postId }).lean();
    if (!post) post = await Post.findOne({ slugHistory: postId }).lean();

    if (post) {
      ids.add(post._id.toString());
      if (post.slug) ids.add(post.slug);
      (post.slugHistory || []).forEach(s => ids.add(s));
    }

    const docs = await Comment.find({ postId: { $in: [...ids] } })
      .sort({ createdAt: 1 }).lean();
    return toPlain(docs);
  } catch (e) {
    return [];
  }
}

async function addComment(postId, name, email, message) {
  const dateStr = new Date().toLocaleDateString('en-GB', {
    year: 'numeric', month: 'long', day: 'numeric'
  });
  const doc = await Comment.create({
    postId,
    name:     name.trim(),
    email:    email.trim(),
    message:  message.trim(),
    date:     dateStr,
    approved: true
  });
  return toPlain(doc);
}

async function deleteComment(id) {
  try {
    return !!(await Comment.findByIdAndDelete(id));
  } catch (e) {
    return false;
  }
}

async function getAllComments() {
  const docs = await Comment.find().sort({ createdAt: -1 }).lean();
  return toPlain(docs);
}

// ─────────────────────────────────────────────────────────────────────────────
// CONTACT MESSAGES
// ─────────────────────────────────────────────────────────────────────────────
async function addContactMessage(name, email, subject, message) {
  const dateStr = new Date().toLocaleDateString('en-GB', {
    year: 'numeric', month: 'long', day: 'numeric'
  });
  const doc = await Message.create({
    name:    name.trim(),
    email:   email.trim(),
    subject: subject.trim(),
    message: message.trim(),
    date:    dateStr,
    read:    false
  });
  return toPlain(doc);
}

async function getAllMessages() {
  const docs = await Message.find().sort({ createdAt: -1 }).lean();
  return toPlain(docs);
}

async function markMessageRead(id) {
  try {
    const doc = await Message.findByIdAndUpdate(id, { read: true }, { new: true }).lean();
    return toPlain(doc);
  } catch (e) {
    return null;
  }
}

async function deleteMessage(id) {
  try {
    return !!(await Message.findByIdAndDelete(id));
  } catch (e) {
    return false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SUBSCRIBERS
// ─────────────────────────────────────────────────────────────────────────────
async function addSubscriber(email) {
  const exists = await Subscriber.findOne({ email: email.toLowerCase() });
  if (exists) return { exists: true };
  const dateStr = new Date().toLocaleDateString('en-GB');
  const sub = await Subscriber.create({ email: email.toLowerCase(), date: dateStr });
  return { exists: false, sub: toPlain(sub) };
}

async function getAllSubscribers() {
  const docs = await Subscriber.find().sort({ createdAt: -1 }).lean();
  return toPlain(docs);
}

async function deleteSubscriber(id) {
  try {
    return !!(await Subscriber.findByIdAndDelete(id));
  } catch (e) {
    return false;
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// SETTINGS
// ─────────────────────────────────────────────────────────────────────────────
async function getSettings() {
  const doc = await Settings.findOne({ key: 'site' }).lean();
  return doc
    ? Object.assign({}, DEFAULT_SETTINGS, doc.value)
    : Object.assign({}, DEFAULT_SETTINGS);
}

async function updateSettings(data) {
  const current = await getSettings();
  const merged  = Object.assign({}, current, data);
  await Settings.findOneAndUpdate(
    { key: 'site' },
    { value: merged },
    { upsert: true }
  );
  return merged;
}

async function getAuditLogs({ page = 1, limit = 50, action, resourceType, actor, success, search } = {}) {
  const query = {};
  if (action) query.action = action;
  if (resourceType) query.resourceType = resourceType;
  if (actor) query.actor = { $regex: actor, $options: 'i' };
  if (success !== undefined && success !== '') query.success = success === true || success === 'true';
  if (search) {
    const escapedSearch = String(search).trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    query.$or = [
      { actor: { $regex: escapedSearch, $options: 'i' } },
      { action: { $regex: escapedSearch, $options: 'i' } },
      { resourceType: { $regex: escapedSearch, $options: 'i' } },
      { resourceId: { $regex: escapedSearch, $options: 'i' } },
    ];
  }

  const safePage = Math.max(1, parseInt(page, 10) || 1);
  const safeLimit = Math.min(100, Math.max(1, parseInt(limit, 10) || 50));
  const skip = (safePage - 1) * safeLimit;
  const [logs, total, successTotal, failedTotal] = await Promise.all([
    AuditLog.find(query).sort({ createdAt: -1 }).skip(skip).limit(safeLimit).lean(),
    AuditLog.countDocuments(query),
    AuditLog.countDocuments({ ...query, success: true }),
    AuditLog.countDocuments({ ...query, success: false }),
  ]);

  return {
    logs: toPlain(logs),
    pagination: {
      page: safePage,
      limit: safeLimit,
      total,
      totalPages: Math.ceil(total / safeLimit),
      successTotal,
      failedTotal,
    },
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// STATS — admin dashboard
// ─────────────────────────────────────────────────────────────────────────────
async function getStats() {
  const [
    totalPosts,
    featuredPosts,
    draftPosts,
    totalComments,
    totalMessages,
    unreadMessages,
    totalSubscribers,
    catList,
    totalViewsAgg,
    totalLikesAgg
  ] = await Promise.all([
    Post.countDocuments({ status: { $ne: 'draft' } }),
    Post.countDocuments({ featured: true }),
    Post.countDocuments({ status: 'draft' }),
    Comment.countDocuments(),
    Message.countDocuments(),
    Message.countDocuments({ read: false }),
    Subscriber.countDocuments(),
    Post.distinct('category'),
    Post.aggregate([{ $group: { _id: null, total: { $sum: '$views' } } }]),
    Post.aggregate([{ $group: { _id: null, total: { $sum: '$likes' } } }]),
  ]);

  return {
    totalPosts,
    featuredPosts,
    draftPosts,
    totalComments,
    totalMessages,
    unreadMessages,
    totalSubscribers,
    categories:  catList.length,
    totalViews:  totalViewsAgg[0]  ? totalViewsAgg[0].total  : 0,
    totalLikes:  totalLikesAgg[0]  ? totalLikesAgg[0].total  : 0,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// EXPORTS
// ─────────────────────────────────────────────────────────────────────────────
module.exports = {
  adminUser,
  seedIfEmpty,

  // Posts
  getAllPosts,
  getAllPostsAdmin,
  getPostById,
  getPostBySlugOrId,
  resolvePostReference,
  getPostsPage,
  getLatestPostsForHome,
  createPost,
  updatePost,
  deletePost,
  toggleFeatured,
  reorderPosts,

  // Categories
  getCategories,
  addCategory,
  renameCategory,
  deleteCategory,

  // Slider & Popular
  getSliderPosts,
  getPopularPosts,
  incrementViews,
  incrementLikes,

  // Comments
  getCommentsByPost,
  addComment,
  deleteComment,
  getAllComments,

  // Messages
  addContactMessage,
  getAllMessages,
  markMessageRead,
  deleteMessage,

  // Subscribers
  addSubscriber,
  getAllSubscribers,
  deleteSubscriber,

  // Settings
  getSettings,
  updateSettings,
  getAuditLogs,

  // Stats
  getStats,
};
