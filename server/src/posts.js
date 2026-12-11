const mongoose = require('mongoose');
const express = require('express');
const { requireAuth } = require('./auth');
const { requireMember } = require('./access');
const Post = require('./models/Post');
const User = require('./models/User');

const { MAX_TITLE, MAX_BODY } = Post;
const text = (value, max) => (typeof value === 'string' && value.trim() && value.trim().length <= max ? value.trim() : null);

// Mounted at /api/projects/:projectId/posts (frame D2, US-06). Every route is for project members only and
// every query is scoped to req.projectId (RC-03). Not real-time chat (SDD 2.3).
function postsRouter(jwtSecret) {
  const router = express.Router({ mergeParams: true });
  const auth = requireAuth(jwtSecret);

  // The board: posts newest first, each with its replies oldest first.
  router.get('/', auth, requireMember, async (req, res, next) => {
    try {
      const all = await Post.find({ projectId: req.projectId }).sort({ createdAt: 1, _id: 1 }).lean();
      const users = await User.find({ _id: { $in: all.map((p) => p.authorId) } }, 'name').lean();
      const view = (p) => ({
        id: p._id,
        author: { id: p.authorId, name: users.find((u) => u._id.equals(p.authorId))?.name || 'A member' },
        body: p.body,
        createdAt: p.createdAt,
      });
      const posts = all
        .filter((p) => !p.parentId)
        .reverse()
        .map((p) => ({
          ...view(p),
          title: p.title,
          replies: all.filter((r) => r.parentId?.equals(p._id)).map(view),
        }));
      res.json({ posts });
    } catch (err) {
      next(err);
    }
  });

  // Start a post. The author and time come from the server; anything else in the body is ignored.
  router.post('/', auth, requireMember, async (req, res, next) => {
    try {
      const title = text(req.body?.title, MAX_TITLE);
      const body = text(req.body?.body, MAX_BODY);
      if (!title) return res.status(400).json({ error: `Give the post a title of up to ${MAX_TITLE} characters.` });
      if (!body) return res.status(400).json({ error: `Write a post of up to ${MAX_BODY} characters.` });
      const post = await Post.create({ projectId: req.projectId, authorId: req.userId, title, body, createdAt: new Date() });
      res.status(201).json({ post: { id: post._id, createdAt: post.createdAt } });
    } catch (err) {
      next(err);
    }
  });

  // Reply to a top-level post of this project (one level of threading). Another project's post, or a reply, is 404.
  router.post('/:postId/replies', auth, requireMember, async (req, res, next) => {
    try {
      const { postId } = req.params;
      const parent = mongoose.isValidObjectId(postId)
        ? await Post.findOne({ _id: postId, projectId: req.projectId, parentId: null }).lean()
        : null;
      if (!parent) return res.status(404).json({ error: 'Post not found.' });
      const body = text(req.body?.body, MAX_BODY);
      if (!body) return res.status(400).json({ error: `Write a reply of up to ${MAX_BODY} characters.` });
      const reply = await Post.create({
        projectId: req.projectId,
        authorId: req.userId,
        parentId: parent._id,
        body,
        createdAt: new Date(),
      });
      res.status(201).json({ reply: { id: reply._id, createdAt: reply.createdAt } });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { postsRouter };
