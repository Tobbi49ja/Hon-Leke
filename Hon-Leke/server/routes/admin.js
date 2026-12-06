// server/routes/admin.js
const express = require("express");
const router = express.Router();
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const os = require("os");
const store = require("../data/store");
const sitemapCache = require("../sitemap-cache");
const { requireAdmin } = require("../middleware/auth");
const { auditMutations, recordAudit } = require("../middleware/audit");

const uploadCache = new Map();

function extractPublicId(url) {
  if (!url) return "";
  const match = String(url).match(/\/upload\/(?:v\d+\/)?(.+)$/);
  if (!match) return "";
  return match[1].replace(/\.[^.]+$/, "");
}

// ── Cloudinary setup ───────────────────────────────────────────────────────────
let uploadToCloud = null;

if (process.env.CLOUDINARY_CLOUD_NAME) {
  try {
    const cloudinary = require("cloudinary").v2;
    cloudinary.config({
      cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
      api_key: process.env.CLOUDINARY_API_KEY,
      api_secret: process.env.CLOUDINARY_API_SECRET,
    });

uploadToCloud = async (filePath, resourceType = "image") => {
      if (uploadCache.has(filePath)) {
        return uploadCache.get(filePath);
      }

      const p = (async () => {
        let result;
        try {
          if (resourceType === "video") {
            result = await new Promise((resolve, reject) => {
              const timer = setTimeout(() => {
                reject(
                  Object.assign(new Error("Media upload failed"), {
                    code: "MEDIA_UPLOAD_FAILED",
                  }),
                );
              }, 15 * 60 * 1000);
              cloudinary.uploader.upload_large(
                filePath,
                {
                  folder: "hon-leke-blog",
                  resource_type: "video",
                  chunk_size: 20000000,
                  quality: "auto",
                },
                (err, res) => {
                  if (err || (res && res.error)) {
                    clearTimeout(timer);
                    return reject(
                      Object.assign(new Error("Media upload failed"), {
                        code: "MEDIA_UPLOAD_FAILED",
                      }),
                    );
                  }
                  if (res && res.secure_url) {
                    clearTimeout(timer);
                    return resolve(res);
                  }
                  // partial chunk result — keep waiting for the final callback
                },
              );
            });
          } else {
            result = await cloudinary.uploader.upload(filePath, {
              folder: "hon-leke-blog",
              resource_type: "image",
              quality: "auto",
              fetch_format: "auto",
              eager: [{ quality: "auto", fetch_format: "auto" }],
            });
          }
        } catch (e) {
          console.error(
            "CLOUDINARY UPLOAD ERROR:",
            filePath,
            resourceType,
            e && (e.message || e),
          );
          uploadCache.delete(filePath);
          throw Object.assign(new Error("Media upload failed"), {
            code: "MEDIA_UPLOAD_FAILED",
          });
        }
        return {
          url: result.secure_url,
          publicId: result.public_id || extractPublicId(result.secure_url),
        };
      })();

      uploadCache.set(filePath, p);
      return p;
    };
    console.log("✅ Cloudinary configured — media stored in the cloud.");
  } catch (e) {
    console.warn(
      "⚠️  Cloudinary package not found. Run: npm install cloudinary",
    );
  }
} else {
  console.log("ℹ️  No Cloudinary config — media saved to local disk.");
}

// ── Multer ─────────────────────────────────────────────────────────────────────
// Stage all uploads in the system temp dir — never inside client/public.
const tmpDir = path.join(os.tmpdir(), "hon-leke-uploads");
if (!fs.existsSync(tmpDir)) fs.mkdirSync(tmpDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, tmpDir);
  },
  filename: (req, file, cb) => {
    const unique = Date.now() + "-" + Math.round(Math.random() * 1e6);
    cb(null, unique + path.extname(file.originalname).toLowerCase());
  },
});

const fileFilter = (req, file, cb) => {
  if (file.fieldname === "video" || file.fieldname.startsWith("block_video_")) {
    cb(
      null,
      /mp4|webm|mov|avi|mkv/.test(
        path.extname(file.originalname).toLowerCase(),
      ),
    );
  } else {
    cb(
      null,
      /jpeg|jpg|png|gif|webp/.test(
        path.extname(file.originalname).toLowerCase(),
      ),
    );
  }
};

const upload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 200 * 1024 * 1024, fieldSize: 25 * 1024 * 1024 },
}).fields([
  { name: "images", maxCount: 10 },
  { name: "image", maxCount: 1 },
  { name: "video", maxCount: 1 },
  ...Array.from({ length: 20 }, (_, i) => ({
    name: "block_image_" + i,
    maxCount: 1,
  })),
  ...Array.from({ length: 10 }, (_, i) => ({
    name: "block_video_" + i,
    maxCount: 1,
  })),
]);

function runUpload(req, res) {
  return new Promise((resolve, reject) => {
    upload(req, res, (err) => {
      if (err) reject(err);
      else resolve();
    });
  });
}

// ── Helper Functions ───────────────────────────────────────────────────────────
async function resolveImages(req, existingImage, existingImages, existingCoverPublicId, existingPublicIds) {
  const files = req.files || {};
  const imageFiles = files["images"] || files["image"] || [];
  const coverIdx = parseInt(req.body.coverIndex) || 0;

  if (!imageFiles.length) {
    const imagePath = req.body.imagePath;
    if (imagePath !== undefined && imagePath !== "") {
      const pid = extractPublicId(imagePath);
      return {
        coverImage: imagePath,
        allImages: [imagePath],
        coverPublicId: pid,
        allPublicIds: pid ? [pid] : [],
      };
    }
    const images = existingImages || (existingImage ? [existingImage] : []);
    return {
      coverImage: existingImage || "",
      allImages: images,
      coverPublicId: existingCoverPublicId || extractPublicId(existingImage),
      allPublicIds: (existingPublicIds && existingPublicIds.length)
        ? existingPublicIds
        : images.map((img) => extractPublicId(img)).filter(Boolean),
    };
  }

  const resolved = await Promise.all(
    imageFiles.map(async (file) => {
      if (uploadToCloud) {
        try {
          return await uploadToCloud(file.path, "image");
        } catch (e) {
          console.error("Cloudinary image upload failed:", e.message);
        }
      }
      return { url: "image/" + file.filename, publicId: "" };
    }),
  );

  const safeIdx = Math.min(coverIdx, resolved.length - 1);
  const cover = resolved[safeIdx];
  return {
    coverImage: cover.url,
    allImages: resolved.map((r) => r.url),
    coverPublicId: cover.publicId || extractPublicId(cover.url),
    allPublicIds: resolved.map((r) => r.publicId || extractPublicId(r.url)),
  };
}

async function resolveVideo(req, existingVideoSrc) {
  const files = req.files || {};
  const videoFile = (files["video"] || [])[0];
  const videoType = req.body.videoType || "none";
  const videoUrl = req.body.videoUrl || "";
  const hasVideo = req.body.hasVideo === "true" || req.body.hasVideo === true;

  if (!hasVideo)
    return { hasVideo: false, videoType: "none", videoSrc: "", videoUrl: "", videoPublicId: "" };

  if (videoType === "youtube" && videoUrl) {
    return { hasVideo: true, videoType: "youtube", videoSrc: "", videoUrl, videoPublicId: "" };
  }

  if (videoFile) {
    let src = "video/" + videoFile.filename;
    let publicId = "";
    if (uploadToCloud) {
      try {
        const uploaded = await uploadToCloud(videoFile.path, "video");
        src = uploaded.url;
        publicId = uploaded.publicId || extractPublicId(uploaded.url);
      } catch (e) {
        console.error("Cloudinary video upload failed:", e.message);
      }
    }
    return { hasVideo: true, videoType: "upload", videoSrc: src, videoUrl: "", videoPublicId: publicId };
  }

  if (existingVideoSrc) {
    return {
      hasVideo: true,
      videoType: req.body.videoType || "upload",
      videoSrc: existingVideoSrc,
      videoUrl,
      videoPublicId: extractPublicId(existingVideoSrc),
    };
  }

  return { hasVideo: false, videoType: "none", videoSrc: "", videoUrl: "", videoPublicId: "" };
}

async function resolveBlocks(req, rawBlocks) {
  if (!rawBlocks || !rawBlocks.length) return [];
  const files = req.files || {};

  let imgIdx = 0;
  let vidIdx = 0;

  return Promise.all(
    rawBlocks.map(async (b) => {
      const block = Object.assign({}, b);
      delete block._fileKey;

      if (block.type === "image") {
        const key = "block_image_" + imgIdx++;
        const file = (files[key] || [])[0];
        if (file) {
          if (uploadToCloud) {
            try {
              const uploaded = await uploadToCloud(file.path, "image");
              block.image = uploaded.url;
              block.publicId = uploaded.publicId || extractPublicId(uploaded.url);
            } catch (e) {
              block.image = "image/" + file.filename;
              block.publicId = "";
            }
          } else {
            block.image = "image/" + file.filename;
            block.publicId = "";
          }
        } else if (block.image) {
          block.publicId = block.publicId || extractPublicId(block.image);
        }
        return block;
      }

      if (block.type === "video" && block.videoType === "upload") {
        const key = "block_video_" + vidIdx++;
        const file = (files[key] || [])[0];
        if (file) {
          if (uploadToCloud) {
            try {
              const uploaded = await uploadToCloud(file.path, "video");
              block.videoSrc = uploaded.url;
              block.publicId = uploaded.publicId || extractPublicId(uploaded.url);
            } catch (e) {
              block.videoSrc = "video/" + file.filename;
              block.publicId = "";
            }
          } else {
            block.videoSrc = "video/" + file.filename;
            block.publicId = "";
          }
        } else if (block.videoSrc) {
          block.publicId = block.publicId || extractPublicId(block.videoSrc);
        }
        return block;
      }

      if (block.type === "video" && block.videoType === "youtube") {
        block.publicId = "";
        return block;
      }

      return block;
    }),
  );
}

// ── Auth ───────────────────────────────────────────────────────────────────────
router.use((req, res, next) => {
  res.on('close', () => {
    const groups = req.files ? (Array.isArray(req.files) ? [req.files] : Object.values(req.files)) : [];
    for (const g of groups) for (const f of g) {
      if (f && f.path) { uploadCache.delete(f.path); fs.promises.unlink(f.path).catch(() => {}); }
    }
    if (req.file && req.file.path) { uploadCache.delete(req.file.path); fs.promises.unlink(req.file.path).catch(() => {}); }
  });
  next();
});

router.use(auditMutations);

router.post("/login", async (req, res) => {
  const { username, password } = req.body;
  const admin = store.adminUser;
  const success = username === admin.username && password === admin.password;

  if (success) {
    req.session.admin = true;
    req.session.adminName = admin.name;
    req.session.adminUsername = admin.username;
  }

  await recordAudit(
    req,
    "login",
    "admin_session",
    null,
    { username },
    success,
    success ? 200 : 401,
  );

  if (success) {
    return res.json({
      success: true,
      message: "Login successful",
      name: admin.name,
    });
  }

  return res.status(401).json({ success: false, message: "Wrong username or password. Please try again." });
});

router.post("/logout", async (req, res) => {
  const actor = req.session?.adminName || req.session?.adminUsername || "Admin";
  await recordAudit(req, "logout", "admin_session", null, {}, true, 200);
  req.session.destroy();
  res.json({ success: true, message: "Logged out." });
});

router.get("/me", requireAdmin, (req, res) => {
  res.json({ success: true, name: req.session.adminName || "Admin" });
});

router.get("/audit-logs", requireAdmin, async (req, res) => {
  try {
    const result = await store.getAuditLogs(req.query);
    res.json({ success: true, ...result });
  } catch (err) {
    console.error("GET /admin/audit-logs error:", err);
    res.status(500).json({ success: false, message: "Failed to load audit logs." });
  }
});

// ─────────────────────────────────────────────────────────────────────────────
// ── Categories ───────────────────────────────────────────────────────────────
// ─────────────────────────────────────────────────────────────────────────────

router.get('/categories', requireAdmin, async (req, res) => {
  try {
    const categories = await store.getCategories();
    res.json({ success: true, categories });
  } catch (err) {
    console.error('GET /admin/categories error:', err);
    res.status(500).json({ success: false, message: 'Failed to load categories.' });
  }
});

router.post('/categories', requireAdmin, async (req, res) => {
  try {
    const { name } = req.body;
    if (!name || !name.trim())
      return res.status(400).json({ success: false, message: 'Category name is required.' });

    const categories = await store.addCategory(name);
    res.json({ success: true, message: `Category "${name.trim()}" added.`, categories });
  } catch (err) {
    console.error('POST /admin/categories error:', err);
    const status = err.message.includes('already exists') ? 409 : 500;
    res.status(status).json({ success: false, message: err.message });
  }
});

router.put('/categories/:name', requireAdmin, async (req, res) => {
  try {
    const oldName = decodeURIComponent(req.params.name).trim();
    const { newName } = req.body;

    if (!newName || !newName.trim())
      return res.status(400).json({ success: false, message: 'New category name is required.' });

    const categories = await store.renameCategory(oldName, newName);
    res.json({
      success: true,
      message: `Category renamed from "${oldName}" to "${newName.trim()}". All posts updated.`,
      categories
    });
  } catch (err) {
    console.error('PUT /admin/categories/:name error:', err);
    const status = err.message.includes('not found') ? 404
                 : err.message.includes('already exists') ? 409 : 500;
    res.status(status).json({ success: false, message: err.message });
  }
});

router.delete('/categories/:name', requireAdmin, async (req, res) => {
  try {
    const name  = decodeURIComponent(req.params.name).trim();
    const force = req.query.force === 'true';

    const categories = await store.deleteCategory(name, { force });
    const note = force
      ? ' Affected posts have had their category cleared.'
      : ' Existing posts keep their category value.';

    res.json({
      success: true,
      message: `Category "${name}" deleted.${note}`,
      categories
    });
  } catch (err) {
    console.error('DELETE /admin/categories/:name error:', err);
    const status = err.message.includes('not found') ? 404 : 500;
    res.status(status).json({ success: false, message: err.message });
  }
});

// ── Stats ──────────────────────────────────────────────────────────────────────
router.get("/stats", requireAdmin, async (req, res) => {
  try {
    res.json({ success: true, stats: await store.getStats() });
  } catch (err) {
    console.error("GET /admin/stats error:", err);
    res.status(500).json({ success: false, message: "Failed to load stats." });
  }
});

// ── Posts ──────────────────────────────────────────────────────────────────────
// NOTE: /posts/reorder MUST be declared before /posts/:id to avoid route conflict
router.patch("/posts/reorder", requireAdmin, async (req, res) => {
  try {
    const { orderedIds } = req.body;
    if (!Array.isArray(orderedIds) || !orderedIds.length) {
      return res.status(400).json({ success: false, message: 'orderedIds must be a non-empty array.' });
    }
    await store.reorderPosts(orderedIds);
    res.json({ success: true, message: 'Post order saved.' });
  } catch (err) {
    console.error("PATCH /admin/posts/reorder error:", err);
    res.status(500).json({ success: false, message: "Failed to save order." });
  }
});

router.get("/posts", requireAdmin, async (req, res) => {
  try {
    // Use getAllPostsAdmin so drafts are included in the admin view
    const posts = await store.getAllPostsAdmin();
    const list = posts.map(p => ({
      id: p.id || p._id,
      slug: p.slug,
      title: p.title,
      category: p.category,
      date: p.date,
      status: p.status,
      featured: p.featured,
      image: p.image,
      tags: p.tags,
      createdAt: p.createdAt,
      updatedAt: p.updatedAt
    }));
    res.json({ success: true, posts: list });
  } catch (err) {
    console.error("GET /admin/posts error:", err);
    res.status(500).json({ success: false, message: "Failed to load posts." });
  }
});

router.get("/posts/:id", requireAdmin, async (req, res) => {
  try {
    const post = await store.getPostBySlugOrId(req.params.id);
    if (!post) {
      return res.status(404).json({ error: "Post not found" });
    }
    res.json({ success: true, post });
  } catch (err) {
    console.error("GET /admin/posts/:id error:", err);
    res.status(500).json({ success: false, message: "Failed to load post." });
  }
});

// CREATE POST
router.post("/posts", requireAdmin, async (req, res) => {
  try {
    await runUpload(req, res);
    let tags = [];
    try {
      tags = JSON.parse(req.body.tags || "[]");
    } catch (e) {
      tags = [];
    }

    const { title, excerpt, content, category, date, featured } = req.body;
    if (!title || !excerpt || !category)
      return res.status(400).json({
        success: false,
        message: "Title, excerpt and category are required.",
      });

    const { coverImage, allImages, coverPublicId, allPublicIds } =
      await resolveImages(req, "", [], "", []);

    let rawBlocks = [];
    try {
      rawBlocks = JSON.parse(req.body.blocks || "[]");
    } catch (e) {}
    const resolvedBlocks = await resolveBlocks(req, rawBlocks);

    const videoBlock = resolvedBlocks.find((b) => b.type === "video");
    const videoData = videoBlock
      ? {
          hasVideo: true,
          videoType: videoBlock.videoType,
          videoSrc: videoBlock.videoSrc || "",
          videoUrl: videoBlock.videoUrl || "",
          videoPublicId: videoBlock.publicId || extractPublicId(videoBlock.videoSrc),
        }
      : await resolveVideo(req, "");

    const post = await store.createPost({
      title,
      excerpt,
      content: content || "",
      category,
      date,
      featured: featured === "true" || featured === true,
      image: coverImage,
      imagePublicId: coverPublicId,
      images: allImages,
      imagesPublicIds: allPublicIds,
      blocks: resolvedBlocks,
      tags,
      ...videoData,
    });

    sitemapCache.invalidate();

    res.json({
      success: true,
      message: "Post created successfully!",
      post,
      postId: post.id,
    });
  } catch (err) {
    if (err.code === "MEDIA_UPLOAD_FAILED") {
      return res.status(500).json({ error: "Media upload failed" });
    }
    console.error("POST /admin/posts error:", err);
    res.status(500).json({
      success: false,
      message: "Server error creating post: " + err.message,
    });
  }
});

// UPDATE POST
router.put("/posts/:id", requireAdmin, async (req, res) => {
  try {
    await runUpload(req, res);
    let tags = [];
    try {
      tags = JSON.parse(req.body.tags || "[]");
    } catch (e) {
      tags = [];
    }

    const id = req.params.id;
    const existing = await store.getPostById(id);
    if (!existing)
      return res
        .status(404)
        .json({ success: false, message: "Post not found." });

    const { title, excerpt, content, category, date, featured } = req.body;

    const { coverImage, allImages, coverPublicId, allPublicIds } = await resolveImages(
      req,
      existing.image,
      existing.images,
      existing.imagePublicId,
      existing.imagesPublicIds,
    );

    let rawBlocks = [];
    try {
      rawBlocks = JSON.parse(req.body.blocks || "[]");
    } catch (e) {}
    const resolvedBlocks = await resolveBlocks(req, rawBlocks);

    const videoBlock = resolvedBlocks.find((b) => b.type === "video");
    const videoData = videoBlock
      ? {
          hasVideo: true,
          videoType: videoBlock.videoType,
          videoSrc: videoBlock.videoSrc || "",
          videoUrl: videoBlock.videoUrl || "",
          videoPublicId: videoBlock.publicId || extractPublicId(videoBlock.videoSrc),
        }
      : await resolveVideo(req, existing.videoSrc);

    const post = await store.updatePost(id, {
      title,
      excerpt,
      content: content || "",
      category,
      date,
      featured: featured === "true" || featured === true,
      regenerateSlug: req.body.regenerateSlug === "true" || req.body.regenerateSlug === true,
      image: coverImage,
      imagePublicId: coverPublicId,
      images: allImages,
      imagesPublicIds: allPublicIds,
      blocks: resolvedBlocks,
      tags,
      ...videoData,
    });

    if (post) sitemapCache.invalidate();

    res.json({ success: true, message: "Post updated successfully!", post });
  } catch (err) {
    if (err.code === "MEDIA_UPLOAD_FAILED") {
      return res.status(500).json({ error: "Media upload failed" });
    }
    console.error("PUT /admin/posts/:id error:", err);
    res.status(500).json({
      success: false,
      message: "Server error updating post: " + err.message,
    });
  }
});

// DELETE POST
router.delete("/posts/:id", requireAdmin, async (req, res) => {
  try {
    const ok = await store.deletePost(req.params.id);
    if (!ok)
      return res
        .status(404)
        .json({ success: false, message: "Post not found." });
    sitemapCache.invalidate();
    res.json({ success: true, message: "Post deleted." });
  } catch (err) {
    console.error("DELETE /admin/posts/:id error:", err);
    res.status(500).json({ success: false, message: "Failed to delete post." });
  }
});

// TOGGLE FEATURED
router.patch("/posts/:id/featured", requireAdmin, async (req, res) => {
  try {
    const post = await store.toggleFeatured(req.params.id);
    if (!post)
      return res
        .status(404)
        .json({ success: false, message: "Post not found." });
    res.json({
      success: true,
      message: post.featured ? "Added to slider." : "Removed from slider.",
      featured: post.featured,
    });
  } catch (err) {
    console.error("PATCH /admin/posts/:id/featured error:", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to toggle featured." });
  }
});

// DELETE TAG from all posts
router.delete("/tags/:tag", requireAdmin, async (req, res) => {
  try {
    const tag = decodeURIComponent(req.params.tag).trim();
    if (!tag)
      return res
        .status(400)
        .json({ success: false, message: "Tag is required." });

    const result = await require("../models/post").updateMany(
      { tags: tag },
      { $pull: { tags: tag } },
    );

    res.json({
      success: true,
      updatedPosts: result.modifiedCount,
      message: `Tag "${tag}" removed from ${result.modifiedCount} post(s).`,
    });
  } catch (err) {
    console.error("DELETE /api/admin/tags error:", err);
    res.status(500).json({ success: false, message: "Failed to delete tag." });
  }
});

// ── Comments ───────────────────────────────────────────────────────────────────
router.get("/comments", requireAdmin, async (req, res) => {
  try {
    res.json({ success: true, comments: await store.getAllComments() });
  } catch (err) {
    console.error("GET /admin/comments error:", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to load comments." });
  }
});

router.delete("/comments/:id", requireAdmin, async (req, res) => {
  try {
    const ok = await store.deleteComment(req.params.id);
    if (!ok)
      return res
        .status(404)
        .json({ success: false, message: "Comment not found." });
    res.json({ success: true, message: "Comment deleted." });
  } catch (err) {
    console.error("DELETE /admin/comments/:id error:", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to delete comment." });
  }
});

router.patch("/comments/:id/reply", requireAdmin, async (req, res) => {
  try {
    const { reply } = req.body;
    if (!reply || !reply.trim())
      return res
        .status(400)
        .json({ success: false, message: "Reply text is required." });

    const dateStr = new Date().toLocaleDateString("en-GB", {
      year: "numeric",
      month: "long",
      day: "numeric",
    });

    const Comment = require("../models/Comment");
    const doc = await Comment.findByIdAndUpdate(
      req.params.id,
      { reply: reply.trim(), repliedAt: dateStr, repliedByAdmin: true },
      { new: true },
    ).lean();

    if (!doc)
      return res
        .status(404)
        .json({ success: false, message: "Comment not found." });

    const plain = JSON.parse(JSON.stringify(doc));
    plain.id = doc._id.toString();

    res.json({ success: true, message: "Reply saved.", comment: plain });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

router.patch("/comments/:id/reply/delete", requireAdmin, async (req, res) => {
  try {
    const Comment = require("../models/Comment");
    const doc = await Comment.findByIdAndUpdate(
      req.params.id,
      { reply: "", repliedAt: "", repliedByAdmin: false },
      { new: true },
    ).lean();

    if (!doc)
      return res
        .status(404)
        .json({ success: false, message: "Comment not found." });

    res.json({ success: true, message: "Reply removed." });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// ── Messages ───────────────────────────────────────────────────────────────────
router.get("/messages", requireAdmin, async (req, res) => {
  try {
    res.json({ success: true, messages: await store.getAllMessages() });
  } catch (err) {
    console.error("GET /admin/messages error:", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to load messages." });
  }
});

router.patch("/messages/:id/read", requireAdmin, async (req, res) => {
  try {
    const msg = await store.markMessageRead(req.params.id);
    if (!msg)
      return res
        .status(404)
        .json({ success: false, message: "Message not found." });
    res.json({ success: true, message: "Marked as read." });
  } catch (err) {
    console.error("PATCH /admin/messages/:id/read error:", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to mark message as read." });
  }
});

router.delete("/messages/:id", requireAdmin, async (req, res) => {
  try {
    const ok = await store.deleteMessage(req.params.id);
    if (!ok)
      return res
        .status(404)
        .json({ success: false, message: "Message not found." });
    res.json({ success: true, message: "Message deleted." });
  } catch (err) {
    console.error("DELETE /admin/messages/:id error:", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to delete message." });
  }
});

// ── Subscribers ────────────────────────────────────────────────────────────────
router.get("/subscribers", requireAdmin, async (req, res) => {
  try {
    res.json({ success: true, subscribers: await store.getAllSubscribers() });
  } catch (err) {
    console.error("GET /admin/subscribers error:", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to load subscribers." });
  }
});

router.delete("/subscribers/:id", requireAdmin, async (req, res) => {
  try {
    const ok = await store.deleteSubscriber(req.params.id);
    if (!ok)
      return res
        .status(404)
        .json({ success: false, message: "Subscriber not found." });
    res.json({ success: true, message: "Subscriber removed." });
  } catch (err) {
    console.error("DELETE /admin/subscribers/:id error:", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to remove subscriber." });
  }
});

// ── Settings ───────────────────────────────────────────────────────────────────
router.get("/settings", requireAdmin, async (req, res) => {
  try {
    res.json({ success: true, settings: await store.getSettings() });
  } catch (err) {
    console.error("GET /admin/settings error:", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to load settings." });
  }
});

router.put("/settings", requireAdmin, async (req, res) => {
  try {
    const settings = await store.updateSettings(req.body);
    res.json({ success: true, message: "Settings updated.", settings });
  } catch (err) {
    console.error("PUT /admin/settings error:", err);
    res
      .status(500)
      .json({ success: false, message: "Failed to update settings." });
  }
});

// ── About Page ─────────────────────────────────────────────────────────────────
const aboutUpload = multer({
  storage,
  fileFilter,
  limits: { fileSize: 10 * 1024 * 1024 },
}).fields([
  { name: "lekeImage", maxCount: 1 },
  { name: "spouseImage", maxCount: 1 },
  ...Array.from({ length: 20 }, (_, i) => ({
    name: "teamImage_" + i,
    maxCount: 1,
  })),
]);

function runAboutUpload(req, res) {
  return new Promise((resolve, reject) => {
    aboutUpload(req, res, (err) => (err ? reject(err) : resolve()));
  });
}

async function uploadAboutImage(file) {
  if (!uploadToCloud) return { url: "image/" + file.filename, publicId: "" };
  try {
    const uploaded = await uploadToCloud(file.path, "image");
    return {
      url: uploaded.url,
      publicId: uploaded.publicId || extractPublicId(uploaded.url),
    };
  } catch (e) {
    return { url: "image/" + file.filename, publicId: "" };
  }
}

router.post("/about", requireAdmin, async (req, res) => {
  try {
    await runAboutUpload(req, res);
    const files = req.files || {};
    const aboutData = JSON.parse(req.body.aboutData || "{}");

    if (files["lekeImage"] && files["lekeImage"][0]) {
      const uploaded = await uploadAboutImage(files["lekeImage"][0]);
      aboutData.lekeImage = uploaded.url;
      aboutData.lekeImagePublicId = uploaded.publicId;
    }

    if (files["spouseImage"] && files["spouseImage"][0]) {
      const uploaded = await uploadAboutImage(files["spouseImage"][0]);
      aboutData.spouseImage = uploaded.url;
      aboutData.spouseImagePublicId = uploaded.publicId;
    }

    if (aboutData.team) {
      for (let i = 0; i < aboutData.team.length; i++) {
        const key = "teamImage_" + i;
        if (files[key] && files[key][0]) {
          const uploaded = await uploadAboutImage(files[key][0]);
          aboutData.team[i].image = uploaded.url;
          aboutData.team[i].publicId = uploaded.publicId;
        }
      }
    }

    const current = await store.getSettings();
    const settings = await store.updateSettings({
      ...current,
      about: aboutData,
    });
    res.json({ success: true, message: "About page updated.", settings });
  } catch (err) {
    console.error("POST /admin/about error:", err);
    res.status(500).json({
      success: false,
      message: "Failed to save about page: " + err.message,
    });
  }
});

module.exports = router;
