// server/models/Post.js
const mongoose = require('mongoose');
const { slugify } = require('../utils/slug');

// A "block" is one unit of content — either text or media
const blockSchema = new mongoose.Schema({
  type:      { type: String, enum: ['text', 'image', 'video'], required: true },
  // text block
  text:      { type: String, default: '' },
  // image block
  image:     { type: String, default: '' },
  publicId:  { type: String, default: '' },      // Cloudinary public_id
  caption:   { type: String, default: '' },
  // video block
  videoType: { type: String, default: 'none' }, // 'youtube' | 'upload'
  videoUrl:  { type: String, default: '' },      // youtube URL
  videoSrc:  { type: String, default: '' },      // uploaded file path
}, { _id: false });

const postSchema = new mongoose.Schema({
  title:    { type: String, required: true },
  category: { type: String, required: true },
  date:     { type: String },
  excerpt:  { type: String, required: true },

  // ── Slug for clean URLs (/post/my-post-title) ─────────────
  slug:        { type: String, unique: true, sparse: true },
  slugHistory: { type: [String], default: [] },

  // ── Legacy flat fields (kept for backwards compatibility) ──
  content:  { type: String, default: '' },
  image:    { type: String, default: '' },
  imagePublicId:   { type: String, default: '' },
  images:   { type: [String], default: [] },
  imagesPublicIds: { type: [String], default: [] },
  hasVideo: { type: Boolean, default: false },
  videoSrc: { type: String, default: '' },
  videoPublicId:   { type: String, default: '' },
  videoType:{ type: String, default: 'none' },
  videoUrl: { type: String, default: '' },

  // ── Block-based body ──────────────────────────────────────
  blocks:   { type: [blockSchema], default: [] },

  // ── Taxonomy ──────────────────────────────────────────────
  tags:     { type: [String], default: [] },

  // ── Engagement counters ───────────────────────────────────
  views:    { type: Number, default: 0 },
  likes:    { type: Number, default: 0 },

  // ── Status ────────────────────────────────────────────────
  featured: { type: Boolean, default: false },
  status:   { type: String, enum: ['published', 'draft'], default: 'published' },

  // ── Manual display order (higher value = shown first; 0 = date order) ────────
  order:    { type: Number, default: 0, index: true },

}, { timestamps: true });

// ── Generate a slug only when the document has none ───────────
// Editing a title must never silently change an existing URL.
postSchema.pre('save', function () {
  if (!this.slug) {
    this.slug = slugify(this.title);
  }
});

module.exports = mongoose.model('Post', postSchema);
