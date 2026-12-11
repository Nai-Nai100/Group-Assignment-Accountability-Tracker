const mongoose = require('mongoose');
const express = require('express');
const { requireAuth } = require('./auth');
const { requireMember } = require('./access');
const Membership = require('./models/Membership');
const Milestone = require('./models/Milestone');
const Objective = require('./models/Objective');
const ProgressUpdate = require('./models/ProgressUpdate');
const Task = require('./models/Task');
const User = require('./models/User');

const { MAX_BYTES, MAX_NOTE } = ProgressUpdate;
const find = (list, id) => list.find((x) => x._id.equals(id));
const objectiveText = (task, objectives) =>
  task.objectiveIds.map((id) => find(objectives, id)?.text).filter(Boolean).join('; ');

// Evidence file bytes, read with Express's own raw parser like course documents (Issue #17: no upload library).
// It runs only after the assignee check, so nobody else can make the server read a 20 MB body.
const rawParser = express.raw({ type: () => true, limit: MAX_BYTES });
const readFile = (req, res) =>
  new Promise((resolve, reject) => {
    rawParser(req, res, (err) => {
      if (err && err.type === 'entity.too.large') return resolve('too large');
      return err ? reject(err) : resolve();
    });
  });

// A URI-encoded header value, or null if it can't be decoded.
function header(req, name) {
  try {
    return decodeURIComponent(req.get(name) || '');
  } catch {
    return null;
  }
}

// Writes the bytes to GridFS and resolves with the new file's id.
function store(buffer, name, metadata) {
  return new Promise((resolve, reject) => {
    const upload = ProgressUpdate.bucket().openUploadStream(name, { metadata });
    upload.once('finish', () => resolve(upload.id));
    upload.once('error', reject);
    upload.end(buffer);
  });
}

// Mounted at /api/projects/:projectId/tasks (frames B6, D5, B7, B8; US-03, US-04).
function tasksRouter(jwtSecret) {
  const router = express.Router({ mergeParams: true });
  const auth = requireAuth(jwtSecret);

  // The caller's own tasks on this project (RC-03). Only accepted (`active`) tasks count: a proposal is never
  // shown to members (RC-06). `accepted` tells the client which empty message to show.
  router.get('/mine', auth, requireMember, async (req, res, next) => {
    try {
      const { projectId, userId } = req;
      const [tasks, accepted] = await Promise.all([
        Task.find({ projectId, assigneeId: userId, status: 'active' }).sort({ _id: 1 }),
        Task.exists({ projectId, status: 'active' }),
      ]);
      const [objectives, milestones] = await Promise.all([
        Objective.find({ projectId, _id: { $in: tasks.flatMap((t) => t.objectiveIds) } }, 'text').lean(),
        Milestone.find({ projectId, _id: { $in: tasks.map((t) => t.milestoneId) } }, 'title dueDate').lean(),
      ]);
      res.json({
        accepted: Boolean(accepted),
        tasks: tasks.map((t) => {
          const milestone = find(milestones, t.milestoneId);
          return {
            id: t._id,
            status: t.status,
            progress: t.progress,
            reason: t.reason,
            objective: objectiveText(t, objectives),
            milestone: milestone && { title: milestone.title, dueDate: milestone.dueDate },
          };
        }),
      });
    } catch (err) {
      next(err);
    }
  });

  // B9 Team progress (US-13): every accepted task of this project, grouped by milestone in date order, with its
  // member, progress, evidence and reason. Any member can read it; every query is scoped to req.projectId
  // (RC-03). Proposals never appear (RC-06). Tasks are listed in member join order.
  router.get('/', auth, requireMember, async (req, res, next) => {
    try {
      const { projectId } = req;
      const [tasks, memberships] = await Promise.all([
        Task.find({ projectId, status: 'active' }).sort({ _id: 1 }),
        Membership.find({ projectId }, 'userId').sort({ _id: 1 }).lean(),
      ]);
      const [objectives, milestones, evidence, users] = await Promise.all([
        Objective.find({ projectId, _id: { $in: tasks.flatMap((t) => t.objectiveIds) } }, 'text').lean(),
        Milestone.find({ projectId, _id: { $in: tasks.map((t) => t.milestoneId) } }, 'title dueDate')
          .sort({ dueDate: 1, title: 1 })
          .lean(),
        ProgressUpdate.find({ projectId, taskId: { $in: tasks.map((t) => t._id) }, 'evidence.kind': { $exists: true } })
          .sort({ createdAt: 1, _id: 1 })
          .lean(),
        User.find({ _id: { $in: tasks.map((t) => t.assigneeId) } }, 'name').lean(),
      ]);
      const order = (t) => {
        const i = memberships.findIndex((m) => t.assigneeId && m.userId.equals(t.assigneeId));
        return i === -1 ? memberships.length : i;
      };
      res.json({
        accepted: tasks.length > 0,
        milestones: milestones.map((m) => ({
          id: m._id,
          title: m.title,
          dueDate: m.dueDate,
          tasks: tasks
            .filter((t) => t.milestoneId.equals(m._id))
            .sort((a, b) => order(a) - order(b))
            .map((t) => ({
              id: t._id,
              objective: objectiveText(t, objectives),
              reason: t.reason,
              progress: t.progress,
              assignee: { id: t.assigneeId, name: (t.assigneeId && find(users, t.assigneeId)?.name) || 'A member' },
              evidence: evidence
                .filter((u) => u.taskId.equals(t._id))
                .map((u) =>
                  u.evidence.kind === 'link'
                    ? { id: u._id, kind: 'link', url: u.evidence.url, createdAt: u.createdAt }
                    : { id: u._id, kind: 'file', name: u.evidence.name, createdAt: u.createdAt },
                ),
            })),
        })),
      });
    } catch (err) {
      next(err);
    }
  });

  // Every route below works on one accepted task of this project (RC-03, RC-06); anything else is 404.
  // Runs after requireMember, so req.projectId is the caller's own project.
  const loadTask = async (req, res, next) => {
    try {
      const { taskId } = req.params;
      const task = mongoose.isValidObjectId(taskId)
        ? await Task.findOne({ _id: taskId, projectId: req.projectId, status: 'active' })
        : null;
      if (!task) return res.status(404).json({ error: 'Task not found.' });
      req.task = task;
      next();
    } catch (err) {
      next(err);
    }
  };

  // Only the assigned member updates a task's status and evidence; the lead too gets 403 (RC-07).
  const requireAssignee = (req, res, next) => {
    if (!req.task.assigneeId?.equals(req.userId)) {
      return res.status(403).json({ error: 'Only the assigned member can update this task.' });
    }
    next();
  };

  // One evidence record on this task. Only its author may change or remove it, the lead included (RC-07).
  const loadOwnEvidence = async (req, res, next) => {
    try {
      const { updateId } = req.params;
      const update = mongoose.isValidObjectId(updateId)
        ? await ProgressUpdate.findOne({ _id: updateId, taskId: req.task._id, projectId: req.projectId, 'evidence.kind': { $exists: true } })
        : null;
      if (!update) return res.status(404).json({ error: 'Evidence not found.' });
      if (!update.authorId.equals(req.userId)) {
        return res.status(403).json({ error: "You can't change another member's evidence." });
      }
      req.update = update;
      next();
    } catch (err) {
      next(err);
    }
  };

  // B7: the task, its evidence and its activity. Every team member can read it (US-04, POLICY Section 3).
  router.get('/:taskId', auth, requireMember, loadTask, async (req, res, next) => {
    try {
      const { task, projectId } = req;
      const [objectives, milestone, updates] = await Promise.all([
        Objective.find({ projectId, _id: { $in: task.objectiveIds } }, 'text').lean(),
        Milestone.findOne({ _id: task.milestoneId, projectId }, 'title dueDate').lean(),
        ProgressUpdate.find({ projectId, taskId: task._id }).sort({ createdAt: 1, _id: 1 }),
      ]);
      const users = await User.find({ _id: { $in: [task.assigneeId, ...updates.map((u) => u.authorId)] } }, 'name').lean();
      res.json({
        task: {
          id: task._id,
          objective: objectiveText(task, objectives),
          reason: task.reason,
          progress: task.progress,
          milestone: milestone && { title: milestone.title, dueDate: milestone.dueDate },
          assignee: { id: task.assigneeId, name: (task.assigneeId && find(users, task.assigneeId)?.name) || 'A member' },
          canEdit: Boolean(task.assigneeId?.equals(req.userId)),
          updates: updates.map((u) => u.toView(users, req.userId)),
        },
      });
    } catch (err) {
      next(err);
    }
  });

  // Change the task's status (assignee only). Recorded with the author and server time (RC-07); any
  // client-sent time is ignored.
  router.put('/:taskId/status', auth, requireMember, loadTask, requireAssignee, async (req, res, next) => {
    try {
      const progress = req.body?.progress;
      if (!Task.PROGRESS.includes(progress)) return res.status(400).json({ error: 'Choose a valid status.' });
      if (req.task.progress === progress) return res.json({ progress });
      await Task.updateOne({ _id: req.task._id, projectId: req.projectId }, { progress });
      const update = await ProgressUpdate.create({
        projectId: req.projectId,
        taskId: req.task._id,
        authorId: req.userId,
        progress,
        createdAt: new Date(),
      });
      res.status(201).json({ progress, update: { id: update._id, createdAt: update.createdAt } });
    } catch (err) {
      next(err);
    }
  });

  // Attach evidence (assignee only, B8). JSON { link, note } for a link; any other body is a file of at most
  // 20 MB with its URI-encoded name in X-File-Name and an optional note in X-Note.
  router.post('/:taskId/evidence', auth, requireMember, loadTask, requireAssignee, async (req, res, next) => {
    let fileId;
    try {
      const base = { projectId: req.projectId, taskId: req.task._id, authorId: req.userId, createdAt: new Date() };
      if (req.is('application/json')) {
        const url = ProgressUpdate.parseLink(req.body?.link);
        if (!url) return res.status(400).json({ error: 'Enter a full link starting with http:// or https://.' });
        const note = req.body.note ?? '';
        if (typeof note !== 'string' || note.trim().length > MAX_NOTE) {
          return res.status(400).json({ error: `The note can be up to ${MAX_NOTE} characters.` });
        }
        const update = await ProgressUpdate.create({ ...base, evidence: { kind: 'link', url }, note });
        return res.status(201).json({ update: { id: update._id, createdAt: update.createdAt } });
      }

      const name = header(req, 'X-File-Name')?.split(/[\\/]/).pop().replace(/[\u0000-\u001f\u007f]/g, '').trim();
      const note = header(req, 'X-Note');
      if (!name || name.length > 200) return res.status(400).json({ error: 'The file needs a name of up to 200 characters.' });
      if (note === null || note.trim().length > MAX_NOTE) {
        return res.status(400).json({ error: `The note can be up to ${MAX_NOTE} characters.` });
      }
      if ((await readFile(req, res)) === 'too large') return res.status(413).json({ error: 'The file is larger than 20 MB.' });
      const buffer = req.body;
      if (!Buffer.isBuffer(buffer) || !buffer.length) return res.status(400).json({ error: 'The file is empty.' });
      fileId = await store(buffer, name, { projectId: req.projectId, taskId: req.task._id });
      const update = await ProgressUpdate.create({ ...base, evidence: { kind: 'file', fileId, name, size: buffer.length }, note });
      res.status(201).json({ update: { id: update._id, createdAt: update.createdAt } });
    } catch (err) {
      if (fileId) await ProgressUpdate.bucket().delete(fileId).catch(() => {}); // no orphaned bytes
      next(err);
    }
  });

  // Download an evidence file. Team members only; another project's user gets 404 (RC-03). Always a download,
  // never shown inline, since evidence can be any file type.
  router.get('/:taskId/evidence/:updateId/file', auth, requireMember, loadTask, async (req, res, next) => {
    try {
      const { updateId } = req.params;
      const update = mongoose.isValidObjectId(updateId)
        ? await ProgressUpdate.findOne({ _id: updateId, taskId: req.task._id, projectId: req.projectId, 'evidence.kind': 'file' })
        : null;
      if (!update) return res.status(404).json({ error: 'Not found.' });
      res.set({
        'Content-Type': 'application/octet-stream',
        'Content-Length': String(update.evidence.size),
        'Content-Disposition': `attachment; filename*=UTF-8''${encodeURIComponent(update.evidence.name)}`,
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'private, no-store',
      });
      ProgressUpdate.bucket()
        .openDownloadStream(update.evidence.fileId)
        .on('error', (err) => (res.headersSent ? res.destroy(err) : next(err)))
        .pipe(res);
    } catch (err) {
      next(err);
    }
  });

  // Edit the note on your own evidence (author only; anyone else, the lead included, gets 403, RC-07). The edit
  // time is stored and shown to the team, so a changed note is never silent (owner decision, Issue #24).
  router.patch('/:taskId/evidence/:updateId', auth, requireMember, loadTask, loadOwnEvidence, async (req, res, next) => {
    try {
      const note = req.body?.note;
      if (typeof note !== 'string' || note.trim().length > MAX_NOTE) {
        return res.status(400).json({ error: `The note can be up to ${MAX_NOTE} characters.` });
      }
      req.update.note = note;
      req.update.editedAt = new Date(); // server time (RC-07)
      await req.update.save();
      res.json({ note: req.update.note, editedAt: req.update.editedAt });
    } catch (err) {
      next(err);
    }
  });

  // Evidence is never deleted, not even by its author: the record must survive disputes (POLICY Section 5,
  // owner decision, Issue #24). Anyone else's request is refused by loadOwnEvidence; the author's is refused here.
  router.delete('/:taskId/evidence/:updateId', auth, requireMember, loadTask, loadOwnEvidence, (req, res) =>
    res.status(403).json({ error: "Evidence can't be deleted once it is submitted." }),
  );

  return router;
}

module.exports = { tasksRouter };
