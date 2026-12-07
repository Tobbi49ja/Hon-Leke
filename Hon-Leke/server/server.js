// server/server.js
require('dotenv').config();

const express = require('express');
const multer  = require('multer');
const session = require('express-session');
const MongoStore = require('connect-mongo');
const compression = require('compression');
const helmet = require('helmet');
const path    = require('path');
const fs      = require('fs');
const crypto  = require('crypto');

const pkg = require('../package.json');
const ASSET_VERSION = pkg.version || '1';

const connectDB = require('./db');
const { seedIfEmpty } = require('./data/store');
const store     = require('./data/store');
const { apiLimiter, contactLimiter, requireAdmin } = require('./middleware/index');
const postsRouter   = require('./routes/posts');
const contactRouter = require('./routes/contact');
const adminRouter   = require('./routes/admin');
const sitemapCache  = require('./sitemap-cache');

process.on('unhandledRejection', (e) => console.error('unhandledRejection:', e));
process.on('uncaughtException', (e) => console.error('uncaughtException:', e));

const app  = express();
const PORT = process.env.PORT || 3000;

const SITE_NAME       = 'Hon. Leke Abejide';
const AUTHOR_NAME     = 'Leke Joseph Abejide';
const OG_LOCALE       = 'en_US';
const SERVER_START_ISO = new Date().toISOString();
const TWITTER_HANDLE  = (() => {
  const raw = (process.env.TWITTER_HANDLE || '').trim();
  if (!raw) return '';
  return raw.startsWith('@') ? raw : '@' + raw;
})();

app.set('trust proxy', 1); // trust Nginx reverse proxy

// ── Security headers ──────────────────────────────────────────────────────────
// TODO: replace script-src/style-src 'unsafe-inline' with per-request nonces.
// Inline GA snippets, page inline scripts, and inline style attributes currently
// require 'unsafe-inline' to keep the existing markup working.
app.use(helmet({
  crossOriginEmbedderPolicy: false,
  referrerPolicy: { policy: 'strict-origin-when-cross-origin' },
  contentSecurityPolicy: {
    directives: {
      defaultSrc: ["'self'"],
      scriptSrc: [
        "'self'",
        "'unsafe-inline'",
        "https://cdn.jsdelivr.net",
        "https://www.googletagmanager.com",
        "https://www.google-analytics.com",
      ],
      // Inline handlers (onclick/onerror/oncontextmenu) are used throughout the
      // existing markup. Remove this once those are converted to listeners.
      scriptSrcAttr: ["'unsafe-inline'"],
      styleSrc: [
        "'self'",
        "'unsafe-inline'",
        "https://fonts.googleapis.com",
        "https://cdn.jsdelivr.net",
      ],
      fontSrc: [
        "'self'",
        "https://fonts.gstatic.com",
        "https://cdn.jsdelivr.net",
        "data:",
      ],
      imgSrc: [
        "'self'",
        "data:",
        "blob:",
        "https://res.cloudinary.com",
        "https://www.googletagmanager.com",
        "https://www.google-analytics.com",
      ],
      mediaSrc: ["'self'", "data:", "blob:", "https://res.cloudinary.com"],
      connectSrc: [
        "'self'",
        "https://www.google-analytics.com",
        "https://*.google-analytics.com",
        "https://www.googletagmanager.com",
      ],
      frameSrc: [
        "'self'",
        "https://www.youtube.com",
        "https://www.youtube-nocookie.com",
      ],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
      formAction: ["'self'"],
      frameAncestors: ["'self'"],
    },
  },
}));

// Minimal Permissions-Policy (helmet v8 does not emit it).
app.use((req, res, next) => {
  res.setHeader(
    'Permissions-Policy',
    'camera=(), microphone=(), geolocation=(), payment=(), usb=()'
  );
  next();
});

// ── Compression (must be before static) ───────────────────────────────────────
app.use(compression());

// ── Middleware ─────────────────────────────────────────────────────────────────
app.use(express.json({ limit: '25mb' }));
app.use(express.urlencoded({ extended: true, limit: '25mb' }));
app.use(session({
  secret:            process.env.SESSION_SECRET,
  resave:            false,
  saveUninitialized: false,
  cookie: {
    maxAge:   24 * 60 * 60 * 1000,
    httpOnly: true,
    sameSite: 'lax',
    secure:   process.env.NODE_ENV === 'production',
  },
  store: MongoStore.create({
    mongoUrl: process.env.MONGODB_URI,
    collectionName: 'sessions',
    ttl: 14 * 24 * 60 * 60
  })
}));

const STATIC_EXT = /\.(css|js|png|jpg|jpeg|webp|svg|ico|woff2|woff|mp4)$/i;
const STATIC_PREFIXES = ['/css/', '/js/', '/image/', '/fonts/', '/video/', '/Logo.png', '/manifest.webmanifest'];

// Default dynamic/HTML responses revalidate; static mounts below are skipped.
app.use((req, res, next) => {
  const p = req.path || '';
  const isStatic = STATIC_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix))
    || STATIC_EXT.test(p);
  if (!isStatic) {
    res.setHeader('Cache-Control', 'no-cache, must-revalidate');
  }
  next();
});

// ── Web App Manifest ───────────────────────────────────────────────────────────
app.get('/manifest.webmanifest', (req, res) => {
  try {
    const file = fs.readFileSync(path.join(__dirname, '..', 'client', 'public', 'manifest.webmanifest'), 'utf8');
    res.setHeader('Content-Type', 'application/manifest+json; charset=utf-8');
    res.setHeader('Cache-Control', 'public, max-age=3600');
    res.send(file);
  } catch (err) {
    res.status(404).end();
  }
});

// ── Static Files ───────────────────────────────────────────────────────────────
const publicDir = path.join(__dirname, '..', 'client', 'public');
const longCache = { maxAge: '30d', immutable: true };
app.use('/css',   express.static(path.join(publicDir, 'css'),   longCache));
app.use('/js',    express.static(path.join(publicDir, 'js'),    longCache));
app.use('/image', express.static(path.join(publicDir, 'image'), longCache));
app.use('/fonts', express.static(path.join(publicDir, 'fonts'), longCache));
app.use(express.static(publicDir, { maxAge: '1h' }));
app.use('/admin/assets', express.static(path.join(__dirname, '..', 'admin', 'public')));

// ── API Routes ─────────────────────────────────────────────────────────────────
app.use('/api', apiLimiter);

// ── Public site settings — non-sensitive fields only ─────────────────────────
app.get('/api/settings', async (req, res) => {
  try {
    const s = await store.getSettings();
    res.json({
      success: true,
      settings: {
        siteName:     s.heroTitle || 'Hon. Leke Abejide',
        heroTitle:    s.heroTitle || 'Hon. Leke Abejide',
        description:  s.footerAbout || s.heroSubtitle || '',
        heroSubtitle: s.heroSubtitle || '',
        footerAbout:  s.footerAbout || '',
        facebookUrl:  s.facebookUrl || '',
        instagramUrl: s.instagramUrl || '',
        twitterUrl:   s.twitterUrl || '',
      },
    });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Failed to load settings.' });
  }
});

app.use('/api/posts',   postsRouter);
app.use('/api/contact', contactLimiter, contactRouter);
app.use('/api/subscribe', (req, res, next) => {
  req.url = '/subscribe';
  contactRouter(req, res, next);
});
app.use('/api/admin', adminRouter);

// ── Cloudinary helpers ─────────────────────────────────────────────────────────
function signedCloudinaryUrl(publicId, resourceType = 'image', transformation = '') {
  const cloudName = process.env.CLOUDINARY_CLOUD_NAME;
  const apiKey    = process.env.CLOUDINARY_API_KEY;
  const apiSecret = process.env.CLOUDINARY_API_SECRET;
  if (!cloudName || !apiKey || !apiSecret) return null;
  const toSign    = (transformation ? transformation + '/' : '') + publicId;
  const rawHash   = crypto.createHash('sha1').update(toSign + apiSecret).digest('base64');
  const signature = rawHash.replace(/\+/g, '-').replace(/\//g, '_').slice(0, 8);
  const transformPart = transformation ? `/${transformation}` : '';
  return `https://res.cloudinary.com/${cloudName}/${resourceType}/upload/s--${signature}--${transformPart}/${publicId}`;
}

function extractPublicId(url) {
  if (!url) return null;
  const match = url.match(/\/upload\/(?:v\d+\/)?(.+)$/);
  if (!match) return null;
  return match[1].replace(/\.[^.]+$/, '');
}

// Insert f_auto,q_auto,c_limit + width/height into Cloudinary /upload/ URLs.
// Non-Cloudinary URLs pass through unchanged.
function cldUrl(url, { w, h, crop } = {}) {
  if (!url) return '';
  const s = String(url);
  if (!/res\.cloudinary\.com/i.test(s) || !s.includes('/upload/')) return s;

  const transforms = ['f_auto', 'q_auto'];
  transforms.push(crop ? `c_${crop}` : 'c_limit');
  if (w) transforms.push(`w_${w}`);
  if (h) transforms.push(`h_${h}`);

  return s.replace('/upload/', `/upload/${transforms.join(',')}/`);
}

function escHtml(s) {
  return String(s || '')
    .replace(/&/g, '&amp;').replace(/"/g, '&quot;')
    .replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

// Crawlable, server-rendered cards used inside #posts-grid before hydration.
function renderServerPostCards(posts) {
  return posts.map((p) => {
    const url  = '/post/' + encodeURIComponent(p.slug);
    const cat  = p.category ? `<span class="post-cat-badge">${escHtml(p.category)}</span>` : '';
    const text = p.excerpt ? `<p>${escHtml(p.excerpt)}</p>` : '';
    return `<article class="post-card show ssr-post-card">
  <div class="post-card-body">
    ${cat}
    <h3><a href="${url}">${escHtml(p.title)}</a></h3>
    ${text}
    <a class="read-more" href="${url}">Read More <i class="bi bi-arrow-right"></i></a>
  </div>
</article>`;
  }).join('\n');
}

// ── Shared SEO helpers ────────────────────────────────────────────────────────
function escapeRegExp(str) {
  return String(str || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function getSiteUrl(req) {
  return process.env.SITE_URL || `${req.protocol}://${req.headers.host}`;
}

function toAbsoluteUrl(siteUrl, value) {
  if (!value) return '';
  const s = String(value);
  if (/^(https?:)?\/\//i.test(s) || s.startsWith('data:')) return s;
  return `${siteUrl}/${s.replace(/^\/+/, '')}`;
}

function toIsoDate(value) {
  if (!value) return '';
  const d = new Date(value);
  return isNaN(d.getTime()) ? '' : d.toISOString();
}

function toRfc822(value) {
  const d = new Date(value);
  return isNaN(d.getTime()) ? new Date().toUTCString() : d.toUTCString();
}

function fileLastmod(filePath) {
  try {
    return fs.statSync(filePath).mtime.toISOString();
  } catch (err) {
    return SERVER_START_ISO;
  }
}

function xmlEscape(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function imageMime(url) {
  const ext = String(url || '').split('?')[0].split('#')[0].split('.').pop().toLowerCase();
  if (ext === 'png')  return 'image/png';
  if (ext === 'webp') return 'image/webp';
  if (ext === 'gif')  return 'image/gif';
  if (ext === 'svg')  return 'image/svg+xml';
  return 'image/jpeg';
}

function postCoverImage(post) {
  if (!post) return '';
  if (post.image) return post.image;
  const block = (post.blocks || []).find(b => b.type === 'image' && b.image);
  return block ? block.image : '';
}

function metaTag(attr, key, content) {
  return `<meta ${attr}="${key}" content="${escHtml(content)}">`;
}

// Replace every matching meta tag with exactly one (never append duplicates).
function upsertMeta(html, attr, key, content) {
  if (content === undefined || content === null || content === '') return html;
  const re  = new RegExp(`<meta\\b[^>]*\\b${attr}="${escapeRegExp(key)}"[^>]*>`, 'gi');
  const tag = metaTag(attr, key, content);
  html = html.replace(re, '');
  return html.replace('</head>', () => `  ${tag}\n</head>`);
}

// Replace every matching link tag with exactly one.
function upsertLink(html, rel, href, extraAttrs = '') {
  const re  = new RegExp(`<link\\b[^>]*\\brel="${escapeRegExp(rel)}"[^>]*>`, 'gi');
  const tag = `<link rel="${rel}" href="${escHtml(href)}"${extraAttrs}>`;
  html = html.replace(re, '');
  return html.replace('</head>', () => `  ${tag}\n</head>`);
}

function upsertRssLink(html) {
  const re  = /<link\b[^>]*type="application\/rss\+xml"[^>]*>/gi;
  const tag = `<link rel="alternate" type="application/rss+xml" title="${escHtml(SITE_NAME)} — Blog RSS" href="/feed.xml">`;
  html = html.replace(re, '');
  return html.replace('</head>', () => `  ${tag}\n</head>`);
}

// Replace every JSON-LD block with exactly one.
function upsertJsonLd(html, data) {
  const re  = /<script\b[^>]*type="application\/ld\+json"[^>]*>[\s\S]*?<\/script>/gi;
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  html = html.replace(re, '');
  return html.replace('</head>', () => `  <script type="application/ld+json">${json}</script>\n</head>`);
}

// Bust browser caches for local CSS/JS using the package.json version.
function bustAssets(html) {
  return html
    .replace(/href="\/css\/([^"?]+)"/g, `href="/css/$1?v=${ASSET_VERSION}"`)
    .replace(/src="\/js\/([^"?]+)"/g, `src="/js/$1?v=${ASSET_VERSION}"`);
}

function applySharedHead(html, opts = {}) {
  const title = opts.title || SITE_NAME;
  const canonicalUrl = opts.canonicalUrl;
  const ogUrl = opts.ogUrl === undefined ? canonicalUrl : opts.ogUrl;

  // Obsolete meta keywords
  html = html.replace(/<meta\b[^>]*\bname="keywords"[^>]*>/gi, '');

  html = upsertMeta(html, 'name', 'author', opts.author || AUTHOR_NAME);
  html = upsertMeta(html, 'property', 'og:locale', OG_LOCALE);
  if (opts.ogSiteName !== false) {
    html = upsertMeta(html, 'property', 'og:site_name', SITE_NAME);
  }
  if (TWITTER_HANDLE) {
    html = upsertMeta(html, 'name', 'twitter:site', TWITTER_HANDLE);
  }
  if (opts.image) {
    html = upsertMeta(html, 'property', 'og:image', opts.image);
    html = upsertMeta(html, 'name', 'twitter:image', opts.image);
  }
  html = upsertMeta(html, 'property', 'og:image:width', '1200');
  html = upsertMeta(html, 'property', 'og:image:height', '630');
  html = upsertMeta(html, 'property', 'og:image:alt', opts.imageAlt || title);

  if (opts.article) {
    const a = opts.article;
    if (a.published) html = upsertMeta(html, 'property', 'article:published_time', a.published);
    if (a.modified)  html = upsertMeta(html, 'property', 'article:modified_time', a.modified);
    if (a.author)    html = upsertMeta(html, 'property', 'article:author', a.author);
    if (a.section)   html = upsertMeta(html, 'property', 'article:section', a.section);
  }

  if (canonicalUrl) html = upsertLink(html, 'canonical', canonicalUrl);
  if (ogUrl)        html = upsertMeta(html, 'property', 'og:url', ogUrl);
  html = upsertLink(html, 'manifest', '/manifest.webmanifest');
  html = upsertRssLink(html);
  html = bustAssets(html);
  return html;
}

function renderSharedPage(fileRelPath, req, opts = {}) {
  const siteUrl = getSiteUrl(req);
  const filePath = path.join(clientPages, fileRelPath);
  let html = fs.readFileSync(filePath, 'utf8');

  const canonicalUrl = opts.canonicalUrl ||
    (opts.canonicalPath ? `${siteUrl}${opts.canonicalPath}` : '');

  html = applySharedHead(html, {
    title: opts.title,
    image: opts.image || `${siteUrl}/Logo.png`,
    canonicalUrl,
    ogUrl: opts.ogUrl === false ? null : canonicalUrl,
    ogSiteName: opts.ogSiteName,
    imageAlt: opts.imageAlt,
  });

  if (opts.jsonLd) {
    const data = typeof opts.jsonLd === 'function' ? opts.jsonLd(siteUrl) : opts.jsonLd;
    html = upsertJsonLd(html, data);
  }

  return html;
}

function sendSharedPage(req, res, fileRelPath, opts = {}) {
  const status = opts.status || 200;
  try {
    const html = renderSharedPage(fileRelPath, req, opts);
    res.setHeader('Content-Type', 'text/html');
    res.status(status).send(html);
  } catch (err) {
    console.error('sendSharedPage error:', err);
    res.status(status).sendFile(path.join(clientPages, fileRelPath));
  }
}

function buildHomeGraph(siteUrl, settings) {
  const personId  = `${siteUrl}/#person`;
  const orgId     = `${siteUrl}/#organization`;
  const websiteId = `${siteUrl}/#website`;
  const logoUrl   = `${siteUrl}/Logo.png`;

  const sameAs = [settings.facebookUrl, settings.instagramUrl, settings.twitterUrl]
    .filter(u => u && u !== '#');

  const person = {
    "@type": "Person",
    "@id": personId,
    "name": AUTHOR_NAME,
    "alternateName": ["Hon Leke Abejide", "Rt. Hon. Leke Abejide", "Elder Leke Abejide", "Joseph Abejide", "Leke Abejide"],
    "url": siteUrl,
    "image": logoUrl,
    "jobTitle": "Member, House of Representatives",
    "worksFor": { "@id": orgId },
    "description": "Rt. Hon. Elder Leke Joseph Abejide, Member of the House of Representatives, Yagba Federal Constituency, Kogi State, Nigeria.",
  };
  if (sameAs.length) person.sameAs = sameAs;

  const org = {
    "@type": "Organization",
    "@id": orgId,
    "name": SITE_NAME,
    "alternateName": ["Leke Joseph Abejide", "Rt. Hon. Leke Abejide"],
    "url": siteUrl,
    "logo": { "@type": "ImageObject", "url": logoUrl },
  };
  if (sameAs.length) org.sameAs = sameAs;

  const website = {
    "@type": "WebSite",
    "@id": websiteId,
    "name": SITE_NAME,
    "url": siteUrl,
    "publisher": { "@id": orgId },
    "potentialAction": {
      "@type": "SearchAction",
      "target": {
        "@type": "EntryPoint",
        "urlTemplate": `${siteUrl}/?q={search_term_string}`,
      },
      "query-input": "required name=search_term_string",
    },
  };

  return { "@context": "https://schema.org", "@graph": [person, org, website] };
}

// ── Dynamic robots.txt ────────────────────────────────────────────────────────
app.get('/robots.txt', (req, res) => {
  const siteUrl = getSiteUrl(req);
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=3600');
  res.send(
`User-agent: *
Allow: /
Disallow: /admin/
Disallow: /api/admin/

Sitemap: ${siteUrl}/sitemap.xml`
  );
});

// ── Dynamic Sitemap (cached in memory for 10 minutes) ─────────────────────────
app.get('/sitemap.xml', async (req, res) => {
  const siteUrl = getSiteUrl(req);

  let xml = sitemapCache.get(siteUrl);

  if (!xml) {
    // noindex pages (privacy, terms, cookie-policy, disclaimer) are excluded.
    const staticPages = [
      { loc: '/',        file: 'home/index.html',    changefreq: 'daily',   priority: '1.0' },
      { loc: '/about',   file: 'about/index.html',   changefreq: 'monthly', priority: '0.8' },
      { loc: '/contact', file: 'contact/index.html', changefreq: 'monthly', priority: '0.7' },
    ];

    const staticUrls = staticPages.map(p => {
      const lastmod = fileLastmod(path.join(clientPages, p.file));
      return `  <url>\n    <loc>${xmlEscape(siteUrl + p.loc)}</loc>\n    <lastmod>${xmlEscape(lastmod)}</lastmod>\n    <changefreq>${p.changefreq}</changefreq>\n    <priority>${p.priority}</priority>\n  </url>`;
    }).join('\n');

    let postUrls = '';
    try {
      const posts = await store.getAllPosts();
      postUrls = posts.map(p => {
        const slug    = p.slug || p.id;
        const lastmod = toIsoDate(p.updatedAt || p.createdAt || p.date) || SERVER_START_ISO;
        const cover   = toAbsoluteUrl(siteUrl, cldUrl(postCoverImage(p), { w: 1200 }));
        const imageXml = cover
          ? `\n    <image:image>\n      <image:loc>${xmlEscape(cover)}</image:loc>\n    </image:image>`
          : '';
        return `  <url>\n    <loc>${xmlEscape(`${siteUrl}/post/${slug}`)}</loc>\n    <lastmod>${xmlEscape(lastmod)}</lastmod>\n    <changefreq>weekly</changefreq>\n    <priority>0.9</priority>${imageXml}\n  </url>`;
      }).join('\n');
    } catch (e) {
      console.error('Sitemap post fetch error:', e);
    }

    xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${staticUrls}\n${postUrls}\n</urlset>`;
    sitemapCache.set(siteUrl, xml);
  }

  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=600');
  res.send(xml);
});

// ── RSS 2.0 feed ──────────────────────────────────────────────────────────────
app.get('/feed.xml', async (req, res) => {
  const siteUrl = getSiteUrl(req);

  let posts = [];
  try {
    posts = await store.getLatestPostsForHome(30);
  } catch (err) {
    console.error('Feed post fetch error:', err);
  }

  const items = posts.map(p => {
    const url   = `${siteUrl}/post/${encodeURIComponent(p.slug || p.id)}`;
    const image = toAbsoluteUrl(siteUrl, cldUrl(p.image, { w: 800 }));
    const enclosure = image
      ? `\n      <enclosure url="${xmlEscape(image)}" type="${imageMime(image)}" length="0"/>`
      : '';
    const media = image
      ? `\n      <media:content url="${xmlEscape(image)}" medium="image"/>`
      : '';
    const category = p.category
      ? `\n      <category>${xmlEscape(p.category)}</category>`
      : '';

    return `    <item>
      <title>${xmlEscape(p.title)}</title>
      <link>${xmlEscape(url)}</link>
      <guid isPermaLink="true">${xmlEscape(url)}</guid>
      <pubDate>${toRfc822(p.createdAt || p.date)}</pubDate>
      <description>${xmlEscape(p.excerpt)}</description>${category}${enclosure}${media}
    </item>`;
  }).join('\n');

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:media="http://search.yahoo.com/mrss/">
  <channel>
    <title>${xmlEscape(SITE_NAME)} — Official Blog</title>
    <link>${xmlEscape(siteUrl + '/')}</link>
    <description>${xmlEscape('Official blog of Rt. Hon. Leke Abejide, Member House of Representatives, Yagba Federal Constituency, Kogi State, Nigeria.')}</description>
    <language>en</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
    <atom:link href="${xmlEscape(siteUrl + '/feed.xml')}" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>`;

  res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8');
  res.setHeader('Cache-Control', 'public, max-age=900');
  res.send(xml);
});

// ── Client Pages ───────────────────────────────────────────────────────────────
const clientPages = path.join(__dirname, '..', 'client', 'pages');

// ── Home page — server-rendered head + crawlable grid ────────────────────────
app.get('/', async (req, res) => {
  try {
    const htmlPath = path.join(clientPages, 'home', 'index.html');
    let html = fs.readFileSync(htmlPath, 'utf8');

    const [settings, latestPosts] = await Promise.all([
      store.getSettings(),
      store.getLatestPostsForHome(12),
    ]);

    const siteUrl = getSiteUrl(req);
    const logoUrl = `${siteUrl}/Logo.png`;
    const title   = settings.heroTitle || SITE_NAME;
    const desc    = settings.heroSubtitle || settings.footerAbout || 'Official blog of Rt. Hon. Leke Abejide, Member House of Representatives, Yagba Federal Constituency, Kogi State.';
    const tagline = settings.heroSubtitle || desc;
    const skeletonCard = '<div class="skeleton-card" aria-hidden="true"><div class="skeleton sk-media"></div><div class="sk-body"><div class="skeleton sk-line xs"></div><div class="skeleton sk-line lg"></div><div class="skeleton sk-line"></div><div class="skeleton sk-line sm"></div></div></div>';
    const ssrGrid = latestPosts.length
      ? renderServerPostCards(latestPosts)
      : skeletonCard.repeat(3);

    html = applySharedHead(html, {
      title,
      image: logoUrl,
      canonicalUrl: `${siteUrl}/`,
      ogUrl: `${siteUrl}/`,
      imageAlt: title,
    });

    html = html.replace(/<title[^>]*>.*?<\/title>/,
      () => `<title>${escHtml(title)} — Official Blog</title>`);
    html = upsertMeta(html, 'name', 'description', desc);
    html = upsertMeta(html, 'property', 'og:title', title);
    html = upsertMeta(html, 'property', 'og:description', desc);
    html = upsertMeta(html, 'property', 'og:type', 'website');
    html = upsertMeta(html, 'name', 'twitter:card', 'summary_large_image');
    html = upsertMeta(html, 'name', 'twitter:title', title);
    html = upsertMeta(html, 'name', 'twitter:description', desc);

    html = html
      .replace(/(<span[^>]*id="home-hero-name"[^>]*>)[^<]*(<\/span>)/,
        (match, open, close) => `${open}${escHtml(title)}${close}`)
      .replace(/(<span[^>]*id="home-hero-tagline"[^>]*>)[^<]*(<\/span>)/,
        (match, open, close) => `${open}${escHtml(tagline)}${close}`)
      .replace(/<!--SSR_POSTS_START-->[\s\S]*?<!--SSR_POSTS_END-->/, () => ssrGrid);

    html = upsertJsonLd(html, buildHomeGraph(siteUrl, settings));

    res.setHeader('Content-Type', 'text/html');
    res.send(html);
  } catch (err) {
    console.error('Home render error:', err);
    res.sendFile(path.join(clientPages, 'home', 'index.html'));
  }
});

// ── About page — one ProfilePage, shared head ─────────────────────────────────
app.get('/about', async (req, res) => {
  try {
    const htmlPath = path.join(clientPages, 'about', 'index.html');
    let html = fs.readFileSync(htmlPath, 'utf8');

    const settings = await store.getSettings();
    const siteUrl  = getSiteUrl(req);
    const logoUrl  = `${siteUrl}/Logo.png`;
    const title    = settings.heroTitle || SITE_NAME;
    const about    = settings.about || {};
    const desc     = about.heroSubtitle || about.heroTitle || settings.heroSubtitle || 'Official blog of Rt. Hon. Leke Abejide, Member House of Representatives, Yagba Federal Constituency, Kogi State.';
    const aboutUrl = `${siteUrl}/about`;
    const ogTitle  = `About — ${title}`;

    html = applySharedHead(html, {
      title: ogTitle,
      image: logoUrl,
      canonicalUrl: aboutUrl,
      ogUrl: aboutUrl,
      imageAlt: ogTitle,
    });

    html = html.replace(/<title[^>]*>.*?<\/title>/, () => `<title>${escHtml(ogTitle)}</title>`);
    html = upsertMeta(html, 'name', 'description', desc);
    html = upsertMeta(html, 'property', 'og:title', ogTitle);
    html = upsertMeta(html, 'property', 'og:description', desc);
    html = upsertMeta(html, 'property', 'og:type', 'profile');
    html = upsertMeta(html, 'name', 'twitter:card', 'summary_large_image');
    html = upsertMeta(html, 'name', 'twitter:title', ogTitle);
    html = upsertMeta(html, 'name', 'twitter:description', desc);

    html = upsertJsonLd(html, {
      "@context": "https://schema.org",
      "@type": "ProfilePage",
      "mainEntity": {
        "@type": "Person",
        "name": about.lekeName || AUTHOR_NAME,
        "jobTitle": about.lekeTitle || 'Member, House of Representatives',
        "description": desc,
        "url": aboutUrl,
        "image": about.lekeImage ? toAbsoluteUrl(siteUrl, about.lekeImage) : logoUrl,
      },
    });

    res.setHeader('Content-Type', 'text/html');
    res.send(html);
  } catch (err) {
    console.error('About render error:', err);
    res.sendFile(path.join(clientPages, 'about', 'index.html'));
  }
});

// ── Contact page ──────────────────────────────────────────────────────────────
app.get('/contact', (req, res) => sendSharedPage(req, res, 'contact/index.html', {
  canonicalPath: '/contact',
  imageAlt: 'Contact — Hon. Leke Abejide',
  jsonLd: (siteUrl) => ({
    "@context": "https://schema.org",
    "@type": "ContactPage",
    "name": "Contact Hon. Leke Abejide",
    "url": `${siteUrl}/contact`,
    "description": "Contact page for Rt. Hon. Leke Abejide, Member House of Representatives, Yagba Federal Constituency, Kogi State, Nigeria.",
  }),
}));

// ── Legal Pages ────────────────────────────────────────────────────────────────
app.get('/privacy', (req, res) => sendSharedPage(req, res, 'privacy/index.html', {
  canonicalPath: '/privacy',
  imageAlt: 'Privacy Policy — Hon. Leke Abejide',
}));
app.get('/terms', (req, res) => sendSharedPage(req, res, 'terms/index.html', {
  canonicalPath: '/terms',
  imageAlt: 'Terms of Service — Hon. Leke Abejide',
}));
app.get('/cookie-policy', (req, res) => sendSharedPage(req, res, 'cookie-policy/index.html', {
  canonicalPath: '/cookie-policy',
  imageAlt: 'Cookie Policy — Hon. Leke Abejide',
}));
app.get('/disclaimer', (req, res) => sendSharedPage(req, res, 'disclaimer/index.html', {
  canonicalPath: '/disclaimer',
  imageAlt: 'Disclaimer — Hon. Leke Abejide',
}));

// ── /post/:slugOrId — inject OG tags + support slug-based URLs ────────────────
// Accepts BOTH /post/my-post-title-slug AND /post/64abc123objectid
// WhatsApp, Facebook, Twitter bots get server-injected OG tags.
// Regular browsers also benefit from instant title updates.
app.get('/post/:slugOrId', async (req, res) => {
  const htmlPath = path.join(clientPages, 'post', 'index.html');

  try {
    // Lookup order: current slug → slugHistory → ObjectId
    const resolved = await store.resolvePostReference(req.params.slugOrId);

    // Unknown post — real HTTP 404
    if (!resolved) {
      return sendSharedPage(req, res, '404/index.html', {
        status: 404,
        canonicalPath: '/404',
        imageAlt: 'Page Not Found — Hon. Leke Abejide',
      });
    }

    const { post, matchedBy } = resolved;

    // Old slug, historical slug or raw ObjectId → permanent redirect to canonical slug
    if (matchedBy !== 'slug' && post.slug) {
      return res.redirect(301, '/post/' + encodeURIComponent(post.slug));
    }

    const siteUrl  = getSiteUrl(req);
    const logoUrl  = `${siteUrl}/Logo.png`;
    const postSlug = post.slug || post.id;
    const postUrl  = `${siteUrl}/post/${postSlug}`;
    const title    = post.title   || SITE_NAME;
    const desc     = post.excerpt || `Read the latest from ${SITE_NAME}`;

    // Build OG image — try cover image, then first image block, then Logo fallback
    const firstBlockImage = (post.blocks || []).find(b => b.type === 'image' && b.image)?.image;
    const rawImage = post.image || firstBlockImage || logoUrl;
    let ogImage = rawImage;
    if ((post.image || firstBlockImage) && process.env.CLOUDINARY_CLOUD_NAME) {
      const publicId = extractPublicId(post.image || firstBlockImage);
      if (publicId) {
        const signed = signedCloudinaryUrl(publicId, 'image', 'c_fill,g_auto,w_1200,h_630,q_auto,f_jpg');
        if (signed) ogImage = signed;
      }
    }

    const publishedIso = toIsoDate(post.createdAt || post.date) || SERVER_START_ISO;
    const modifiedIso  = toIsoDate(post.updatedAt || post.createdAt || post.date) || publishedIso;

    const imageUrls = [];
    const addImage = (value) => {
      const abs = toAbsoluteUrl(siteUrl, value);
      if (abs && !imageUrls.includes(abs)) imageUrls.push(abs);
    };
    addImage(ogImage);
    addImage(post.image);
    addImage(firstBlockImage);
    (post.images || []).forEach(addImage);
    if (!imageUrls.length) imageUrls.push(logoUrl);

    // Read the static HTML and inject meta values
    let html = fs.readFileSync(htmlPath, 'utf8');

    html = applySharedHead(html, {
      title,
      canonicalUrl: postUrl,
      ogUrl: null,
      ogSiteName: false,
      imageAlt: title,
      article: {
        published: publishedIso,
        modified: modifiedIso,
        author: `${siteUrl}/about`,
        section: post.category || '',
      },
    });

    html = html
      .replace(/<title[^>]*>.*?<\/title>/,
        () => `<title>${escHtml(title)} — ${escHtml(SITE_NAME)}</title>`)
      .replace(/(<meta[^>]*id="og-title"[^>]*content=")[^"]*"/,
        (m, open) => `${open}${escHtml(title)}"`)
      .replace(/(<meta[^>]*id="og-description"[^>]*content=")[^"]*"/,
        (m, open) => `${open}${escHtml(desc)}"`)
      .replace(/(<meta[^>]*id="og-image"[^>]*content=")[^"]*"/,
        (m, open) => `${open}${escHtml(ogImage)}"`)
      .replace(/(<meta[^>]*id="og-url"[^>]*content=")[^"]*"/,
        (m, open) => `${open}${escHtml(postUrl)}"`)
      .replace(/(<meta[^>]*id="og-site"[^>]*content=")[^"]*"/,
        (m, open) => `${open}${escHtml(SITE_NAME)}"`)
      .replace(/(<meta[^>]*id="tw-title"[^>]*content=")[^"]*"/,
        (m, open) => `${open}${escHtml(title)}"`)
      .replace(/(<meta[^>]*id="tw-description"[^>]*content=")[^"]*"/,
        (m, open) => `${open}${escHtml(desc)}"`)
      .replace(/(<meta[^>]*id="tw-image"[^>]*content=")[^"]*"/,
        (m, open) => `${open}${escHtml(ogImage)}"`)
      .replace(/(<meta[^>]*id="meta-description"[^>]*content=")[^"]*"/,
        (m, open) => `${open}${escHtml(desc)}"`);

    const blogPosting = {
      "@type": "BlogPosting",
      "@id": `${postUrl}#article`,
      "headline": title,
      "description": desc,
      "image": imageUrls,
      "datePublished": publishedIso,
      "dateModified": modifiedIso,
      "author": { "@type": "Person", "name": AUTHOR_NAME, "url": `${siteUrl}/about` },
      "publisher": {
        "@type": "Organization",
        "name": SITE_NAME,
        "logo": { "@type": "ImageObject", "url": logoUrl },
      },
      "mainEntityOfPage": { "@type": "WebPage", "@id": postUrl },
      "url": postUrl,
    };
    if (post.category) blogPosting.articleSection = post.category;

    const breadcrumb = {
      "@type": "BreadcrumbList",
      "@id": `${postUrl}#breadcrumb`,
      "itemListElement": [
        { "@type": "ListItem", "position": 1, "name": "Home", "item": `${siteUrl}/` },
        { "@type": "ListItem", "position": 2, "name": title, "item": postUrl },
      ],
    };

    html = upsertJsonLd(html, {
      "@context": "https://schema.org",
      "@graph": [blogPosting, breadcrumb],
    });

    res.setHeader('Content-Type', 'text/html');
    res.send(html);

  } catch (err) {
    console.error('Post render error:', err);
    res.sendFile(htmlPath);
  }
});

// ── Admin Pages ────────────────────────────────────────────────────────────────
const adminPages = path.join(__dirname, '..', 'admin', 'pages');

app.get('/admin',                       (req, res) => res.redirect('/admin/login'));
app.get('/admin/login',                 (req, res) => res.sendFile(path.join(adminPages, 'login.html')));
app.get('/admin/audit-log',     requireAdmin, (req, res) => res.sendFile(path.join(adminPages, 'audit-log.html')));
app.get('/admin/about',       requireAdmin, (req, res) => res.sendFile(path.join(adminPages, 'about.html')));
app.get('/admin/dashboard',   requireAdmin, (req, res) => res.sendFile(path.join(adminPages, 'dashboard.html')));
app.get('/admin/posts',       requireAdmin, (req, res) => res.sendFile(path.join(adminPages, 'posts.html')));
app.get('/admin/posts/new',   requireAdmin, (req, res) => res.sendFile(path.join(adminPages, 'post-form.html')));
app.get('/admin/posts/edit/:id', requireAdmin, (req, res) => res.sendFile(path.join(adminPages, 'post-form.html')));
app.get('/admin/comments',    requireAdmin, (req, res) => res.sendFile(path.join(adminPages, 'comments.html')));
app.get('/admin/messages',    requireAdmin, (req, res) => res.sendFile(path.join(adminPages, 'messages.html')));
app.get('/admin/subscribers', requireAdmin, (req, res) => res.sendFile(path.join(adminPages, 'subscribers.html')));
app.get('/admin/settings',    requireAdmin, (req, res) => res.sendFile(path.join(adminPages, 'settings.html')));
// ── NEW: Tags management page ──────────────────────────────────────────────────
app.get('/admin/tags',        requireAdmin, (req, res) => res.sendFile(path.join(adminPages, 'tags.html')));

// ── 404 ────────────────────────────────────────────────────────────────────────
app.use((req, res) => {
  sendSharedPage(req, res, '404/index.html', {
    status: 404,
    canonicalPath: '/404',
    imageAlt: 'Page Not Found — Hon. Leke Abejide',
  });
});

// ── Error Handler ───────────────────────────────────────────────────────────────
app.use((err, req, res, next) => {
  if (err instanceof multer.MulterError) {
    console.error('MULTER ERROR:', err.code, err.field);
    return res.status(413).json({ error: 'Upload rejected (' + err.code + (err.field ? ' on ' + err.field : '') + ').' });
  }
  if (err.type === 'entity.too.large') {
    console.error('413 source: entity.too.large', req.originalUrl);
    return res.status(413).json({ error: 'Post is too large. Please use smaller images and try again.' });
  }
  console.error(err);
  res.status(err.status || 500).json({ error: err.message || 'Server error' });
});

// ── Start ──────────────────────────────────────────────────────────────────────
async function start() {
  await connectDB();
  await seedIfEmpty();

  app.listen(PORT, () => {
    console.log(`\n✅  Hon. Leke Abejide Blog`);
    console.log(`🌐  Site:  http://localhost:${PORT}`);
    console.log(`🔐  Admin: http://localhost:${PORT}/admin`);
  });
}

start();