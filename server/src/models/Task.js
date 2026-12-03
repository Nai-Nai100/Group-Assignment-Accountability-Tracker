const mongoose = require('mongoose');
const Milestone = require('./Milestone');

// Minimal task for #20: it enforces that every task belongs to exactly one milestone of its own project
// (US-12). milestoneId is a single id, so no milestone or a list of two both fail validation.
// Every task stores a reason (RC-05, ARCHITECTURE rule 8). Assignee, objectives, basis and status are added
// by the allocation Issue (TMP-13, #21).
const taskSchema = new mongoose.Schema({
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
  milestoneId: { type: mongoose.Schema.Types.ObjectId, ref: 'Milestone', required: true },
  reason: { type: String, required: true, trim: true },
});

taskSchema.pre('validate', async function sameProjectMilestone() {
  if (!this.projectId || !this.milestoneId) return; // `required` reports these
  if (!(await Milestone.exists({ _id: this.milestoneId, projectId: this.projectId }))) {
    this.invalidate('milestoneId', "The milestone must belong to the task's project.");
  }
});

module.exports = mongoose.model('Task', taskSchema);
