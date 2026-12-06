// Shared slug utility — used by the Post model and the data store.
function slugify(text) {
  return String(text || '')
    .toLowerCase().trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .slice(0, 80);
}

module.exports = { slugify };
