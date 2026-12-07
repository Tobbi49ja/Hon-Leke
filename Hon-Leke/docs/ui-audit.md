# UI Audit — Hon-Leke Blog (read-only)

## 1. REPO STATE
- package.json version 1.0.1.
- Last 5 commits: c34f800 Cookie policy/footer year/word-boundary slugs; ad5919a Ignore env+node_modules; f402b18 static cache headers; 7fe3a1d SEO/perf/UI; 9315b9b SEO/perf/UI.
- Pending task applied: yes. cookie-policy no longer Terms text (GA4/analytics copy, /contact link, Last updated Dec 2026). `.js-year` in 8 public footers + app.js sets year. slug.js caps new slugs at 100 with hyphen cut.

## 2. INVENTORY
Public (client/pages): home 561, post 829, about 346, contact 320, privacy 282, terms 264, disclaimer 256, cookie-policy 220, 404 140. Admin (admin/pages): post-form 911, about 447, settings 455, audit-log 424, comments 410, posts 344, tags 277, dashboard 147, subscribers 129, messages 121, login 80. Shared markup duplicated per page (header/nav/footer repeated); no templating; admin has shared layout.js. Shared CSS: client/public/css/style.css (1345), admin/public/css/admin.css (233).

## 3. DESIGN TOKENS
- Public: CSS variables in style.css root? mixed; many hardcoded hex. Need count distinct hex (manual: ~30+). Fonts: system/serif mix; sizes px/rem inconsistent. Spacing: px/rem mix; radius/shadows scattered. Breakpoints max-width (desktop-first). Admin own stylesheet admin.css; inline <style> blocks in pages.

## 4. ACCESSIBILITY
- Low contrast pairs likely: muted gray on white; gold on white. Need hex check.
- Small targets: nav links/pagination/table actions likely <44px.
- focus-visible: check style.css; likely outline:none in places.
- Missing alt/labels/aria on toggles; heading order issues; lang attr present? check html lang.

## 5. PUBLIC SITE
- Mobile nav toggle behavior in app.js. Hero image handling. Post cards. Post reading: line length, font size, line-height, images. Footer. Pagination/load-more. Animations (GSAP?).

## 6. ADMIN PANEL
- Per page layout, sidebar overflow, forms, upload flow. Posts list search/filter/status/thumbnails. Editor: textarea/contenteditable? preview? autosave? upload progress? Uploads via blob:/FileReader? CSP img-src lacks blob: (only data:, cloudinary). Cloudinary thumbnail helper? check admin.js.

## 7. SEO DO-NOT-TOUCH
- H1, canonical, JSON-LD blocks, slug links, SSR homepage post links. Preserve.

## 8. TOP 15 ISSUES
1. Admin uploads preview via blob: blocked by CSP img-src (no blob:) — admin/public/js? fix add blob: to img-src — S
2. Desktop-first CSS (max-width) — refactor min-width — L
3. Duplicated header/footer markup across 9 pages — extract partials — L
4. Inline styles/handlers requiring unsafe-inline CSP — M
5. Small touch targets <44px — M
6. Low contrast muted text — M
7. Missing focus-visible replacements — S
8. Admin sidebar/table overflow on mobile — M
9. Post reading line length too wide (no max-width) — S
10. Slug cap word boundary only on new slugs; backfill unchanged — S
11. No alt text on some images — S
12. Missing form labels/aria on toggles — M
13. Cookie banner/localStorage theme — S
14. Footer year JS dependency (no-JS shows 2025) — S
15. Cloudinary thumbnail helper unused? — S

## 9. PROPOSED PHASES
- Phase 1: CSP + accessibility quick wins (S)
- Phase 2: responsive mobile-first refactor (L)
- Phase 3: shared partials/templates (L)
- Phase 4: admin UX (M)
- Phase 5: SEO hardening (S)
- Phase 6: polish (S)
