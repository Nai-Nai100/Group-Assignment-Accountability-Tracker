const mongoose = require('mongoose');
const { PROGRESS } = require('./Task');

const MAX_BYTES = 20 * 1024 * 1024; // same limit as course documents (OQ-05)
const MAX_NOTE = 280;
const MAX_LINK = 2000;

// One progress record on a task (US-04, RC-07, ARCHITECTURE `progressUpdates`): either a status change or a
// piece of evidence (a link, or a file whose bytes are in the GridFS `evidence` bucket, OQ-05). The author and
// createdAt are always set by the server. Evidence is never deleted; only its author may edit its note, which
// records editedAt (owner decision, Issue #24).
const progressUpdateSchema = new mongoose.Schema({
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
  taskId: { type: mongoose.Schema.Types.ObjectId, ref: 'Task', required: true, index: true },
  authorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  progress: { type: String, enum: PROGRESS }, // set for a status change
  evidence: {
    kind: { type: String, enum: ['link', 'file'] },
    url: { type: String, maxlength: MAX_LINK },
    fileId: mongoose.Schema.Types.ObjectId,
    name: { type: String, maxlength: 200 },
    size: { type: Number, max: MAX_BYTES },
  },
  note: { type: String, trim: true, maxlength: MAX_NOTE, default: '' },
  createdAt: { type: Date, required: true }, // server time (RC-07)
  editedAt: Date, // server time of the author's last note edit; shown to the team
});

// An http(s) link of at most 2000 characters, or null. Anything else (javascript:, data:, …) is refused.
progressUpdateSchema.statics.parseLink = function parseLink(value) {
  if (typeof value !== 'string') return null;
  const text = value.trim();
  if (!text || text.length > MAX_LINK) return null;
  try {
    const url = new URL(text);
    return ['http:', 'https:'].includes(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
};

progressUpdateSchema.statics.bucket = () =>
  new mongoose.mongo.GridFSBucket(mongoose.connection.db, { bucketName: 'evidence' });

// `users` is a list of { _id, name } for the authors.
progressUpdateSchema.methods.toView = function toView(users, callerId) {
  const { _id, authorId, progress, evidence, note, createdAt, editedAt } = this;
  const author = users.find((u) => u._id.equals(authorId));
  let ev = null;
  if (evidence?.kind === 'link') ev = { kind: 'link', url: evidence.url };
  if (evidence?.kind === 'file') ev = { kind: 'file', name: evidence.name, size: evidence.size };
  return {
    id: _id,
    author: { id: authorId, name: author?.name || 'A member' },
    mine: authorId.equals(callerId),
    progress: progress || null,
    evidence: ev,
    note,
    createdAt,
    editedAt: editedAt || null,
  };
};

module.exports = mongoose.model('ProgressUpdate', progressUpdateSchema);
Object.assign(module.exports, { MAX_BYTES, MAX_NOTE });
