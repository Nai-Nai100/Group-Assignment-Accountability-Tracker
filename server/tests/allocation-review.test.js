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

// Issue #22 (TMP-14): GET /allocation, PATCH /allocation/tasks/:taskId, POST /allocation/accept.
jest.setTimeout(120000);

const SECRET = 'test-only-jwt-secret';
const app = createApp({ jwtSecret: SECRET });
const day = (offset) => new Date(`${new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)}T00:00:00Z`);

let mongod;
let priya; // leads A
let lena; // member of A
let omar; // member of A
let kai; // leads B only
let projA;
let projB;
let bTask; // a proposed task of project B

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
  for (const [u, p, role] of [[priya, projA, 'lead'], [lena, projA, 'member'], [omar, projA, 'member'], [kai, projB, 'lead']]) {
    await Membership.create({ userId: u._id, projectId: p._id, role });
  }
  await Profile.create([
    { userId: priya._id, projectId: projA._id, strengths: ['React'] },
    { userId: lena._id, projectId: projA._id, wantToPractice: ['REST API', 'React'] },
    { userId: omar._id, projectId: projA._id, strengths: ['relational schema'] },
  ]);
  for (const text of ['Design a relational schema', 'Write unit tests for a REST API', 'Present a live demo']) {
    await Objective.create({ projectId: projA._id, text, status: 'accepted' });
  }
  await Milestone.create({ projectId: projA._id, title: 'Draft', dueDate: day(10) });
  const bMilestone = await Milestone.create({ projectId: projB._id, title: 'B soon', dueDate: day(1) });
  bTask = await Task.create({ projectId: projB._id, milestoneId: bMilestone._id, assigneeId: kai._id, reason: 'B task.' });
});

afterEach(async () => {
  await Promise.all([User, Project, Membership, Milestone, Objective, Profile, Task].map((M) => M.deleteMany({})));
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

const bearer = (u) => `Bearer ${jwt.sign({ sub: u.id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const as = (u, req) => (u ? req.set('Authorization', bearer(u)) : req);
const base = (p = projA) => `/api/projects/${p.id}/allocation`;
const propose = (u = priya) => as(u, request(app).post(base()));
const review = (u = priya, p = projA) => as(u, request(app).get(base(p)));
const reassign = (u, taskId, assigneeId, p = projA) =>
  as(u, request(app).patch(`${base(p)}/tasks/${taskId}`)).send({ assigneeId });
const accept = (u = priya, p = projA) => as(u, request(app).post(`${base(p)}/accept`));
const tasksOfA = () => Task.find({ projectId: projA._id }).sort({ _id: 1 }).lean();

// AC 1
test('GET shows the proposal: status, members in join order, each task with assignee, reason, objective and milestone', async () => {
  await propose();
  const res = await review();
  expect(res.status).toBe(200);
  expect(res.body.status).toBe('proposed');
  expect(res.body.members).toEqual([
    { id: priya.id, name: 'Priya' },
    { id: lena.id, name: 'Lena' },
    { id: omar.id, name: 'Omar' },
  ]);
  expect(res.body.tasks).toHaveLength(3);
  for (const t of res.body.tasks) {
    expect(typeof t.assigneeId).toBe('string');
    expect(t.reason).toContain(`"${t.objective}"`);
    expect(t.status).toBe('proposed');
    expect(t.reassigned).toBe(false);
    expect(t.milestone.title).toBe('Draft');
  }
  expect(res.body.tasks.map((t) => t.objective)).toEqual([
    'Design a relational schema',
    'Write unit tests for a REST API',
    'Present a live demo',
  ]);
});

test('GET with no proposal returns status none and no tasks; it never shows another project\'s tasks', async () => {
  const res = await review();
  expect(res.body).toMatchObject({ status: 'none', tasks: [] });
});

// AC 2
describe('reassign', () => {
  test('the lead reassigns a proposed task: assignee changed, reassigned flag, reason and basis recomputed', async () => {
    const { body } = await propose();
    const schema = body.tasks[0]; // "Design a relational schema", Omar (strength)
    const res = await reassign(priya, schema.id, lena.id);
    expect(res.status).toBe(200);
    expect(res.body.task).toMatchObject({ id: schema.id, assigneeId: lena.id, reassigned: true, status: 'proposed', basis: 'learning' });
    expect(res.body.task.reason).toMatch(/^Covers the objective "Design a relational schema"\. Reassigned by the team lead to Lena/);
    expect(res.body.task.reason).toContain('has not listed a matching skill');
    const stored = await Task.findById(schema.id).lean();
    expect(stored.assigneeId.toString()).toBe(lena.id);
    expect(stored.reassigned).toBe(true);
  });

  test('basis is strength when the new member lists a matching strength', async () => {
    const { body } = await propose();
    const res = await reassign(priya, body.tasks[0].id, omar.id); // Omar: strength "relational schema"
    expect(res.body.task.basis).toBe('strength');
    expect(res.body.task.reason).toContain('Omar lists "relational schema" as a strength');
  });

  test('basis is learning when the new member wants to practice a matching skill', async () => {
    const { body } = await propose();
    const res = await reassign(priya, body.tasks[1].id, lena.id); // Lena: practice "REST API"
    expect(res.body.task.basis).toBe('learning');
    expect(res.body.task.reason).toContain('Lena wants to practice "REST API"');
  });

  test('400 for a missing or invalid assigneeId, and for a user not on the project; nothing changes', async () => {
    const { body } = await propose();
    const id = body.tasks[0].id;
    const before = await tasksOfA();
    expect((await reassign(priya, id, undefined)).status).toBe(400);
    expect((await reassign(priya, id, 'not-an-id')).status).toBe(400);
    expect((await reassign(priya, id, kai.id)).status).toBe(400);
    expect((await reassign(priya, id, new mongoose.Types.ObjectId().toString())).status).toBe(400);
    expect(await tasksOfA()).toEqual(before);
  });

  test('404 for an invalid or unknown task id, and for a task of another project', async () => {
    await propose();
    expect((await reassign(priya, 'nope', lena.id)).status).toBe(404);
    expect((await reassign(priya, new mongoose.Types.ObjectId().toString(), lena.id)).status).toBe(404);
    expect((await reassign(priya, bTask.id, lena.id)).status).toBe(404);
    expect((await Task.findById(bTask.id).lean()).assigneeId.toString()).toBe(kai.id);
  });

  test('409 once the task has been accepted', async () => {
    const { body } = await propose();
    await accept();
    const res = await reassign(priya, body.tasks[0].id, lena.id);
    expect(res.status).toBe(409);
    expect((await Task.findById(body.tasks[0].id).lean()).reassigned).toBe(false);
  });
});

// AC 3
describe('nothing is assigned until the lead accepts', () => {
  test('tasks stay proposed after propose and reassign', async () => {
    const { body } = await propose();
    await reassign(priya, body.tasks[0].id, lena.id);
    expect(await Task.countDocuments({ projectId: projA._id, status: 'active' })).toBe(0);
    expect((await review()).body.status).toBe('proposed');
  });

  test('lead reassigns one task, then accepts: all tasks active with the chosen assignee', async () => {
    const { body } = await propose();
    await reassign(priya, body.tasks[2].id, omar.id);
    const res = await accept();
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ accepted: 3 });
    const tasks = await tasksOfA();
    expect(tasks.every((t) => t.status === 'active')).toBe(true);
    expect(tasks[2].assigneeId.toString()).toBe(omar.id);
    expect((await review()).body.status).toBe('accepted');
    expect((await Task.findById(bTask.id).lean()).status).toBe('proposed'); // other project untouched
  });

  test('accept is 409 when nothing is proposed, and 409 when already accepted', async () => {
    expect((await accept()).status).toBe(409);
    await propose();
    expect((await accept()).status).toBe(200);
    expect((await accept()).status).toBe(409);
  });
});

// AC 4
describe('lead-only access; nothing changes on refusal', () => {
  let tasks;
  let before;
  beforeEach(async () => {
    tasks = (await propose()).body.tasks;
    before = await tasksOfA();
  });
  afterEach(async () => {
    expect(await tasksOfA()).toEqual(before);
  });

  test('a member gets 403 on GET, PATCH and accept', async () => {
    expect((await review(lena)).status).toBe(403);
    expect((await reassign(lena, tasks[0].id, lena.id)).status).toBe(403);
    expect((await accept(lena)).status).toBe(403);
  });

  test('no token gets 401 on GET, PATCH and accept', async () => {
    expect((await review(null)).status).toBe(401);
    expect((await reassign(null, tasks[0].id, lena.id)).status).toBe(401);
    expect((await accept(null)).status).toBe(401);
  });

  test('the lead of another project gets 404 on GET, PATCH and accept', async () => {
    expect((await review(kai)).status).toBe(404);
    expect((await reassign(kai, tasks[0].id, kai.id)).status).toBe(404);
    expect((await accept(kai)).status).toBe(404);
  });
});
