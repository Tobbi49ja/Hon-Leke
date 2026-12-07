# UI Audit Addendum — Hon-Leke Blog (Phase 1 measurements)

Sources: client/public/css/style.css, admin/public/css/admin.css,
server/server.js, admin/pages/*.html, client/pages/*/index.html,
client/public/js/app.js, admin/public/js/layout.js. Contrast = WCAG
sRGB relative luminance, ratio (L1+0.05)/(L2+0.05).

## 1. Distinct hex colors
- style.css: 123 matches, 55 distinct. Top 10: #13171f ×15, #1a1f2e ×14,
  #0f1219 ×8, #1e2535 ×7, #fff ×7, #e8e6e1 ×5, #ffffff ×4, #1a3c5e ×2,
  #141414 ×2, #f9f5ef ×2
- admin.css: 33 matches, 27 distinct. Top 10: #2d5f8a ×2, #f8fafc ×2,
  #d4edda ×2, #155724 ×2, #f8d7da ×2, #721c24 ×2, #1a3c5e ×1, #c8971f ×1,
  #f4f6f9 ×1, #ffffff ×1

## 2. :root CSS variables
style.css light (lines 9-31): --primary #1a3c5e, --primary-strong #122c46,
--primary-soft #deeaf7, --on-primary #ffffff, --hero-start #1a3c5e,
--hero-end #2d5f8a, --accent #c8971f, --accent-strong #946a10,
--accent-text #8a6510, --accent-contrast #141414, --light-bg #f9f5ef,
--dark-text #1a1a1a, --muted #5b636b, --border #e5ddd0, --white #ffffff,
--green #2a7a4b, --red #b42318, --bg #ffffff, --surface #ffffff,
--surface-2 #f9f5ef, --text #1a1a1a, --text-muted #5b636b,
--focus-ring #1a5fb4 (plus spacing/type/layout tokens).
style.css [data-theme="dark"] (lines 94-116): same color names redefined
(e.g. --accent #e0aa3e, --muted #9aa3b0, --bg #0f1219).
admin.css (lines 3-13): --sidebar #1a3c5e, --sidebar-hover #2d5f8a,
--accent #c8971f, --admin-bg #f4f6f9, --white #ffffff, --border #e0e6ef,
--text #2d3748, --muted #718096, --success #28a745, --danger #dc3545,
--warning #f0a500.

## 3. outline:none / outline:0
- client/public/css/style.css:298 (.search-overlay input), :561
  (.newsletter-form input), :827 (.form-group controls), :944
  (.newsletter-footer-form input), :1149 (button:focus:not(:focus-visible),
  intentional — kept)
- admin/public/css/admin.css:88 (.form-control)

## 4. Contrast pairs below 4.5:1
- admin --muted #718096 on --admin-bg #f4f6f9: 3.71:1 FAIL
- white text on gold #c8971f (slider-badge, featured-badge, title-badge,
  newsletter-footer-form button, tag-cloud-item:hover, like-btn.liked):
  2.66:1 FAIL
- #c8971f text on white (related-cat, block-type-label, tag icon): 2.66:1 FAIL
- white text on btn-success #28a745: 3.13:1 FAIL (declared, unused)
- white text on btn-warning #f0a500: 2.08:1 FAIL (declared, unused)
Passing: muted #5b636b on white 6.10:1 / on #f9f5ef 5.62:1; admin
--text #2d3748 on #f4f6f9 11.07:1; --accent-text #8a6510 on white 5.32:1;
#141414 on gold 6.93:1; btn-danger white on #dc3545 4.53:1; btn-primary
#1a3c5e white 11.34:1; dark muted #9aa3b0 on #0f1219 7.35:1.

## 5. Blob / FileReader / blob: usage (admin)
- admin/pages/subscribers.html:117 — URL.createObjectURL(blob)
- admin/pages/post-form.html:711,752 — new FileReader() (image/video preview)
- admin/pages/about.html:286,356 — new FileReader() (profile photo preview)
- No `blob:` literals found. CSP img-src/media-src currently lack `blob:`.

## 6. Missing alt / labels / toggles
-  without alt: admin/pages/dashboard.html:110, admin/pages/posts.html:207
  (post-thumb imgs via ${mediaUrl(p.image)}). Client public page imgs all
  have alt; app.js lightbox-img gets alt from img.alt at render time.
- Admin controls lacking an associated label or aria-label (labels often
  exist visually but lack for=): about.html (hero-title, hero-subtitle,
  leke-name, leke-title, leke-bio1-5, spouse-name, spouse-title,
  spouse-bio1-3, achievement icon/title/desc inputs in JS templates);
  comments.html (reply-text-*); login.html (username, password);
  post-form.html (post-excerpt, post-category, text-*, new-cat-input,
  tag-input-field, imgfile-*, caption-*, yturl-*); posts.html
  (search-posts, filter-category); settings.html (site-title,
  site-tagline, contact-email, social-*, new-cat-input, cat-input-*);
  tags.html (tag-search).
- Menu/toggle buttons missing aria-expanded/aria-label:
  admin/public/js/layout.js injected #drawer-toggle (aria-label present,
  no aria-expanded, not toggled in openDrawer/closeDrawer);
  admin/pages/post-form.html #featured-btn (no aria-label).
  Client mobile-nav-toggle already has aria-expanded + JS toggle.

## 7. Touch targets below 44px
- Selectors: .form-control (admin.css:88, ~32px), .btn (admin.css:72,
  ~32px), .btn-sm (admin.css:82, ~24px), .btn-icon (admin.css:83, ~32px),
  .copy-code-btn (style.css:649, ~26px), .like-btn (style.css:694, ~39px).
- Already at 44px: .navbar a (min-height), .btn/.btn-load-more
  (min-height), .social-link (44×44), .cat-btn (min-height), toggles
  (min-width/min-height). Pagination: .btn-load-more (style.css:492).
