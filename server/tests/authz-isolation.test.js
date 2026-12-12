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
const ProgressUpdate = require('../src/models/ProgressUpdate');
const Post = require('../src/models/Post');
const SharedFile = require('../src/models/SharedFile');
const Notification = require('../src/models/Notification');
const Profile = require('../src/models/Profile');

// Issue #30 (TMP-22): one authorization and project-isolation suite over every project-scoped endpoint
// (RC-02, RC-03, RC-07). Run alone with `npm run test:authz`.
//
// Project A is full of data. Every refused request is followed by a snapshot of the whole database, so a request
// that is refused but still writes something fails. Bodies are valid, so a missing check can't hide behind a 400.
jest.setTimeout(120000);

const SECRET = 'test-only-jwt-secret';
const app = createApp({ jwtSecret: SECRET });

let mongod;
let u; // priya: lead of A; lena: member of A and of B; omar: member of A; kai: lead of B only
let projA;
let projB;
let ids; // A's resources
let bTask; // B's own active task, assigned to Lena

// Every project-scoped endpoint. `lead`: lead-only (RC-02). `cross`: the endpoint takes a child id, so A's ids are
// also tried through B's path. `send` gives each request a valid body.
const json = (body) => (req) => req.send(typeof body === 'function' ? body() : body); // a function resolves ids after setup
const raw = (headers) => (req) => {
  for (const [k, v] of Object.entries(headers())) req.set(k, v);
  return req.send(Buffer.from('hello'));
};
const ENDPOINTS = [
  { method: 'get', path: '/api/projects/:projectId' },
  { method: 'get', path: '/api/projects/:projectId/join-code', lead: true },
  { method: 'get', path: '/api/projects/:projectId/profiles/me' },
  { method: 'put', path: '/api/projects/:projectId/profiles/:userId', cross: true, send: json({ strengths: ['SQL'], wantToPractice: [] }) },
  { method: 'get', path: '/api/projects/:projectId/milestones' },
  { method: 'post', path: '/api/projects/:projectId/milestones', lead: true, send: json({ title: 'Final', dueDate: '2027-03-01' }) },
  { method: 'get', path: '/api/projects/:projectId/documents' },
  { method: 'put', path: '/api/projects/:projectId/documents/notes', lead: true, send: json({ text: 'Prof says: focus on SQL.' }) },
  { method: 'put', path: '/api/projects/:projectId/documents/:kind', lead: true, send: raw(() => ({ 'Content-Type': 'text/plain', 'X-File-Name': 'new.txt' })) },
  { method: 'delete', path: '/api/projects/:projectId/documents/:kind', lead: true },
  { method: 'get', path: '/api/projects/:projectId/documents/:kind/file' },
  { method: 'get', path: '/api/projects/:projectId/objectives', lead: true },
  { method: 'post', path: '/api/projects/:projectId/objectives/extract', lead: true },
  { method: 'put', path: '/api/projects/:projectId/objectives', lead: true, send: json({ objectives: [{ text: 'Write SQL' }] }) },
  { method: 'post', path: '/api/projects/:projectId/allocation', lead: true },
  { method: 'get', path: '/api/projects/:projectId/allocation', lead: true },
  { method: 'patch', path: '/api/projects/:projectId/allocation/tasks/:proposedTaskId', lead: true, cross: true, send: json(() => ({ assigneeId: ids.omar })) },
  { method: 'post', path: '/api/projects/:projectId/allocation/accept', lead: true },
  { method: 'get', path: '/api/projects/:projectId/tasks/mine' },
  { method: 'get', path: '/api/projects/:projectId/tasks' },
  { method: 'get', path: '/api/projects/:projectId/tasks/:taskId', cross: true },
  { method: 'put', path: '/api/projects/:projectId/tasks/:taskId/status', cross: true, send: json({ progress: 'complete' }) },
  { method: 'post', path: '/api/projects/:projectId/tasks/:taskId/evidence', cross: true, send: json({ link: 'https://example.com/x' }) },
  { method: 'get', path: '/api/projects/:projectId/tasks/:taskId/evidence/:updateId/file', cross: true },
  { method: 'patch', path: '/api/projects/:projectId/tasks/:taskId/evidence/:updateId', cross: true, send: json({ note: 'changed' }) },
  { method: 'delete', path: '/api/projects/:projectId/tasks/:taskId/evidence/:updateId', cross: true },
  { method: 'get', path: '/api/projects/:projectId/posts' },
  { method: 'post', path: '/api/projects/:projectId/posts', send: json({ title: 'Hi', body: 'Hello team' }) },
  { method: 'post', path: '/api/projects/:projectId/posts/:postId/replies', cross: true, send: json({ body: 'A reply' }) },
  { method: 'get', path: '/api/projects/:projectId/files' },
  { method: 'post', path: '/api/projects/:projectId/files', send: raw(() => ({ 'Content-Type': 'application/octet-stream', 'X-File-Name': 'f.txt', 'X-Milestone-Id': ids.milestone })) },
  { method: 'get', path: '/api/projects/:projectId/files/:fileId/download', cross: true },
];

// The app's own routes, so a new project-scoped endpoint fails this suite until it is added to ENDPOINTS.
function appRoutes() {
  const routes = [];
  for (const layer of app._router.stack) {
    if (layer.name !== 'router') continue;
    const prefix = layer.regexp.source.replace('(?:\\/([^/]+?))', '/:projectId').replace(/^\^/, '').replace('\\/?(?=\\/|$)', '').replace(/\\\//g, '/');
    for (const s of layer.handle.stack.filter((l) => l.route)) {
      for (const method of Object.keys(s.route.methods)) routes.push(`${method} ${prefix}${s.route.path === '/' ? '' : s.route.path}`);
    }
  }
  return routes.filter((r) => r.includes(':projectId'));
}

const bearer = (user) => `Bearer ${jwt.sign({ sub: user.id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;

// Sends one request. `project` fills :projectId; every other parameter is one of A's resources.
function fire(e, user, project) {
  let req = request(app)[e.method](e.path.replace(/:(\w+)/g, (_, p) => ({ projectId: project.id, kind: 'syllabus', userId: ids.omar, ...ids })[p]));
  if (user) req = req.set('Authorization', bearer(user));
  return e.send ? e.send(req) : req;
}

async function snapshot() {
  const db = mongoose.connection.db;
  const names = (await db.listCollections().toArray()).map((c) => c.name).sort();
  const all = {};
  for (const name of names) all[name] = JSON.stringify(await db.collection(name).find().sort({ _id: 1 }).toArray());
  return all;
}

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  const passwordHash = await bcrypt.hash('Correct-Horse-42', 4);
  u = {};
  for (const name of ['Priya', 'Lena', 'Omar', 'Kai']) {
    u[name.toLowerCase()] = await User.create({ name, email: `${name.toLowerCase()}@university.edu`, passwordHash });
  }
  projA = await Project.create({ name: 'Transit study', createdBy: u.priya._id, joinCode: '111111' });
  projB = await Project.create({ name: 'Bridge report', createdBy: u.kai._id, joinCode: '222222' });
  for (const [user, p, role] of [[u.priya, projA, 'lead'], [u.lena, projA, 'member'], [u.omar, projA, 'member'], [u.kai, projB, 'lead'], [u.lena, projB, 'member']]) {
    await Membership.create({ userId: user._id, projectId: p._id, role });
  }
  const A = `/api/projects/${projA.id}`;
  const as = (user, req) => req.set('Authorization', bearer(user));
  // A's data, made through the API where it can be, as its own lead and members would.
  for (const kind of ['assignment', 'syllabus']) {
    await as(u.priya, request(app).put(`${A}/documents/${kind}`)).set('Content-Type', 'text/plain').set('X-File-Name', `${kind}.txt`).send(Buffer.from(`${kind} text`)).expect(201);
  }
  const milestone = await Milestone.create({ projectId: projA._id, title: 'Draft', dueDate: new Date('2027-01-05T00:00:00Z') });
  const objective = await Objective.create({ projectId: projA._id, text: 'Design a relational schema', status: 'accepted' });
  const task = await Task.create({ projectId: projA._id, milestoneId: milestone._id, assigneeId: u.lena._id, objectiveIds: [objective._id], status: 'active', reason: 'Lena task.' });
  const proposed = await Task.create({ projectId: projA._id, milestoneId: milestone._id, assigneeId: u.lena._id, objectiveIds: [objective._id], status: 'proposed', reason: 'Proposed task.' });
  await as(u.lena, request(app).post(`${A}/tasks/${task.id}/evidence`)).set('Content-Type', 'application/octet-stream').set('X-File-Name', 'proof.txt').send(Buffer.from('proof')).expect(201);
  const update = await ProgressUpdate.findOne({ taskId: task._id, 'evidence.kind': 'file' });
  await as(u.lena, request(app).post(`${A}/posts`)).send({ title: 'Plan', body: 'Our plan' }).expect(201);
  const post = await Post.findOne({ projectId: projA._id });
  await as(u.omar, request(app).post(`${A}/files`)).set('Content-Type', 'application/octet-stream').set('X-File-Name', 'notes.txt').set('X-Milestone-Id', milestone.id).send(Buffer.from('notes')).expect(201);
  const file = await SharedFile.findOne({ projectId: projA._id });
  await Notification.create({ userId: u.lena._id, projectId: projA._id, taskId: task._id, milestoneId: milestone._id, createdAt: new Date() });
  await Profile.create({ userId: u.priya._id, projectId: projA._id, strengths: ['Kubernetes'], wantToPractice: [] });
  ids = {
    milestone: milestone.id, taskId: task.id, proposedTaskId: proposed.id, updateId: update.id, postId: post.id, fileId: file.id, omar: u.omar.id,
    objective: objective.id,
  };
  // B's own data, so the checks that run after a task, objective or milestone lookup are reached through B's path.
  const bMilestone = await Milestone.create({ projectId: projB._id, title: 'Outline', dueDate: new Date('2027-02-01T00:00:00Z') });
  const bObjective = await Objective.create({ projectId: projB._id, text: 'Load testing', status: 'accepted' });
  bTask = await Task.create({ projectId: projB._id, milestoneId: bMilestone._id, assigneeId: u.lena._id, objectiveIds: [bObjective._id], status: 'active', reason: 'B task.' });
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

// Sends the request and checks it is refused with `status` and that nothing in the database changed.
async function refused(e, user, project, status) {
  const before = await snapshot();
  const res = await fire(e, user, project);
  expect({ status: res.status, endpoint: `${e.method} ${e.path}` }).toEqual({ status, endpoint: `${e.method} ${e.path}` });
  expect(await snapshot()).toEqual(before);
}

const label = (e) => `${e.method.toUpperCase()} ${e.path}`;

describe('coverage', () => {
  test('every project-scoped route in the app is in this suite, and nothing extra', () => {
    expect(ENDPOINTS.map((e) => `${e.method} ${e.path.replace(':proposedTaskId', ':taskId')}`).sort()).toEqual(appRoutes().sort());
  });

  test('the lead-only routes are exactly the RC-02 lead actions (documents, objectives, allocation, milestones) and the join code', () => {
    expect(ENDPOINTS.filter((e) => e.lead).map(label)).toEqual([
      'GET /api/projects/:projectId/join-code',
      'POST /api/projects/:projectId/milestones',
      'PUT /api/projects/:projectId/documents/notes',
      'PUT /api/projects/:projectId/documents/:kind',
      'DELETE /api/projects/:projectId/documents/:kind',
      'GET /api/projects/:projectId/objectives',
      'POST /api/projects/:projectId/objectives/extract',
      'PUT /api/projects/:projectId/objectives',
      'POST /api/projects/:projectId/allocation',
      'GET /api/projects/:projectId/allocation',
      'PATCH /api/projects/:projectId/allocation/tasks/:proposedTaskId',
      'POST /api/projects/:projectId/allocation/accept',
    ]);
  });
});

describe('RC-01: no token', () => {
  test.each(ENDPOINTS.map((e) => [label(e), e]))('%s returns 401 and changes nothing', async (_, e) => {
    await refused(e, null, projA, 401);
  });
});

describe('RC-03: a user from another project, on project A', () => {
  test.each(ENDPOINTS.map((e) => [label(e), e]))("%s: B's lead gets 404 and changes nothing", async (_, e) => {
    await refused(e, u.kai, projA, 404);
  });
});

describe("RC-03: A's ids sent through another project's path", () => {
  const crossing = ENDPOINTS.filter((e) => e.cross);
  test.each(crossing.map((e) => [label(e), e]))("%s: B's lead, through B, is refused and changes nothing", async (_, e) => {
    // A profile can only be changed by its owner, so the request is refused before the id's project matters.
    await refused(e, u.kai, projB, e.path.includes(':userId') ? 403 : 404);
  });
  test.each(crossing.filter((e) => !e.lead).map((e) => [label(e), e]))(
    "%s: a member of both projects, through B, gets 404 or 403 and changes nothing",
    async (_, e) => {
      await refused(e, u.lena, projB, e.path.includes(':userId') ? 403 : 404);
    },
  );
});

describe('RC-02: a team member calling a lead action', () => {
  test.each(ENDPOINTS.filter((e) => e.lead).map((e) => [label(e), e]))('%s: a member of A gets 403 and changes nothing', async (_, e) => {
    await refused(e, u.omar, projA, 403);
  });
});

describe("RC-07: no one changes another member's evidence or profile", () => {
  const find = (method, end) => ENDPOINTS.find((e) => e.method === method && e.path.endsWith(end));
  const editEvidence = find('patch', '/evidence/:updateId');
  const deleteEvidence = find('delete', '/evidence/:updateId');
  const setStatus = find('put', '/status');
  const addEvidence = find('post', '/:taskId/evidence');
  test.each([
    ['a teammate edits', 'omar', editEvidence],
    ['the lead edits', 'priya', editEvidence],
    ['a teammate deletes', 'omar', deleteEvidence],
    ['the lead deletes', 'priya', deleteEvidence],
    ["a teammate changes the status of", 'omar', setStatus],
    ['the lead changes the status of', 'priya', setStatus],
    ['a teammate adds evidence to', 'omar', addEvidence],
    ['the lead adds evidence to', 'priya', addEvidence],
  ])("%s Lena's task or evidence: 403 and nothing changes", async (_, who, e) => {
    await refused(e, u[who], projA, 403);
  });

  test("the author can't delete their own evidence either: 403 and nothing changes", async () => {
    await refused(deleteEvidence, u.lena, projA, 403);
  });

  test("the lead changing a member's profile gets 403 and nothing changes", async () => {
    await refused(find('put', '/profiles/:userId'), u.priya, projA, 403);
  });
});

describe('RC-03: user-scoped and list endpoints', () => {
  test("B's lead lists projects and sees only B; A's data and join code never appear", async () => {
    const res = await request(app).get('/api/projects').set('Authorization', bearer(u.kai)).expect(200);
    expect(JSON.stringify(res.body)).not.toContain(projA.id);
    expect(JSON.stringify(res.body)).not.toContain('111111');
  });

  test("another user's notifications are never listed and can't be marked read", async () => {
    const list = await request(app).get('/api/notifications').set('Authorization', bearer(u.kai)).expect(200);
    expect(JSON.stringify(list.body)).not.toContain(ids.taskId);
    const note = await Notification.findOne({ userId: u.lena._id });
    const before = await snapshot();
    await request(app).patch(`/api/notifications/${note.id}/read`).set('Authorization', bearer(u.omar)).expect(404);
    expect(await snapshot()).toEqual(before);
  });
});

describe("RC-03: project B's own path never returns or changes A's data", () => {
  // Every GET that takes no child id, called on B by B's lead, and (where members may) by Lena, who is on both
  // projects and has her own task, evidence and notification on A. A missing project filter would leak A's data here.
  const reads = ENDPOINTS.filter((e) => e.method === 'get' && !e.cross);
  const callers = [...reads.map((e) => ["B's lead", 'kai', e]), ...reads.filter((e) => !e.lead).map((e) => ['a member of both', 'lena', e])];
  test.each(callers.map(([who, key, e]) => [label(e), who, key, e]))("%s, as %s: no trace of A's data", async (_, __, key, e) => {
    const res = await fire(e, u[key], projB);
    expect([200, 404]).toContain(res.status);
    const text = JSON.stringify(res.body) + (res.text || '');
    // Priya and Omar are only on A; Kubernetes is only in Priya's A profile.
    const marks = [...Object.values(ids), u.priya.id, 'Priya', 'Omar', 'Kubernetes', projA.id, '111111', 'Transit study', 'syllabus', 'assignment', 'Our plan', 'notes.txt', 'proof.txt', 'Design a relational schema', 'Lena task.'];
    expect({ endpoint: label(e), leaked: marks.filter((m) => text.includes(m)) }).toEqual({ endpoint: label(e), leaked: [] });
  });

  test("B's lead deleting a course document on B can't remove A's: 404 and nothing changes", async () => {
    await refused(ENDPOINTS.find((e) => e.method === 'delete' && e.path.endsWith('/documents/:kind')), u.kai, projB, 404);
  });
});

describe('RC-03: ids sent in a body or header, and mixed ids in a path', () => {
  const path = (end) => `/api/projects/:projectId${end}`;
  test("B's lead uploading to B under A's milestone: 400 and nothing changes", async () => {
    await refused(ENDPOINTS.find((e) => e.method === 'post' && e.path.endsWith('/files')), u.kai, projB, 400);
  });

  test("B's lead saving B's objectives with A's objective id: 400 and A's objective is untouched", async () => {
    const e = { method: 'put', path: path('/objectives'), send: json(() => ({ objectives: [{ id: ids.objective, text: 'Hijacked' }] })) };
    await refused(e, u.kai, projB, 400);
  });

  test("A's lead reassigning a proposed task to someone outside A: 400 and nothing changes", async () => {
    const e = { method: 'patch', path: path('/allocation/tasks/:proposedTaskId'), send: json(() => ({ assigneeId: u.kai.id })) };
    await refused(e, u.priya, projA, 400);
  });

  test.each([
    ['edits', 'patch', '', json({ note: 'changed' })],
    ['deletes', 'delete', '', undefined],
    ['downloads', 'get', '/file', undefined],
  ])("Lena %s A's evidence through her own task on B: 404 and nothing changes", async (_, method, end, send) => {
    await refused({ method, path: path(`/tasks/${bTask.id}/evidence/:updateId${end}`), send }, u.lena, projB, 404);
  });
});
