// server/sitemap-cache.js
// In-memory sitemap cache (10 minutes) shared by server.js and admin routes.

const TTL_MS = 10 * 60 * 1000;

let entry = { key: '', xml: null, expiresAt: 0 };

module.exports = {
  get(key) {
    if (entry.xml && entry.key === key && entry.expiresAt > Date.now()) {
      return entry.xml;
    }
    return null;
  },

  set(key, xml) {
    entry = { key, xml, expiresAt: Date.now() + TTL_MS };
  },

  invalidate() {
    entry = { key: '', xml: null, expiresAt: 0 };
  },
};
