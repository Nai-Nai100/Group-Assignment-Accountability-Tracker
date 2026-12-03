const express = require('express');
const { requireAuth } = require('./auth');
const { requireMember, requireLead } = require('./access');
const CourseDocument = require('./models/CourseDocument');
const Objective = require('./models/Objective');
const Project = require('./models/Project');
const { documentText, extractObjectives, ExtractionError } = require('./extraction');

// Mounted at /api/projects/:projectId/objectives (US-09, RC-04, TMP-10). Review and acceptance are #19.
function objectivesRouter({ jwtSecret, geminiApiKey }) {
  const router = express.Router({ mergeParams: true });
  const auth = requireAuth(jwtSecret);

  // The project's objectives, drafts included, for the team lead who reviews them.
  router.get('/', auth, requireMember, requireLead, async (req, res, next) => {
    try {
      const objectives = await Objective.find({ projectId: req.projectId }).sort({ createdAt: 1, _id: 1 });
      res.json({ objectives: objectives.map((o) => o.toView()) });
    } catch (err) {
      next(err);
    }
  });

  // Extract candidate objectives from this project's assignment prompt, syllabus and professor notes (lead
  // only, RC-02). They are stored as drafts, replacing any earlier drafts; accepted objectives are kept.
  // The document text is used for this call only: it is not stored or logged (RC-08).
  router.post('/extract', auth, requireMember, requireLead, async (req, res, next) => {
    try {
      if (!geminiApiKey) return res.status(503).json({ error: "Extraction isn't set up on the server." });
      const [docs, project] = await Promise.all([
        CourseDocument.find({ projectId: req.projectId }),
        Project.findById(req.projectId).lean(),
      ]);
      const byKind = Object.fromEntries(docs.map((d) => [d.kind, d]));
      if (!byKind.assignment || !byKind.syllabus) {
        return res.status(409).json({ error: 'Upload both the assignment prompt and the course syllabus first.' });
      }
      const read = async (doc) => documentText(await doc.readBytes(), doc.contentType);
      const [assignment, syllabus] = await Promise.all([read(byKind.assignment), read(byKind.syllabus)]);
      if (!assignment.trim() && !syllabus.trim()) {
        return res.status(422).json({
          error: 'No text could be read from the documents. If a PDF is a scan, upload a text version instead.',
        });
      }
      const texts = await extractObjectives({
        apiKey: geminiApiKey,
        assignment,
        syllabus,
        notes: project?.profNote?.text || '',
      });
      if (!texts.length) {
        return res.status(422).json({ error: 'No learning objectives were found in the documents. Your earlier draft is unchanged.' });
      }
      // Insert the new drafts first, then remove the older ones, so a failed insert never loses the old draft.
      const created = await Objective.insertMany(texts.map((text) => ({ projectId: req.projectId, text })));
      await Objective.deleteMany({
        projectId: req.projectId,
        status: 'draft',
        _id: { $nin: created.map((o) => o._id) },
      });
      res.status(201).json({ objectives: created.map((o) => o.toView()) });
    } catch (err) {
      if (err instanceof ExtractionError) return res.status(err.status).json({ error: err.message });
      next(err);
    }
  });

  return router;
}

module.exports = { objectivesRouter };
