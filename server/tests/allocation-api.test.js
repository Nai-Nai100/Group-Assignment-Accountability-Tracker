const mongoose = require('mongoose');
const request = require('supertest');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('../src/app');
const User = require('../src/models/User');
const Project = require('../src/models/Project');
const Membership = require('../src/models/Membership');
const Milestone = require('../src/models/Milestone');
const Objective = require('../src/models/Objective');
const Profile = require('../src/models/Profile');
const Task = require('../src/models/Task');

// Issue #21 (TMP-13): POST /api/projects/:projectId/allocation. Rule: ARCHITECTURE.md Section 8 (OQ-02, OQ-03).
jest.setTimeout(120000);

const SECRET = 'test-only-jwt-secret';
const app = createApp({ jwtSecret: SECRET });

const OBJECTIVES = [
  'Design a relational schema',
  'Write unit tests for a REST API',
  'Build a React front end',
  'Present a live demo',
  'Explain caching',
];
const day = (offset) => new Date(`${new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)}T00:00:00Z`);

let mongod;
let priya; // leads A
let lena; // member of A
let omar; // member of A
let kai; // leads B only
let projA;
let projB;
let soon; // earliest milestone of A due today or later

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
});

beforeEach(async () => {
  const passwordHash = await bcrypt.hash('Correct-Horse-42', 4);
  const user = (name) => User.create({ name, email: `${name.toLowerCase()}@university.edu`, passwordHash });
  [priya, lena, omar, kai] = await Promise.all(['Priya', 'Lena', 'Omar', 'Kai'].map(user));
  projA = await Project.create({ name: 'Transit study', createdBy: priya._id, joinCode: '111111' });
  projB = await Project.create({ name: 'Bridge report', createdBy: kai._id, joinCode: '222222' });
  // Join order matters (Membership _id): Priya, Lena, Omar.
  for (const [u, p, role] of [[priya, projA, 'lead'], [lena, projA, 'member'], [omar, projA, 'member'], [kai, projB, 'lead']]) {
    await Membership.create({ userId: u._id, projectId: p._id, role });
  }
  await Profile.create([
    { userId: priya._id, projectId: projA._id, strengths: ['React'] },
    { userId: lena._id, projectId: projA._id, wantToPractice: ['REST API', 'React'] },
    { userId: omar._id, projectId: projA._id, strengths: ['relational schema'] },
  ]);
  for (const text of OBJECTIVES) await Objective.create({ projectId: projA._id, text, status: 'accepted' });
  // A draft that would change the result if it were used (Lena wants React).
  await Objective.create({ projectId: projA._id, text: 'Build a React dashboard', status: 'draft' });
  // Inserted out of date order; one is in the past.
  await Milestone.create({ projectId: projA._id, title: 'Final', dueDate: day(30) });
  await Milestone.create({ projectId: projA._id, title: 'Kickoff', dueDate: day(-3) });
  soon = await Milestone.create({ projectId: projA._id, title: 'Draft', dueDate: day(10) });
  await Milestone.create({ projectId: projB._id, title: 'B soon', dueDate: day(1) });
});

afterEach(async () => {
  await Promise.all([User, Project, Membership, Milestone, Objective, Profile, Task].map((M) => M.deleteMany({})));
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

const bearer = (u) => `Bearer ${jwt.sign({ sub: u.id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const allocate = (u, project = projA) => {
  const req = request(app).post(`/api/projects/${project.id}/allocation`);
  return u ? req.set('Authorization', bearer(u)) : req;
};
const textOf = async (task) => (await Objective.findById(task.objectiveIds[0])).text;

test('the proposal matches the hand-computed result, including the contested React objective', async () => {
  const res = await allocate(priya);
  expect(res.status).toBe(201);
  const names = { [priya.id]: 'Priya', [lena.id]: 'Lena', [omar.id]: 'Omar' };
  const got = [];
  for (const t of res.body.tasks) got.push([await textOf(t), names[t.assigneeId], t.basis]);
  expect(got).toEqual([
    ['Design a relational schema', 'Omar', 'strength'],
    ['Write unit tests for a REST API', 'Lena', 'learning'],
    ['Build a React front end', 'Lena', 'learning'], // Priya has React as a strength; the learner Lena wins
    ['Present a live demo', 'Priya', 'learning'],
    ['Explain caching', 'Omar', 'learning'],
  ]);
});

test('every task has a reason naming its objective and basis, one assignee, the earliest upcoming milestone, status proposed', async () => {
  const res = await allocate(priya);
  expect(res.body.tasks).toHaveLength(OBJECTIVES.length);
  for (const t of res.body.tasks) {
    expect(t.objectiveIds).toHaveLength(1);
    expect(t.reason).toContain(`"${await textOf(t)}"`);
    expect(t.reason).toContain(t.basis === 'strength' ? 'strength' : 'learning opportunity');
    expect(typeof t.assigneeId).toBe('string');
    expect(t.milestoneId).toBe(soon.id);
    expect(t.status).toBe('proposed');
  }
});

test('a milestone due today counts as the earliest upcoming one', async () => {
  const today = await Milestone.create({ projectId: projA._id, title: 'Today', dueDate: day(0) });
  const res = await allocate(priya);
  expect(res.body.tasks.every((t) => t.milestoneId === today.id)).toBe(true);
});

test('draft objectives are not used', async () => {
  await allocate(priya);
  const draft = await Objective.findOne({ status: 'draft' });
  expect(await Task.countDocuments()).toBe(OBJECTIVES.length);
  expect(await Task.exists({ objectiveIds: draft._id })).toBeNull();
});

test("the lead's profile is included", async () => {
  // Priya now wants to practice caching, so she takes "Explain caching" as a learning opportunity.
  await Profile.updateOne({ userId: priya._id, projectId: projA._id }, { wantToPractice: ['caching'] });
  const res = await allocate(priya);
  const caching = res.body.tasks[4];
  expect(caching.assigneeId).toBe(priya.id);
  expect(caching.reason).toContain('"caching"');
});

describe('access', () => {
  test('a member triggering allocation gets 403', async () => {
    expect((await allocate(lena)).status).toBe(403);
  });

  test('the lead of another project gets 404', async () => {
    expect((await allocate(kai)).status).toBe(404);
  });

  test('no token gets 401', async () => {
    expect((await allocate(null)).status).toBe(401);
  });

  afterEach(async () => {
    expect(await Task.countDocuments()).toBe(0);
  });
});

test('after allocation no task is active', async () => {
  await allocate(priya);
  expect(await Task.countDocuments({ status: 'active' })).toBe(0);
  expect(await Task.countDocuments({ assigneeId: lena._id, status: 'active' })).toBe(0);
});

describe('409 refusals create no tasks', () => {
  test('no accepted objectives', async () => {
    await Objective.deleteMany({ status: 'accepted' });
    expect((await allocate(priya)).status).toBe(409);
    expect(await Task.countDocuments()).toBe(0);
  });

  test('no milestone due today or later', async () => {
    await Milestone.deleteMany({ projectId: projA._id, dueDate: { $gte: day(0) } });
    expect((await allocate(priya)).status).toBe(409);
    expect(await Task.countDocuments()).toBe(0);
  });

  test('an active task already exists', async () => {
    await Task.create({ projectId: projA._id, milestoneId: soon._id, status: 'active', reason: 'Accepted earlier.' });
    expect((await allocate(priya)).status).toBe(409);
    expect(await Task.countDocuments()).toBe(1);
  });
});

test('re-running replaces the earlier proposal', async () => {
  const first = await allocate(priya);
  const second = await allocate(priya);
  expect(second.status).toBe(201);
  const ids = (await Task.find({ projectId: projA._id })).map((t) => t.id).sort();
  expect(ids).toEqual(second.body.tasks.map((t) => t.id).sort());
  expect(ids).not.toContain(first.body.tasks[0].id);
});
