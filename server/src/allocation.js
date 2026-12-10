// Allocation rule: OQ-02 and OQ-03 as decided by the human owner (Issue #21, ARCHITECTURE.md Section 8).
// Do not change the rule here without a recorded human decision.
//
// - One task per accepted objective, processed in list order.
// - A skill matches an objective when the whole skill phrase appears in the objective text (case-insensitive,
//   on word boundaries).
// - Preference: a member who wants to practice a matching skill (basis "learning"), else a member with a
//   matching strength ("strength"), else anyone ("learning": nobody has it as a strength).
// - Equal shares: with T tasks and N members, everyone gets floor(T/N) or ceil(T/N) tasks and exactly T mod N
//   members get ceil(T/N). A member whose share is full is skipped.
// - Ties (OQ-03): fewest tasks so far; then turns: for objective k, the first tied member at or after position
//   k mod N in join order, wrapping round.

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// The first skill of `skills` that appears in `text` as a whole phrase, or undefined.
function matchSkill(skills, text) {
  return skills.find((skill) => {
    const words = skill.trim().split(/\s+/).map(escape).join('\\s+');
    return words && new RegExp(`(^|[^\\p{L}\\p{N}])${words}(?=$|[^\\p{L}\\p{N}])`, 'iu').test(text);
  });
}

// objectives: [{ id, text }] in accepted order. members: [{ userId, name, strengths, wantToPractice }] in join
// order. Returns [{ objective, member, basis, skill, sharesFull }], one per objective. skill is undefined when
// the chosen member matched nothing; sharesFull is then true if some member did match but their share was full.
function allocate(objectives, members) {
  const n = members.length;
  if (!n) return [];
  const t = objectives.length;
  const base = Math.floor(t / n);
  let extras = t % n; // how many members may still take base + 1
  const counts = new Array(n).fill(0);

  return objectives.map((objective, k) => {
    const open = members.map((_, i) => i).filter((i) => counts[i] < base || (counts[i] === base && extras > 0));
    const tiers = [
      { basis: 'learning', skill: (m) => matchSkill(m.wantToPractice, objective.text) },
      { basis: 'strength', skill: (m) => matchSkill(m.strengths, objective.text) },
      { basis: 'learning', skill: () => undefined, all: true },
    ];
    for (const tier of tiers) {
      const fits = open.filter((i) => tier.all || tier.skill(members[i]));
      if (!fits.length) continue;
      const fewest = Math.min(...fits.map((i) => counts[i]));
      const tied = fits.filter((i) => counts[i] === fewest);
      const start = k % n;
      const chosen = tied.find((i) => i >= start) ?? tied[0];
      if (counts[chosen] === base) extras -= 1;
      counts[chosen] += 1;
      const skill = tier.skill(members[chosen]);
      const matched = (m) => matchSkill(m.wantToPractice, objective.text) || matchSkill(m.strengths, objective.text);
      return { objective, member: members[chosen], basis: tier.basis, skill, sharesFull: !skill && members.some(matched) };
    }
    throw new Error('allocate: no open member'); // unreachable: shares always add up to t
  });
}

// The stored, human-readable reason (RC-05): names the objective and the strength/learning basis.
// `reassigned` marks the lead's choice (TMP-14), which may match none of the member's listed skills.
function reasonText({ objective, member, basis, skill, sharesFull, reassigned }) {
  const why =
    basis === 'strength'
      ? `as a strength: ${member.name} lists "${skill}" as a strength`
      : skill
        ? `as a learning opportunity: ${member.name} wants to practice "${skill}"`
        : reassigned
          ? `as a learning opportunity: ${member.name} has not listed a matching skill`
          : sharesFull
            ? `as a learning opportunity: the members who listed a matching skill already had their full share of tasks, so it went to a member with the fewest tasks`
            : `as a learning opportunity: no one on the team listed a matching skill, so it went to a member with the fewest tasks`;
  const who = reassigned ? `Reassigned by the team lead to ${member.name}` : `Assigned to ${member.name}`;
  return `Covers the objective "${objective.text}". ${who} ${why}.`;
}

// Basis and reason when the lead hands a task to `member` (TMP-14): the same preference order as allocate().
function reassignment(objective, member) {
  const practice = matchSkill(member.wantToPractice, objective.text);
  const strength = !practice && matchSkill(member.strengths, objective.text);
  const basis = strength ? 'strength' : 'learning';
  const skill = practice || strength || undefined;
  return { basis, reason: reasonText({ objective, member, basis, skill, reassigned: true }) };
}

module.exports = { allocate, matchSkill, reasonText, reassignment };
