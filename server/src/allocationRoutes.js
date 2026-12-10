const mongoose = require('mongoose');
const express = require('express');
const { requireAuth } = require('./auth');
const { requireMember, requireLead } = require('./access');
const Membership = require('./models/Membership');
const Milestone = require('./models/Milestone');
const Objective = require('./models/Objective');
const Profile = require('./models/Profile');
const Task = require('./models/Task');
const User = require('./models/User');
const { allocate, reasonText, reassignment } = require('./allocation');

// Mounted at /api/projects/:projectId/allocation (US-11): propose (TMP-13); review, reassign and accept (TMP-14).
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

  // Review the proposal or the accepted allocation (lead only, US-11). Every lookup is scoped to req.projectId
  // (RC-03). status: 'none' | 'proposed' | 'accepted'; members in join order for the reassign choice.
  router.get('/', auth, requireMember, requireLead, async (req, res, next) => {
    try {
      const { projectId } = req;
      const [tasks, memberships] = await Promise.all([
        Task.find({ projectId }).sort({ _id: 1 }),
        Membership.find({ projectId }).sort({ _id: 1 }).lean(),
      ]);
      const [objectives, milestones, users] = await Promise.all([
        Objective.find({ projectId, _id: { $in: tasks.flatMap((t) => t.objectiveIds) } }, 'text').lean(),
        Milestone.find({ projectId, _id: { $in: tasks.map((t) => t.milestoneId) } }, 'title dueDate').lean(),
        User.find({ _id: { $in: memberships.map((m) => m.userId) } }, 'name').lean(),
      ]);
      const find = (list, id) => list.find((x) => x._id.equals(id));
      const status = !tasks.length ? 'none' : tasks.some((t) => t.status === 'active') ? 'accepted' : 'proposed';
      res.json({
        status,
        members: memberships.map((m) => ({ id: m.userId, name: find(users, m.userId)?.name || 'A member' })),
        tasks: tasks.map((t) => {
          const milestone = find(milestones, t.milestoneId);
          return {
            ...t.toView(),
            objective: t.objectiveIds.map((id) => find(objectives, id)?.text).filter(Boolean).join('; '),
            milestone: milestone && { title: milestone.title, dueDate: milestone.dueDate },
          };
        }),
      });
    } catch (err) {
      next(err);
    }
  });

  // Reassign one proposed task (lead only, RC-06). The new assignee must be on this project; the stored basis
  // and reason are recomputed for them (RC-05). An accepted task can't be reassigned here.
  router.patch('/tasks/:taskId', auth, requireMember, requireLead, async (req, res, next) => {
    try {
      const { projectId } = req;
      const { taskId } = req.params;
      const assigneeId = req.body?.assigneeId;
      if (!mongoose.isValidObjectId(taskId)) return res.status(404).json({ error: 'Task not found.' });
      if (typeof assigneeId !== 'string' || !mongoose.isValidObjectId(assigneeId)) {
        return res.status(400).json({ error: 'Choose a team member.' });
      }
      const [task, membership, profile, user] = await Promise.all([
        Task.findOne({ _id: taskId, projectId }).lean(),
        Membership.exists({ projectId, userId: assigneeId }),
        Profile.findOne({ projectId, userId: assigneeId }).lean(),
        User.findById(assigneeId, 'name').lean(),
      ]);
      if (!task) return res.status(404).json({ error: 'Task not found.' });
      if (task.status !== 'proposed') return res.status(409).json({ error: 'This allocation has already been accepted.' });
      if (!membership) return res.status(400).json({ error: 'Choose a member of this project.' });

      const objective = await Objective.findOne({ _id: task.objectiveIds[0], projectId }, 'text').lean();
      const member = {
        name: user?.name || 'A member',
        strengths: profile?.strengths || [],
        wantToPractice: profile?.wantToPractice || [],
      };
      const { basis, reason } = reassignment({ text: objective?.text || 'this task' }, member);
      // The status filter makes this a no-op if the lead accepted in the meantime.
      const updated = await Task.findOneAndUpdate(
        { _id: taskId, projectId, status: 'proposed' },
        { assigneeId, basis, reason, reassigned: true },
        { new: true },
      );
      if (!updated) return res.status(409).json({ error: 'This allocation has already been accepted.' });
      res.json({ task: updated.toView() });
    } catch (err) {
      next(err);
    }
  });

  // Accept the proposal (lead only, RC-06, DD-03): only this explicit call makes tasks active.
  router.post('/accept', auth, requireMember, requireLead, async (req, res, next) => {
    try {
      const { modifiedCount } = await Task.updateMany(
        { projectId: req.projectId, status: 'proposed' },
        { status: 'active' },
      );
      if (!modifiedCount) return res.status(409).json({ error: 'There is no proposed allocation to accept.' });
      res.json({ accepted: modifiedCount });
    } catch (err) {
      next(err);
    }
  });

  return router;
}

module.exports = { allocationRouter };
