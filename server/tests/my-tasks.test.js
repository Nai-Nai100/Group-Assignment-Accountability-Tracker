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
const Task = require('../src/models/Task');

// Issue #23 (TMP-15): GET /api/projects/:projectId/tasks/mine.
jest.setTimeout(120000);

const SECRET = 'test-only-jwt-secret';
const app = createApp({ jwtSecret: SECRET });

let mongod;
let priya; // leads A
let lena; // member of A and B
let omar; // member of A
let kai; // leads B only
let projA;
let projB;
let draft;
let schemaObj;
let demoObj;
let bMilestone;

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
  for (const [u, p, role] of [[priya, projA, 'lead'], [lena, projA, 'member'], [omar, projA, 'member'], [kai, projB, 'lead'], [lena, projB, 'member']]) {
    await Membership.create({ userId: u._id, projectId: p._id, role });
  }
  schemaObj = await Objective.create({ projectId: projA._id, text: 'Design a relational schema', status: 'accepted' });
  demoObj = await Objective.create({ projectId: projA._id, text: 'Present a live demo', status: 'accepted' });
  draft = await Milestone.create({ projectId: projA._id, title: 'Draft', dueDate: new Date('2027-01-05T00:00:00Z') });
  bMilestone = await Milestone.create({ projectId: projB._id, title: 'B soon', dueDate: new Date('2027-02-01T00:00:00Z') });
});

afterEach(async () => {
  await Promise.all([User, Project, Membership, Milestone, Objective, Task].map((M) => M.deleteMany({})));
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

const bearer = (u) => `Bearer ${jwt.sign({ sub: u.id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const mine = (u, projectId = projA.id) => {
  const req = request(app).get(`/api/projects/${projectId}/tasks/mine`);
  return u ? req.set('Authorization', bearer(u)) : req;
};
const taskA = (assignee, objective, status, reason) =>
  Task.create({ projectId: projA._id, milestoneId: draft._id, assigneeId: assignee._id, objectiveIds: [objective._id], status, reason });

// AC 2 (RC-06): before acceptance the view gets nothing to show and the D5 state
test('with only a proposed allocation: accepted false and no tasks', async () => {
  await taskA(lena, schemaObj, 'proposed', 'Proposed for Lena.');
  const res = await mine(lena);
  expect(res.status).toBe(200);
  expect(res.body).toEqual({ accepted: false, tasks: [] });
});

test('with no allocation at all: accepted false and no tasks', async () => {
  const res = await mine(lena);
  expect(res.body).toEqual({ accepted: false, tasks: [] });
});

// AC 1 (US-03, RC-05)
test('after acceptance a member sees each task with objective, milestone, due date and reason', async () => {
  const t = await taskA(lena, schemaObj, 'active', 'Covers the objective "Design a relational schema". Assigned to Lena.');
  const res = await mine(lena);
  expect(res.status).toBe(200);
  expect(res.body).toEqual({
    accepted: true,
    tasks: [{
      id: t.id,
      status: 'active',
      progress: 'not_started',
      reason: 'Covers the objective "Design a relational schema". Assigned to Lena.',
      objective: 'Design a relational schema',
      milestone: { title: 'Draft', dueDate: '2027-01-05T00:00:00.000Z' },
    }],
  });
});

// AC 3 (RC-03)
test("another member's tasks are not included; accepted but none of mine gives an empty list", async () => {
  await taskA(omar, demoObj, 'active', 'Omar task.');
  await taskA(lena, schemaObj, 'active', 'Lena task.');
  const lenaRes = await mine(lena);
  expect(lenaRes.body.tasks.map((t) => t.reason)).toEqual(['Lena task.']);
  const priyaRes = await mine(priya);
  expect(priyaRes.body).toEqual({ accepted: true, tasks: [] });
});

test('tasks from another project the user also belongs to are not included', async () => {
  await Task.create({ projectId: projB._id, milestoneId: bMilestone._id, assigneeId: lena._id, status: 'active', reason: 'B task.' });
  await taskA(lena, schemaObj, 'active', 'A task.');
  expect((await mine(lena)).body.tasks.map((t) => t.reason)).toEqual(['A task.']);
  const resB = await mine(lena, projB.id);
  expect(resB.body.tasks.map((t) => t.reason)).toEqual(['B task.']);
});

test("another project's acceptance does not mark this project accepted", async () => {
  await Task.create({ projectId: projB._id, milestoneId: bMilestone._id, assigneeId: kai._id, status: 'active', reason: 'B task.' });
  expect((await mine(lena)).body).toEqual({ accepted: false, tasks: [] });
});

// Negative access tests
describe('access', () => {
  beforeEach(() => taskA(lena, schemaObj, 'active', 'Lena task.'));

  test('not signed in gets 401', async () => {
    expect((await mine(null)).status).toBe(401);
  });

  test("a user who is not a member of the project gets 404 and no tasks (another project's tasks rejected)", async () => {
    const res = await mine(kai);
    expect(res.status).toBe(404);
    expect(res.body.tasks).toBeUndefined();
  });

  test('an invalid or unknown project id gets 404', async () => {
    expect((await mine(lena, 'not-an-id')).status).toBe(404);
    expect((await mine(lena, new mongoose.Types.ObjectId().toString())).status).toBe(404);
  });
});
