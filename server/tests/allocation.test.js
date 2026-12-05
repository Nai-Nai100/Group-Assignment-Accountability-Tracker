const { allocate, matchSkill, reasonText } = require('../src/allocation');

// Issue #21 (TMP-13). The OQ-02/OQ-03 rule recorded in ARCHITECTURE.md Section 8. Expectations are hand-computed.

const objs = (...texts) => texts.map((text, i) => ({ id: `o${i}`, text }));
const member = (name, { strengths = [], wantToPractice = [] } = {}) => ({ userId: name, name, strengths, wantToPractice });
const who = (picks) => picks.map((p) => p.member.name);
const counts = (picks, members) => members.map((m) => picks.filter((p) => p.member === m).length);

describe('matchSkill: keyword match', () => {
  test('is case-insensitive', () => {
    expect(matchSkill(['react'], 'Build a REACT front end')).toBe('react');
  });

  test('matches a whole multi-word phrase', () => {
    expect(matchSkill(['REST API'], 'Write unit tests for a REST API')).toBe('REST API');
    expect(matchSkill(['REST API design'], 'Write unit tests for a REST API')).toBeUndefined();
  });

  test('needs word boundaries', () => {
    expect(matchSkill(['React'], 'Use Reactive streams')).toBeUndefined();
    expect(matchSkill(['Testing'], 'Write unit tests for a REST API')).toBeUndefined();
  });
});

describe('allocate: preference', () => {
  test('a learner beats a strength holder', () => {
    const [a, b] = [member('A', { strengths: ['React'] }), member('B', { wantToPractice: ['React'] })];
    const [pick] = allocate(objs('Build a React app'), [a, b]);
    expect(pick).toMatchObject({ member: b, basis: 'learning', skill: 'React' });
  });

  test('a strength is used when nobody wants to learn it', () => {
    const [a, b] = [member('A', { strengths: ['React'] }), member('B')];
    const [pick] = allocate(objs('Build a React app'), [b, a]);
    expect(pick).toMatchObject({ member: a, basis: 'strength', skill: 'React' });
  });

  test('no match gives basis learning to the member with the fewest tasks', () => {
    // T=4, N=2 (shares 2/2). k=1 starts its turn at B, but B already has a task, so A (fewest) gets it.
    const [a, b] = [member('A'), member('B', { strengths: ['React'] })];
    const picks = allocate(objs('Build a React app', 'Present a demo', 'x', 'y'), [a, b]);
    expect(picks[1]).toMatchObject({ member: a, basis: 'learning', skill: undefined });
  });
});

describe('allocate: equal shares', () => {
  test('T=5, N=3 gives 2/2/1', () => {
    const team = [member('A'), member('B'), member('C')];
    expect(counts(allocate(objs('a', 'b', 'c', 'd', 'e'), team), team)).toEqual([2, 2, 1]);
  });

  test('T=2, N=4 gives two members 1 and the others 0', () => {
    const team = [member('A'), member('B'), member('C'), member('D')];
    expect(counts(allocate(objs('a', 'b'), team), team)).toEqual([1, 1, 0, 0]);
  });

  test('a full member is skipped even when preferred', () => {
    // T=3, N=2: shares 2/1. A wants React for all three; A is full after two.
    const [a, b] = [member('A', { wantToPractice: ['React'] }), member('B')];
    const picks = allocate(objs('React one', 'React two', 'React three'), [a, b]);
    expect(who(picks)).toEqual(['A', 'A', 'B']);
    expect(picks[2]).toMatchObject({ basis: 'learning', skill: undefined });
  });
});

describe('fallback reason when matching members are full', () => {
  test('says the matching members had their full share', () => {
    // T=3, N=2: shares 2/1. A takes two React tasks as a learner, then is full; B gets the third.
    const [a, b] = [member('A', { wantToPractice: ['React'] }), member('B')];
    const picks = allocate(objs('Build React page', 'Style React page', 'Test React page'), [a, b]);
    expect(who(picks)).toEqual(['A', 'A', 'B']);
    for (const p of picks.slice(0, 2)) {
      expect(p).toMatchObject({ basis: 'learning', skill: 'React' });
      expect(reasonText(p)).toContain('wants to practice "React"');
    }
    expect(picks[2]).toMatchObject({ basis: 'learning', skill: undefined, sharesFull: true });
    expect(reasonText(picks[2])).toContain('full share');
    expect(reasonText(picks[2])).not.toContain('no one on the team');
  });

  test('keeps "no one on the team" when nobody matched', () => {
    const [pick] = allocate(objs('Present a demo'), [member('A', { wantToPractice: ['React'] }), member('B')]);
    expect(pick.sharesFull).toBe(false);
    expect(reasonText(pick)).toContain('no one on the team listed a matching skill');
  });
});

describe('allocate: OQ-03 ties', () => {
  test('the turn for objective k starts at k mod N in join order', () => {
    // T=6, N=3 (shares 2 each). k=2: B and C tied at 0 tasks; start = 2 mod 3 = 2, so C (not B).
    const team = [member('A', { wantToPractice: ['React'] }), member('B', { wantToPractice: ['Java'] }), member('C', { wantToPractice: ['Java'] })];
    const picks = allocate(objs('React one', 'React two', 'Java app', 'p', 'q', 'r'), team);
    expect(who(picks).slice(0, 3)).toEqual(['A', 'A', 'C']);
  });

  test('the turn wraps round to the start of the join order', () => {
    // T=6, N=3. k=0 -> A, k=1 -> B (fewest, start 1). k=2: learners A and B tied at 1; start 2 has none, wraps to A.
    const team = [member('A', { wantToPractice: ['React'] }), member('B', { wantToPractice: ['React'] }), member('C')];
    const picks = allocate(objs('demo', 'demo', 'React app', 'p', 'q', 'r'), team);
    expect(who(picks).slice(0, 3)).toEqual(['A', 'B', 'A']);
  });
});

describe('reasonText', () => {
  const objective = { text: 'Build a React front end' };
  test('names the objective and "strength"', () => {
    const text = reasonText({ objective, member: member('Priya'), basis: 'strength', skill: 'React' });
    expect(text).toContain('"Build a React front end"');
    expect(text).toContain('strength');
  });

  test('names the objective and "learning opportunity", with or without a skill', () => {
    for (const skill of ['React', undefined]) {
      const text = reasonText({ objective, member: member('Lena'), basis: 'learning', skill });
      expect(text).toContain('"Build a React front end"');
      expect(text).toContain('learning opportunity');
    }
  });
});

test('sample team matches the hand-computed proposal', () => {
  const team = [
    member('Priya', { strengths: ['React'] }),
    member('Lena', { wantToPractice: ['REST API', 'React'] }),
    member('Omar', { strengths: ['relational schema'] }),
  ];
  const picks = allocate(
    objs('Design a relational schema', 'Write unit tests for a REST API', 'Build a React front end', 'Present a live demo', 'Explain caching'),
    team,
  );
  expect(picks.map((p) => [p.member.name, p.basis])).toEqual([
    ['Omar', 'strength'],
    ['Lena', 'learning'],
    ['Lena', 'learning'], // contested: Priya has React as a strength, Lena wants to learn it
    ['Priya', 'learning'],
    ['Omar', 'learning'],
  ]);
});
