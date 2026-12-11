const mongoose = require('mongoose');

// An in-app deadline reminder (US-05, frames C1/C2). OQ-04 decided: in-app only, no email (Issue #28).
// Only the daily server job creates these (RC-11); createdAt is the server's time.
const notificationSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true },
  taskId: { type: mongoose.Schema.Types.ObjectId, ref: 'Task', required: true },
  milestoneId: { type: mongoose.Schema.Types.ObjectId, ref: 'Milestone', required: true },
  createdAt: { type: Date, required: true },
  readAt: { type: Date, default: null },
});

// One reminder per member, task and milestone, so running the job twice never notifies twice.
notificationSchema.index({ userId: 1, taskId: 1, milestoneId: 1 }, { unique: true });
notificationSchema.index({ userId: 1, createdAt: -1 });

module.exports = mongoose.model('Notification', notificationSchema);
