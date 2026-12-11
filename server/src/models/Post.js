const mongoose = require('mongoose');

const MAX_TITLE = 120;
const MAX_BODY = 4000;

// A discussion-board post or a reply (US-06, ARCHITECTURE `posts`). A top-level post has a title and no
// parentId; a reply has a parentId (a top-level post of the same project) and no title, so threads are one level
// deep. authorId and createdAt are always set by the server (RC-07).
const postSchema = new mongoose.Schema({
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true, index: true },
  authorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  parentId: { type: mongoose.Schema.Types.ObjectId, ref: 'Post', default: null },
  title: { type: String, trim: true, maxlength: MAX_TITLE },
  body: { type: String, required: true, trim: true, maxlength: MAX_BODY },
  createdAt: { type: Date, required: true },
});

postSchema.pre('validate', function titleOnTopLevel() {
  if (!this.parentId && !this.title) this.invalidate('title', 'A post needs a title.');
  if (this.parentId && this.title) this.invalidate('title', 'A reply has no title.');
});

module.exports = mongoose.model('Post', postSchema);
Object.assign(module.exports, { MAX_TITLE, MAX_BODY });
