const express = require('express');
const { requireAuth } = require('./auth');
const { requireMember, requireLead } = require('./access');
const CourseDocument = require('./models/CourseDocument');
const Project = require('./models/Project');

const { KINDS, TYPES, MAX_BYTES } = CourseDocument;
const MAX_NOTE = 2000;

// The upload body, read with Express's own raw parser (no upload library, Issue #17). It runs only after
// the lead check, so nobody else can make the server read a 20 MB body.
const rawParser = express.raw({ type: TYPES, limit: MAX_BYTES });
function readFile(req, res, next) {
  rawParser(req, res, (err) => {
    if (err && err.type === 'entity.too.large') return res.status(413).json({ error: 'The file is larger than 20 MB.' });
    next(err);
  });
}

// File name from the X-File-Name header (URI-encoded by the client), without any folder path.
function fileName(req) {
  try {
    const name = decodeURIComponent(req.get('X-File-Name') || '')
      .split(/[\\/]/)
      .pop()
      .replace(/[\u0000-\u001f\u007f]/g, '')
      .trim();
    return name && name.length <= 200 ? name : null;
  } catch {
    return null;
  }
}

// Writes the bytes to GridFS and resolves with the new file's id.
function store(buffer, name, metadata) {
  return new Promise((resolve, reject) => {
    const upload = CourseDocument.bucket().openUploadStream(name, { metadata });
    upload.once('finish', () => resolve(upload.id));
    upload.once('error', reject);
    upload.end(buffer);
  });
}

// Mounted at /api/projects/:projectId/documents (frame A6b, US-09, RC-08).
function documentsRouter(jwtSecret) {
  const router = express.Router({ mergeParams: true });
  const auth = requireAuth(jwtSecret);

  // This project's course documents (metadata only) and the professor's notes. Team members only (RC-03, RC-08).
  router.get('/', auth, requireMember, async (req, res, next) => {
    try {
      const [docs, project] = await Promise.all([
        CourseDocument.find({ projectId: req.projectId }).sort({ kind: 1 }),
        Project.findById(req.projectId).lean(),
      ]);
      res.json({ documents: docs.map((d) => d.toView()), profNote: project?.profNote?.text || '' });
    } catch (err) {
      next(err);
    }
  });

  // Save the optional notes from the professor (lead only). Same privacy as the documents (RC-08).
  router.put('/notes', auth, requireMember, requireLead, async (req, res, next) => {
    try {
      const { text } = req.body || {};
      if (typeof text !== 'string' || text.trim().length > MAX_NOTE) {
        return res.status(400).json({ error: `Notes can be up to ${MAX_NOTE} characters.` });
      }
      await Project.updateOne(
        { _id: req.projectId },
        { $set: { profNote: { text: text.trim(), updatedBy: req.userId, updatedAt: new Date() } } },
      );
      res.json({ profNote: text.trim() });
    } catch (err) {
      next(err);
    }
  });

  // Upload or replace the assignment prompt or syllabus (lead only, RC-02). Body: the file's bytes, with
  // Content-Type application/pdf or text/plain and the URI-encoded name in X-File-Name.
  router.put('/:kind', auth, requireMember, requireLead, async (req, res, next) => {
    if (!KINDS.includes(req.params.kind)) return res.status(404).json({ error: 'Not found.' });
    const contentType = TYPES.find((t) => req.is(t));
    if (!contentType) return res.status(415).json({ error: 'Upload a PDF or a plain text file.' });
    const name = fileName(req);
    if (!name) return res.status(400).json({ error: 'The file needs a name of up to 200 characters.' });
    readFile(req, res, async (err) => {
      if (err) return next(err);
      const buffer = req.body;
      if (!Buffer.isBuffer(buffer) || !buffer.length) return res.status(400).json({ error: 'The file is empty.' });
      if (!CourseDocument.contentMatches(buffer, contentType)) {
        return res.status(400).json({ error: "The file's content doesn't match its type. Upload a PDF or a plain text file." });
      }
      let fileId;
      try {
        const { kind } = req.params;
        fileId = await store(buffer, name, { projectId: req.projectId, kind });
        const fields = { fileId, name, contentType, size: buffer.length, uploadedBy: req.userId, uploadedAt: new Date() };
        const old = await CourseDocument.findOneAndUpdate(
          { projectId: req.projectId, kind },
          { $set: fields },
          { upsert: true, runValidators: true },
        );
        if (old) await CourseDocument.bucket().delete(old.fileId).catch(() => {}); // the replaced bytes
        const doc = await CourseDocument.findOne({ projectId: req.projectId, kind });
        res.status(old ? 200 : 201).json({ document: doc.toView() });
      } catch (e) {
        if (fileId) await CourseDocument.bucket().delete(fileId).catch(() => {}); // no orphaned bytes
        next(e);
      }
    });
  });

  // Delete the assignment prompt or syllabus (lead only, RC-02, Issue #69): its metadata and its stored bytes.
  // Objectives already extracted from it are left as they are.
  router.delete('/:kind', auth, requireMember, requireLead, async (req, res, next) => {
    try {
      const doc = KINDS.includes(req.params.kind)
        ? await CourseDocument.findOneAndDelete({ projectId: req.projectId, kind: req.params.kind })
        : null;
      if (!doc) return res.status(404).json({ error: 'Not found.' });
      await CourseDocument.bucket().delete(doc.fileId).catch(() => {}); // already gone is fine
      res.json({ deleted: doc.kind });
    } catch (err) {
      next(err);
    }
  });

  // Download a document. Team members only; another project's user gets 404 (RC-03, RC-08).
  router.get('/:kind/file', auth, requireMember, async (req, res, next) => {
    try {
      const doc = KINDS.includes(req.params.kind)
        ? await CourseDocument.findOne({ projectId: req.projectId, kind: req.params.kind })
        : null;
      if (!doc) return res.status(404).json({ error: 'Not found.' });
      res.set({
        'Content-Type': doc.contentType,
        'Content-Length': String(doc.size),
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(doc.name)}`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
      });
      CourseDocument.bucket()
        .openDownloadStream(doc.fileId)
        .on('error', (err) => (res.headersSent ? res.destroy(err) : next(err))) // mid-stream: cut the download off
        .pipe(res);
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { documentsRouter };
