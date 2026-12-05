const mongoose = require('mongoose');

const STATUSES = ['draft', 'accepted'];

// A learning objective of a project. Extraction creates `draft` (unreviewed) objectives; only the team lead's
// review makes one `accepted` (frame A7, #19). Drafts never reach allocation (RC-04, ARCHITECTURE rule 7).
const objectiveSchema = new mongoose.Schema({
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
  text: { type: String, required: true, trim: true, maxlength: 300 },
  status: { type: String, enum: STATUSES, default: 'draft', required: true },
  // Server time. Also the list order: accepting a reviewed list (#19) rewrites it to the lead's order.
  createdAt: { type: Date, default: Date.now },
});

// The only way allocation (TMP-13) may read objectives: accepted ones of the given project.
// Callers pass the req.projectId set by requireMember, never a raw request value (RC-03).
objectiveSchema.statics.forAllocation = function forAllocation(projectId) {
  return this.find({ projectId, status: 'accepted' }).sort({ createdAt: 1, _id: 1 }).lean();
};

objectiveSchema.methods.toView = function toView() {
  return { id: this._id, text: this.text, status: this.status };
};

module.exports = mongoose.model('Objective', objectiveSchema);
module.exports.STATUSES = STATUSES;
