const mongoose = require('mongoose');
const express = require('express');
const { requireAuth } = require('./auth');
const { requireMember } = require('./access');
const { fileName, readBody, store, sendFile } = require('./gridfs');
const Milestone = require('./models/Milestone');
const SharedFile = require('./models/SharedFile');
const User = require('./models/User');

// Mounted at /api/projects/:projectId/files (frame D3, US-07). Every member, lead or not, can list, upload
// and download (POLICY Section 3); every query is scoped to req.projectId (RC-03). There is no delete route:
// shared files are never deleted (owner decision, Issue #27).
function filesRouter(jwtSecret) {
  const router = express.Router({ mergeParams: true });
  const auth = requireAuth(jwtSecret);

  // Every milestone of the project in date order, each with its files, oldest first.
  router.get('/', auth, requireMember, async (req, res, next) => {
    try {
      const { projectId } = req;
      const [milestones, files] = await Promise.all([
        Milestone.find({ projectId }).sort({ dueDate: 1, title: 1 }).lean(),
        SharedFile.find({ projectId }).sort({ uploadedAt: 1, _id: 1 }).lean(),
      ]);
      const users = await User.find({ _id: { $in: files.map((f) => f.uploadedBy) } }, 'name').lean();
      res.json({
        milestones: milestones.map((m) => ({
          id: m._id,
          title: m.title,
          dueDate: m.dueDate,
          files: files
            .filter((f) => f.milestoneId.equals(m._id))
            .map((f) => ({
              id: f._id,
              name: f.name,
              size: f.size,
              uploader: { id: f.uploadedBy, name: users.find((u) => u._id.equals(f.uploadedBy))?.name || 'A member' },
              uploadedAt: f.uploadedAt,
            })),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  // Upload a file (any member). Body: the file's bytes (any type, at most 20 MB), with the URI-encoded name in
  // X-File-Name and one of this project's milestones in X-Milestone-Id.
  router.post('/', auth, requireMember, async (req, res, next) => {
    let fileId;
    try {
      const { projectId } = req;
      const name = fileName(req);
      if (!name) return res.status(400).json({ error: 'The file needs a name of up to 200 characters.' });
      const milestoneId = req.get('X-Milestone-Id');
      const milestone = mongoose.isValidObjectId(milestoneId)
        ? await Milestone.exists({ _id: milestoneId, projectId })
        : null;
      if (!milestone) return res.status(400).json({ error: 'Choose one of this project’s milestones.' });
      if ((await readBody(req, res, SharedFile.MAX_BYTES)) === 'too large') {
        return res.status(413).json({ error: 'The file is larger than 20 MB.' });
      }
      const buffer = req.body;
      if (!Buffer.isBuffer(buffer) || !buffer.length) return res.status(400).json({ error: 'The file is empty.' });
      fileId = await store(SharedFile.bucket(), buffer, name, { projectId, milestoneId: milestone._id });
      const file = await SharedFile.create({
        projectId,
        milestoneId: milestone._id,
        fileId,
        name,
        size: buffer.length,
        uploadedBy: req.userId,
        uploadedAt: new Date(), // server time (RC-07 rule 5)
      });
      res.status(201).json({ file: { id: file._id, name: file.name, size: file.size, uploadedAt: file.uploadedAt } });
    } catch (err) {
      if (fileId) await SharedFile.bucket().delete(fileId).catch(() => {}); // no orphaned bytes
      next(err);
    }
  });

  // Download a file. Members only; another project's file id is 404 (RC-03).
  router.get('/:fileId/download', auth, requireMember, async (req, res, next) => {
    try {
      const { fileId } = req.params;
      const file = mongoose.isValidObjectId(fileId)
        ? await SharedFile.findOne({ _id: fileId, projectId: req.projectId }).lean()
        : null;
      if (!file) return res.status(404).json({ error: 'Not found.' });
      sendFile(res, next, SharedFile.bucket(), { fileId: file.fileId, name: file.name, size: file.size });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { filesRouter };
