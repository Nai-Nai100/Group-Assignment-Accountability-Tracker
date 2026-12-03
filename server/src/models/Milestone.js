const mongoose = require('mongoose');

// A dated checkpoint in a project (US-12). A project can have several; every task belongs to exactly one.
const milestoneSchema = new mongoose.Schema({
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
  title: { type: String, required: true, trim: true, maxlength: 100 },
  dueDate: { type: Date, required: true }, // a calendar date, stored as UTC midnight
});

// 'YYYY-MM-DD' that names a real calendar date → Date at UTC midnight; anything else → null.
milestoneSchema.statics.parseDate = function parseDate(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(value) ? date : null;
};

milestoneSchema.methods.toView = function toView() {
  return { id: this._id, title: this.title, dueDate: this.dueDate.toISOString().slice(0, 10) };
};

module.exports = mongoose.model('Milestone', milestoneSchema);
