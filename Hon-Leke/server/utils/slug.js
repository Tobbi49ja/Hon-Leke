// Shared slug utility — used by the Post model and the data store.
function slugify(text) {
  const slug = String(text || '')
    .toLowerCase().trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-');
  if (slug.length <= 100) return slug;
  const cut = slug.slice(0, 100);
  const lastHyphen = cut.lastIndexOf('-');
  if (lastHyphen > 0) return cut.slice(0, lastHyphen).replace(/-+$/, '');
  return cut.replace(/-+$/, '');
}

module.exports = { slugify };