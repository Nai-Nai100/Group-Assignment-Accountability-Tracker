const express = require('express');
const { requireAuth } = require('./auth');
const { requireMember, requireLead } = require('./access');
const Milestone = require('./models/Milestone');

// Mounted at /api/projects/:projectId/milestones (frame A8, US-12).
function milestonesRouter(jwtSecret) {
  const router = express.Router({ mergeParams: true });
  const auth = requireAuth(jwtSecret);

  // Every member of the project can list its milestones, in date order (RC-03).
  router.get('/', auth, requireMember, async (req, res, next) => {
    try {
      const milestones = await Milestone.find({ projectId: req.projectId }).sort({ dueDate: 1, title: 1 });
      res.json({ milestones: milestones.map((m) => m.toView()) });
    } catch (err) {
      next(err);
    }
  });

  // Only the team lead can add a milestone (RC-02).
  router.post('/', auth, requireMember, requireLead, async (req, res, next) => {
    try {
      const { title, dueDate } = req.body || {};
      const date = Milestone.parseDate(dueDate);
      if (typeof title !== 'string' || !title.trim() || title.trim().length > 100 || !date) {
        return res.status(400).json({ error: 'Give the milestone a name of up to 100 characters and a valid date.' });
      }
      const milestone = await Milestone.create({ projectId: req.projectId, title, dueDate: date });
      res.status(201).json({ milestone: milestone.toView() });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { milestonesRouter };
