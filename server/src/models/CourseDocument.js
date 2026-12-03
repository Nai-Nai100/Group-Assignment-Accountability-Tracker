const mongoose = require('mongoose');

const KINDS = ['assignment', 'syllabus'];
const TYPES = ['application/pdf', 'text/plain'];
const MAX_BYTES = 20 * 1024 * 1024; // OQ-05 decision, Issue #17

// Metadata and a reference for one course document (US-09). The bytes are in GridFS (OQ-05), in the
// `courseDocuments` bucket. One assignment prompt and one syllabus per project; uploading again replaces it.
const courseDocumentSchema = new mongoose.Schema({
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true },
  kind: { type: String, enum: KINDS, required: true },
  fileId: { type: mongoose.Schema.Types.ObjectId, required: true }, // the GridFS file (storageRef)
  name: { type: String, required: true, trim: true, maxlength: 200 },
  contentType: { type: String, enum: TYPES, required: true },
  size: { type: Number, required: true, min: 1, max: MAX_BYTES },
  uploadedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  uploadedAt: { type: Date, required: true }, // set by the server
});

courseDocumentSchema.index({ projectId: 1, kind: 1 }, { unique: true });

courseDocumentSchema.statics.bucket = () =>
  new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'courseDocuments' });

// This document's bytes, read from GridFS into memory (at most 20 MB).
courseDocumentSchema.methods.readBytes = function readBytes() {
  return new Promise((resolve, reject) => {
    const chunks = [];
    this.constructor
      .bucket()
      .openDownloadStream(this.fileId)
      .on('data', (c) => chunks.push(c))
      .on('error', reject)
      .on('end', () => resolve(Buffer.concat(chunks)));
  });
};

// Does the content match its declared type? A PDF starts with "%PDF-"; plain text is UTF-8 with no NUL bytes.
courseDocumentSchema.statics.contentMatches = function contentMatches(buffer, type) {
  if (type === 'application/pdf') return buffer.subarray(0, 5).toString('latin1') === '%PDF-';
  if (buffer.includes(0)) return false;
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(buffer);
    return true;
  } catch {
    return false;
  }
};

courseDocumentSchema.methods.toView = function toView() {
  const { kind, name, contentType, size, uploadedAt } = this;
  return { kind, name, contentType, size, uploadedAt };
};

module.exports = mongoose.model('CourseDocument', courseDocumentSchema);
Object.assign(module.exports, { KINDS, TYPES, MAX_BYTES });
