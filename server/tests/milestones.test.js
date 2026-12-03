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
const Task = require('../src/models/Task');

jest.setTimeout(60000);

const SECRET = 'test-only-jwt-secret';
const app = createApp({ jwtSecret: SECRET });

let mongod;
let priya; // leads A
let lena; // member on A
let omar; // leads B only
let projA;
let projB;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
});

beforeEach(async () => {
  const passwordHash = await bcrypt.hash('Correct-Horse-42', 4);
  const user = (name) => User.create({ name, email: `${name.toLowerCase()}@university.edu`, passwordHash });
  [priya, lena, omar] = await Promise.all(['Priya', 'Lena', 'Omar'].map(user));
  projA = await Project.create({ name: 'Transit study', createdBy: priya._id, joinCode: '111111' });
  projB = await Project.create({ name: 'Bridge report', createdBy: omar._id, joinCode: '222222' });
  await Membership.create([
    { userId: priya._id, projectId: projA._id, role: 'lead' },
    { userId: lena._id, projectId: projA._id, role: 'member' },
    { userId: omar._id, projectId: projB._id, role: 'lead' },
  ]);
});

afterEach(async () => {
  await Promise.all(
    [User, Project, Membership, Milestone, Task].map((M) => M.deleteMany({})),
  );
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

const bearer = (u) => `Bearer ${jwt.sign({ sub: u.id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const path = (p) => `/api/projects/${p.id}/milestones`;
const list = (p, u) => {
  const req = request(app).get(path(p));
  return u ? req.set('Authorization', bearer(u)) : req;
};
const add = (p, u, body) => {
  const req = request(app).post(path(p)).send(body);
  return u ? req.set('Authorization', bearer(u)) : req;
};

describe('POST and GET /api/projects/:projectId/milestones', () => {
  test('lead creates two milestones out of order; both are listed in date order', async () => {
    const late = await add(projA, priya, { title: 'Final report', dueDate: '2027-01-20' });
    const early = await add(projA, priya, { title: 'Survey design', dueDate: '2026-12-14' });
    expect(late.status).toBe(201);
    expect(early.status).toBe(201);
    expect(early.body).toEqual({ milestone: { id: expect.any(String), title: 'Survey design', dueDate: '2026-12-14' } });

    const res = await list(projA, lena); // any member can list
    expect(res.status).toBe(200);
    expect(res.body.milestones.map((m) => [m.title, m.dueDate])).toEqual([
      ['Survey design', '2026-12-14'],
      ['Final report', '2027-01-20'],
    ]);
  });

  test('two milestones may share a date (sorted by title)', async () => {
    expect((await add(projA, priya, { title: 'B draft', dueDate: '2026-12-14' })).status).toBe(201);
    expect((await add(projA, priya, { title: 'A draft', dueDate: '2026-12-14' })).status).toBe(201);
    const res = await list(projA, priya);
    expect(res.body.milestones.map((m) => m.title)).toEqual(['A draft', 'B draft']);
  });

  test('the title is trimmed', async () => {
    const res = await add(projA, priya, { title: '  Survey design  ', dueDate: '2026-12-14' });
    expect(res.status).toBe(201);
    expect(res.body.milestone.title).toBe('Survey design');
  });

  test('a 100-character title is accepted', async () => {
    const res = await add(projA, priya, { title: 'x'.repeat(100), dueDate: '2026-12-14' });
    expect(res.status).toBe(201);
  });

  test.each([
    ['missing title', { dueDate: '2026-12-14' }],
    ['empty title', { title: '', dueDate: '2026-12-14' }],
    ['blank title', { title: '   ', dueDate: '2026-12-14' }],
    ['non-string title', { title: 42, dueDate: '2026-12-14' }],
    ['title over 100 characters', { title: 'x'.repeat(101), dueDate: '2026-12-14' }],
    ['missing date', { title: 'Survey' }],
    ['impossible date', { title: 'Survey', dueDate: '2026-02-30' }],
    ['wrong date format', { title: 'Survey', dueDate: '12/20/2026' }],
    ['non-date text', { title: 'Survey', dueDate: 'soon' }],
    ['non-string date', { title: 'Survey', dueDate: 20261214 }],
  ])('%s returns 400 and creates nothing', async (_, body) => {
    const res = await add(projA, priya, body);
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual(expect.any(String));
    expect(await Milestone.countDocuments()).toBe(0);
  });
});

describe('milestone access control', () => {
  test('a team member POST gets 403 and nothing is created', async () => {
    const res = await add(projA, lena, { title: 'Sneaky', dueDate: '2026-12-14' });
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'Only the team lead can do this.' });
    expect(await Milestone.countDocuments()).toBe(0);
  });

  test("a user from another project gets 404 listing this project's milestones", async () => {
    await add(projA, priya, { title: 'Survey design', dueDate: '2026-12-14' });
    const res = await list(projA, omar);
    expect(res.status).toBe(404);
    expect(res.text).not.toMatch(/Survey design/);
  });

  test('a user from another project gets 404 adding a milestone, and nothing is created', async () => {
    const res = await add(projA, omar, { title: 'Intrusion', dueDate: '2026-12-14' });
    expect(res.status).toBe(404);
    expect(await Milestone.countDocuments()).toBe(0);
  });

  test("another project's milestones never appear in a list", async () => {
    await add(projA, priya, { title: 'A milestone', dueDate: '2026-12-14' });
    await add(projB, omar, { title: 'B milestone', dueDate: '2026-12-15' });
    const a = await list(projA, priya);
    const b = await list(projB, omar);
    expect(a.body.milestones.map((m) => m.title)).toEqual(['A milestone']);
    expect(b.body.milestones.map((m) => m.title)).toEqual(['B milestone']);
  });

  test('no token returns 401 for GET and POST', async () => {
    expect((await list(projA)).status).toBe(401);
    const res = await add(projA, null, { title: 'Anon', dueDate: '2026-12-14' });
    expect(res.status).toBe(401);
    expect(await Milestone.countDocuments()).toBe(0);
  });
});

describe('Milestone.parseDate', () => {
  test('returns UTC midnight for a real date and null otherwise', () => {
    expect(Milestone.parseDate('2028-02-29').toISOString()).toBe('2028-02-29T00:00:00.000Z');
    for (const bad of ['2026-02-30', '2027-02-29', '2026-13-01', '12/20/2026', '2026-1-5', '', null, undefined, 20261214]) {
      expect(Milestone.parseDate(bad)).toBeNull();
    }
  });
});

describe('Task requires exactly one milestone of its own project, and a reason', () => {
  const REASON = 'Practises user research';
  let msA;
  let msB;
  beforeEach(async () => {
    msA = await Milestone.create({ projectId: projA._id, title: 'A', dueDate: new Date('2026-12-14') });
    msB = await Milestone.create({ projectId: projB._id, title: 'B', dueDate: new Date('2026-12-14') });
  });

  // Returns the ValidationError's field names; fails the test if the task was saved.
  const rejectedFields = async (fields) => {
    const err = await Task.create(fields).then(() => null, (e) => e);
    expect(err).toBeInstanceOf(mongoose.Error.ValidationError);
    expect(await Task.countDocuments()).toBe(0);
    return err.errors;
  };

  test('a task with no milestone is rejected on milestoneId', async () => {
    const errors = await rejectedFields({ projectId: projA._id, reason: REASON });
    expect(Object.keys(errors)).toEqual(['milestoneId']);
  });

  test('a task with two milestones is rejected on milestoneId', async () => {
    const ms2 = await Milestone.create({ projectId: projA._id, title: 'A2', dueDate: new Date('2026-12-20') });
    const errors = await rejectedFields({ projectId: projA._id, milestoneId: [msA._id, ms2._id], reason: REASON });
    expect(Object.keys(errors)).toEqual(['milestoneId']);
  });

  test("a task with another project's milestone is rejected on milestoneId", async () => {
    const errors = await rejectedFields({ projectId: projA._id, milestoneId: msB._id, reason: REASON });
    expect(Object.keys(errors)).toEqual(['milestoneId']);
    expect(errors.milestoneId.message).toBe("The milestone must belong to the task's project.");
  });

  test.each([
    ['no reason', {}],
    ['a whitespace-only reason', { reason: '   ' }],
  ])('a task with a valid milestone but %s is rejected on reason', async (_, extra) => {
    const errors = await rejectedFields({ projectId: projA._id, milestoneId: msA._id, ...extra });
    expect(Object.keys(errors)).toEqual(['reason']);
  });

  test('a task with one milestone of its project and a reason is accepted', async () => {
    const task = await Task.create({ projectId: projA._id, milestoneId: msA._id, reason: `  ${REASON} ` });
    expect(task.milestoneId.toString()).toBe(msA.id);
    expect(task.reason).toBe(REASON);
    expect(await Task.countDocuments()).toBe(1);
  });
});
