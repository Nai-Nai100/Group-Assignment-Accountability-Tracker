const mongoose = require('mongoose');
const Membership = require('./Membership');

const MAX_SKILLS = 20;
const MAX_LENGTH = 50;

// One skill profile per user per project (US-02). The team lead has one like everyone else (DD-05).
const profileSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  projectId: { type: mongoose.Schema.Types.ObjectId, ref: 'Project', required: true },
  strengths: { type: [String], default: [] },
  wantToPractice: { type: [String], default: [] },
});

profileSchema.index({ userId: 1, projectId: 1 }, { unique: true });

// Cleans { strengths, wantToPractice } from a request. Returns null if either list is invalid: not an array of
// non-empty strings, too long, or a skill repeated in or across the lists (a skill sits in only one list).
profileSchema.statics.clean = function clean(body) {
  const lists = {};
  const seen = new Set();
  for (const key of ['strengths', 'wantToPractice']) {
    const list = body?.[key];
    if (!Array.isArray(list) || list.length > MAX_SKILLS) return null;
    lists[key] = [];
    for (const item of list) {
      const skill = typeof item === 'string' ? item.trim() : '';
      if (!skill || skill.length > MAX_LENGTH || seen.has(skill.toLowerCase())) return null;
      seen.add(skill.toLowerCase());
      lists[key].push(skill);
    }
  }
  return lists;
};

// Allocation input (US-02, TMP-13): both lists for every current member of the project, the lead included.
// In join order (Membership _id). A member who hasn't saved a profile yet has two empty lists. No access check here: callers pass only the
// req.projectId set by requireMember (and requireLead for allocation), never a raw request value (RC-03).
profileSchema.statics.allocationInputs = async function allocationInputs(projectId) {
  const [members, profiles] = await Promise.all([
    Membership.find({ projectId }).sort({ _id: 1 }).lean(),
    this.find({ projectId }).lean(),
  ]);
  return members.map(({ userId, role }) => {
    const p = profiles.find((x) => x.userId.equals(userId));
    return { userId, role, strengths: p ? p.strengths : [], wantToPractice: p ? p.wantToPractice : [] };
  });
};

module.exports = mongoose.model('Profile', profileSchema);
module.exports.MAX_SKILLS = MAX_SKILLS;
module.exports.MAX_LENGTH = MAX_LENGTH;
