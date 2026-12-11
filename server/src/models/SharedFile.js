const mongoose = require('mongoose');

const MAX_BYTES = 20 * 1024 * 1024; // owner decision, Issue #27

// A file in the project's shared file space (US-07, frame D3), filed under one milestone of the same project.
// The bytes are in the GridFS `sharedFiles` bucket (OQ-05). Uploader and time are set by the server. Shared
// files are never deleted (owner decision, Issue #27).
const sharedFileSchema = new mongoose.Schema({
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
  milestoneId: { type: mongoose.Schema.Types.ObjectId, ref: 'Milestone', required: true },
  fileId: { type: mongoose.Schema.Types.ObjectId, required: true },
  name: { type: String, required: true, trim: true, maxlength: 200 },
  size: { type: Number, required: true, min: 1, max: MAX_BYTES },
  uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  uploadedAt: { type: Date, required: true },
});

sharedFileSchema.statics.bucket = () =>
  new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'sharedFiles' });

module.exports = mongoose.model('SharedFile', sharedFileSchema);
module.exports.MAX_BYTES = MAX_BYTES;
