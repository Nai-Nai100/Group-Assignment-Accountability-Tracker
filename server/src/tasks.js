const express = require('express');
const { requireAuth } = require('./auth');
const { requireMember } = require('./access');
const Milestone = require('./models/Milestone');
const Objective = require('./models/Objective');
const Task = require('./models/Task');

// Mounted at /api/projects/:projectId/tasks (frames B6, D5, US-03).
function tasksRouter(jwtSecret) {
  const router = express.Router({ mergeParams: true });

  // The caller's own tasks on this project (RC-03). Only accepted (`active`) tasks count: a proposal is never
  // shown to members (RC-06). `accepted` tells the client which empty message to show.
  router.get('/mine', requireAuth(jwtSecret), requireMember, async (req, res, next) => {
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
      const find = (list, id) => list.find((x) => x._id.equals(id));
      res.json({
        accepted: Boolean(accepted),
        tasks: tasks.map((t) => {
          const milestone = find(milestones, t.milestoneId);
          return {
            id: t._id,
            status: t.status,
            reason: t.reason,
            objective: t.objectiveIds.map((id) => find(objectives, id)?.text).filter(Boolean).join('; '),
            milestone: milestone && { title: milestone.title, dueDate: milestone.dueDate },
          };
        }),
      });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { tasksRouter };
