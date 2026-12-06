// server/scripts/backfill-slugs.js
// One-off migration: ensure every post has a unique slug.
// Run once with: node server/scripts/backfill-slugs.js
require('dotenv').config();

const mongoose = require('mongoose');

// The unique index may not exist yet (and may fail to build while duplicates
// remain). Handle uniqueness explicitly in this migration.
mongoose.set('autoIndex', false);

const Post = require('../models/post');
const { slugify } = require('../utils/slug');

function isValidSlug(value) {
  return /^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value);
}

async function run() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.error('MONGODB_URI is not set. Aborting.');
    process.exit(1);
  }

  await mongoose.connect(uri);
  console.log('Connected to MongoDB.');

  const posts = await Post.find().sort({ createdAt: 1, _id: 1 }).lean();

  // Process posts that already have a valid slug first so their live URLs are
  // preserved. Posts without a usable slug are filled in afterwards.
  posts.sort((a, b) => {
    const aValid = isValidSlug(String(a.slug || '').trim());
    const bValid = isValidSlug(String(b.slug || '').trim());
    if (aValid !== bValid) return aValid ? -1 : 1;
    return 0;
  });

  const used = new Set();
  let updated = 0;
  let unchanged = 0;

  for (const post of posts) {
    const current = String(post.slug || '').trim();
    const validCurrent = isValidSlug(current);
    const base = validCurrent ? current : (slugify(post.title) || 'post');

    let candidate = base;
    let suffix = 1;
    while (used.has(candidate)) {
      suffix += 1;
      candidate = `${base}-${suffix}`;
    }
    used.add(candidate);

    if (candidate !== current) {
      await Post.updateOne({ _id: post._id }, { $set: { slug: candidate } });
      updated += 1;
      console.log(`  updated ${post._id}: "${current || '(none)'}" -> "${candidate}"`);
    } else {
      unchanged += 1;
    }
  }

  console.log(`Slugs: ${updated} updated, ${unchanged} already unique, ${posts.length} total.`);

  // Rebuild slug_1 as a unique + sparse index (the old schema created it
  // non-unique, so declaring unique: true alone does not replace it).
  try {
    await Post.collection.dropIndex('slug_1');
    console.log('Dropped old slug index.');
  } catch (err) {
    if (err.code !== 27 && err.codeName !== 'IndexNotFound') {
      console.warn('Could not drop old slug index:', err.message);
    }
  }

  try {
    await Post.collection.createIndex(
      { slug: 1 },
      { unique: true, sparse: true, name: 'slug_1' }
    );
    console.log('Created unique slug index.');
  } catch (err) {
    console.error('Could not create unique slug index:', err.message);
    process.exitCode = 1;
  }

  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error('Backfill failed:', err);
  try { await mongoose.disconnect(); } catch (_) {}
  process.exit(1);
});
