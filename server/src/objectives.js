const express = require('express');
const { requireAuth } = require('./auth');
const { requireMember, requireLead } = require('./access');
const CourseDocument = require('./models/CourseDocument');
const Objective = require('./models/Objective');
const Project = require('./models/Project');
const { documentText, extractObjectives, ExtractionError } = require('./extraction');

const MAX_ITEMS = 50;
const MAX_TEXT = 300; // matches the Objective model

// Mounted at /api/projects/:projectId/objectives (US-09, US-10, RC-04; TMP-10, TMP-11).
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

  // Save the lead's reviewed list as the accepted objectives (US-10, RC-04; lead only, RC-02). The body is the
  // whole list, in order: { objectives: [{ id?, text }] }. Items with an id keep it (and are accepted); items
  // without one are added; every other objective the project had when the request started is removed.
  // The list must start from an extraction: a project with no objectives can't accept one typed from scratch
  // (POLICY "Learning objectives", DD-02).
  router.put('/', auth, requireMember, requireLead, async (req, res, next) => {
    try {
      const items = req.body?.objectives;
      const bad = (msg) => res.status(400).json({ error: msg });
      if (!Array.isArray(items) || !items.length) return bad('Add at least one learning objective.');
      if (items.length > MAX_ITEMS) return bad(`A project can have at most ${MAX_ITEMS} learning objectives.`);
      const texts = items.map((o) => (typeof o?.text === 'string' ? o.text.replace(/\s+/g, ' ').trim() : ''));
      if (texts.some((t) => !t || t.length > MAX_TEXT)) {
        return bad(`Each learning objective needs text of at most ${MAX_TEXT} characters.`);
      }
      const existing = (await Objective.find({ projectId: req.projectId }, '_id').lean()).map((o) => String(o._id));
      if (!existing.length) {
        return res.status(409).json({ error: 'Extract learning objectives from the course documents first.' });
      }
      // Ids must be this project's own objectives, each used once (RC-03).
      const ids = items.map((o) => (o?.id == null ? null : String(o.id)));
      const given = ids.filter((id) => id !== null);
      if (given.some((id) => !existing.includes(id)) || new Set(given).size !== given.length) {
        return bad('The list refers to an objective that is not in this project.');
      }
      // createdAt is reused as the list position (server time, one ms apart): lists sort by createdAt, then _id.
      // An item removed meanwhile (a re-extraction replaces drafts) is created again, so the saved list is
      // always exactly the lead's list.
      const start = Date.now();
      const docs = await Promise.all(
        items.map(async (o, i) => {
          const fields = { text: texts[i], status: 'accepted', createdAt: new Date(start + i) };
          const updated =
            ids[i] &&
            (await Objective.findOneAndUpdate({ _id: ids[i], projectId: req.projectId }, fields, { new: true, runValidators: true }));
          return updated || Objective.create({ projectId: req.projectId, ...fields });
        }),
      );
      // Only rows that existed when the request started: drafts from an extraction that finished meanwhile stay.
      const kept = new Set(docs.map((o) => String(o._id)));
      await Objective.deleteMany({ projectId: req.projectId, _id: { $in: existing.filter((id) => !kept.has(id)) } });
      res.json({ objectives: docs.map((o) => o.toView()) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { objectivesRouter };
