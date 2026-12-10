const mongoose = require('mongoose');
const Milestone = require('./Milestone');

const BASES = ['strength', 'learning'];
const STATUSES = ['proposed', 'active'];
const PROGRESS = ['not_started', 'in_progress', 'complete'];

// A task belongs to exactly one milestone of its own project (US-12); milestoneId is a single id, so no
// milestone or a list of two both fail validation. Every task stores a reason (RC-05, ARCHITECTURE rule 8).
// Allocation (#21) creates tasks as `proposed`; nothing is `active` until the lead accepts (RC-06, TMP-14).
const taskSchema = new mongoose.Schema({
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
  milestoneId: { type: mongoose.Schema.Types.ObjectId, ref: 'Milestone', required: true },
  assigneeId: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  objectiveIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'Objective' }], default: [] },
  basis: { type: String, enum: BASES },
  status: { type: String, enum: STATUSES, default: 'proposed', required: true },
  reason: { type: String, required: true, trim: true },
  reassigned: { type: Boolean, default: false }, // the lead changed the proposed assignee (TMP-14)
  // The assignee's own progress on an accepted task (US-04, TMP-16). Each change is also a ProgressUpdate.
  progress: { type: String, enum: PROGRESS, default: 'not_started', required: true },
});

taskSchema.pre('validate', async function sameProjectMilestone() {
  if (!this.projectId || !this.milestoneId) return; // `required` reports these
  if (!(await Milestone.exists({ _id: this.milestoneId, projectId: this.projectId }))) {
    this.invalidate('milestoneId', "The milestone must belong to the task's project.");
  }
});

taskSchema.methods.toView = function toView() {
  const { _id, milestoneId, assigneeId, objectiveIds, basis, status, reason, reassigned } = this;
  return { id: _id, milestoneId, assigneeId, objectiveIds, basis, status, reason, reassigned };
};

module.exports = mongoose.model('Task', taskSchema);
module.exports.BASES = BASES;
module.exports.STATUSES = STATUSES;
module.exports.PROGRESS = PROGRESS;
