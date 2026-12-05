const express = require('express');
const { requireAuth } = require('./auth');
const { requireMember, requireLead } = require('./access');
const Milestone = require('./models/Milestone');
const Objective = require('./models/Objective');
const Profile = require('./models/Profile');
const Task = require('./models/Task');
const User = require('./models/User');
const { allocate, reasonText } = require('./allocation');

// Mounted at /api/projects/:projectId/allocation (US-11, TMP-13). Review, reassign and accept are TMP-14.
function allocationRouter(jwtSecret) {
  const router = express.Router({ mergeParams: true });
  const auth = requireAuth(jwtSecret);

  // Propose an allocation (lead only, RC-02). Reads only accepted objectives (RC-04), every member's profile
  // including the lead's (US-02) and the milestones. Stores the tasks as `proposed`, replacing an earlier
  // proposal; nothing becomes active here (RC-06).
  router.post('/', auth, requireMember, requireLead, async (req, res, next) => {
    try {
      const { projectId } = req;
      const today = new Date(new Date().toISOString().slice(0, 10)); // UTC midnight, as milestone dates are stored
      const [objectives, inputs, milestone, accepted] = await Promise.all([
        Objective.forAllocation(projectId),
        Profile.allocationInputs(projectId),
        Milestone.findOne({ projectId, dueDate: { $gte: today } }).sort({ dueDate: 1, title: 1 }).lean(),
        Task.exists({ projectId, status: 'active' }),
      ]);
      const refuse = (msg) => res.status(409).json({ error: msg });
      if (accepted) return refuse('An allocation has already been accepted for this project.');
      if (!objectives.length) return refuse('Accept the learning objectives first.');
      if (!milestone) return refuse('Add a milestone with a date of today or later first.');

      const users = await User.find({ _id: { $in: inputs.map((m) => m.userId) } }, 'name').lean();
      const members = inputs.map((m) => ({ ...m, name: users.find((u) => u._id.equals(m.userId))?.name || 'A member' }));
      const picks = allocate(objectives.map((o) => ({ id: o._id, text: o.text })), members);
      const docs = picks.map((p) => ({
        projectId,
        milestoneId: milestone._id,
        assigneeId: p.member.userId,
        objectiveIds: [p.objective.id],
        basis: p.basis,
        status: 'proposed',
        reason: reasonText(p),
      }));

      // Create the new proposal first, then remove the older one, so a failed insert never loses a proposal.
      const created = await Task.insertMany(docs);
      await Task.deleteMany({ projectId, status: 'proposed', _id: { $nin: created.map((t) => t._id) } });
      res.status(201).json({ tasks: created.map((t) => t.toView()) });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { allocationRouter };
