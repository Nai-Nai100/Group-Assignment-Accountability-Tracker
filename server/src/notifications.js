const express = require('express');
const mongoose = require('mongoose');
const { requireAuth } = require('./auth');
const Notification = require('./models/Notification');
const Membership = require('./models/Membership');
const Milestone = require('./models/Milestone');
const Objective = require('./models/Objective');
const Task = require('./models/Task');

const DAY = 24 * 60 * 60 * 1000;
const DAYS_AHEAD = 3;
const RUN_AT_UTC_HOUR = 6;

// The daily deadline job (US-05, RC-11). Milestone dates are stored as UTC midnight, so "three days ahead" is
// UTC midnight today + 3 days. Every member with an accepted, incomplete task on such a milestone gets one
// in-app notification per task; the unique index makes a second run on the same day a no-op.
async function runDeadlineJob(now = new Date()) {
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
  const milestones = await Milestone.find({ dueDate: new Date(today + DAYS_AHEAD * DAY) }, '_id').lean();
  const tasks = await Task.find({
    milestoneId: { $in: milestones.map((m) => m._id) },
    status: 'active',
    progress: { $ne: 'complete' },
    assigneeId: { $ne: null },
  }).lean();
  let created = 0;
  for (const t of tasks) {
    if (!(await Membership.exists({ userId: t.assigneeId, projectId: t.projectId }))) continue;
    const key = { userId: t.assigneeId, taskId: t._id, milestoneId: t.milestoneId };
    const res = await Notification.updateOne(
      key,
      { $setOnInsert: { ...key, projectId: t.projectId, createdAt: new Date() } },
      { upsert: true },
    );
    created += res.upsertedCount;
  }
  return created;
}

// Runs the job once at startup, then every day at 06:00 UTC, inside the server process: no client request can
// start it, and no scheduler dependency is needed (owner decision, Issue #28). Returns a stop function.
function scheduleDeadlineJob({ log = console } = {}) {
  let timer;
  const run = () =>
    runDeadlineJob().then(
      (n) => log.log(`Deadline job: ${n} notification(s) created.`),
      (err) => log.error(`Deadline job failed: ${err.message}`),
    );
  const next = () => {
    const now = Date.now();
    const at = new Date(now);
    at.setUTCHours(RUN_AT_UTC_HOUR, 0, 0, 0);
    const wait = at.getTime() > now ? at.getTime() - now : at.getTime() + DAY - now;
    timer = setTimeout(() => run().finally(next), wait);
    timer.unref?.();
  };
  run();
  next();
  return () => clearTimeout(timer);
}

// GET /api/notifications: the signed-in user's own notifications, newest first (frame C1).
// PATCH /api/notifications/:id/read: marks one of the user's own notifications read.
// There is deliberately no route that runs the job (RC-11).
function notificationsRouter(jwtSecret) {
  const router = express.Router();
  const auth = requireAuth(jwtSecret);

  router.get('/', auth, async (req, res, next) => {
    try {
      const list = await Notification.find({ userId: req.userId }).sort({ createdAt: -1, _id: -1 }).limit(50).lean();
      const memberships = await Membership.find(
        { userId: req.userId, projectId: { $in: list.map((n) => n.projectId) } },
        'projectId',
      ).lean();
      // Read tasks and milestones only from projects the user still belongs to.
      const projectId = { $in: memberships.map((m) => m.projectId) };
      const [tasks, milestones] = await Promise.all([
        Task.find({ _id: { $in: list.map((n) => n.taskId) }, projectId }, 'objectiveIds').lean(),
        Milestone.find({ _id: { $in: list.map((n) => n.milestoneId) }, projectId }, 'title dueDate').lean(),
      ]);
      const objectives = await Objective.find({ _id: { $in: tasks.flatMap((t) => t.objectiveIds) } }, 'text').lean();
      const byId = (items, id) => items.find((x) => x._id.equals(id));
      const notifications = list
        .filter((n) => memberships.some((m) => m.projectId.equals(n.projectId)))
        .map((n) => ({ n, task: byId(tasks, n.taskId), milestone: byId(milestones, n.milestoneId) }))
        .filter(({ task, milestone }) => task && milestone)
        .map(({ n, task, milestone }) => ({
          id: n._id,
          projectId: n.projectId,
          taskId: n.taskId,
          task: task.objectiveIds.map((id) => byId(objectives, id)?.text).filter(Boolean).join('; '),
          milestone: { title: milestone.title, dueDate: milestone.dueDate.toISOString().slice(0, 10) },
          createdAt: n.createdAt,
          read: Boolean(n.readAt),
        }));
      res.json({ notifications });
    } catch (err) {
      next(err);
    }
  });

  router.patch('/:id/read', auth, async (req, res, next) => {
    try {
      if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ error: 'Notification not found.' });
      // Scoped to the caller, so another user's notification is 404 whether or not it exists.
      const n = await Notification.findOne({ _id: req.params.id, userId: req.userId });
      if (!n) return res.status(404).json({ error: 'Notification not found.' });
      if (!n.readAt) await Notification.updateOne({ _id: n._id }, { readAt: new Date() });
      res.status(204).end();
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { runDeadlineJob, scheduleDeadlineJob, notificationsRouter, DAYS_AHEAD };
