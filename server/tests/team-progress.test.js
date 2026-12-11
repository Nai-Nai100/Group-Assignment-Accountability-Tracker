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

// Issue #25 (TMP-17): whole-team progress view, frame B9 (US-13, RC-03, RC-06).
jest.setTimeout(120000);

const SECRET = 'test-only-jwt-secret';
const app = createApp({ jwtSecret: SECRET });

let mongod;
let priya; // leads A
let lena; // member of A and of B
let omar; // member of A
let kai; // leads B only
let projA;
let projB;
let draft;
let final;
let analysis;
let obj;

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
  // Join order on A: Priya, Lena, Omar.
  for (const [u, p, role] of [[priya, projA, 'lead'], [lena, projA, 'member'], [omar, projA, 'member'], [kai, projB, 'lead'], [lena, projB, 'member']]) {
    await Membership.create({ userId: u._id, projectId: p._id, role });
  }
  obj = await Objective.create({ projectId: projA._id, text: 'Design a relational schema', status: 'accepted' });
  final = await Milestone.create({ projectId: projA._id, title: 'Final', dueDate: new Date('2027-02-01T00:00:00Z') });
  draft = await Milestone.create({ projectId: projA._id, title: 'Draft', dueDate: new Date('2027-01-05T00:00:00Z') });
  analysis = await Milestone.create({ projectId: projA._id, title: 'Analysis', dueDate: new Date('2027-01-05T00:00:00Z') });
});

afterEach(async () => {
  await Promise.all([User, Project, Membership, Milestone, Objective, Task, ProgressUpdate].map((M) => M.deleteMany({})));
  await Promise.all(['evidence.files', 'evidence.chunks'].map((c) => mongoose.connection.db.collection(c).deleteMany({})));
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

const bearer = (u) => `Bearer ${jwt.sign({ sub: u.id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const auth = (req, u) => (u ? req.set('Authorization', bearer(u)) : req);
const progress = (u, p = projA) => auth(request(app).get(`/api/projects/${p.id || p}/tasks`), u);
const taskUrl = (t, p = projA) => `/api/projects/${p.id}/tasks/${t.id}`;
const setStatus = (u, t, value) => auth(request(app).put(`${taskUrl(t)}/status`), u).send({ progress: value });
const addLink = (u, t, link, note = '') => auth(request(app).post(`${taskUrl(t)}/evidence`), u).send({ link, note });
const addFile = (u, t, bytes, name, note = '') =>
  auth(request(app).post(`${taskUrl(t)}/evidence`), u)
    .set('Content-Type', 'application/octet-stream')
    .set('X-File-Name', encodeURIComponent(name))
    .set('X-Note', encodeURIComponent(note))
    .send(bytes);
const download = (u, t, id) =>
  auth(request(app).get(`${taskUrl(t)}/evidence/${id}/file`), u)
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
const makeTask = (assignee, milestone, over = {}) =>
  Task.create({
    projectId: projA._id, milestoneId: milestone._id, assigneeId: assignee._id, objectiveIds: [obj._id],
    status: 'active', reason: `${assignee.name} reason.`, ...over,
  });
const LINK = 'https://docs.example.com/schema';
const BYTES = Buffer.from('Schema draft v1\n', 'utf8');

// Testing item 1, AC 1 and AC 2 (US-13, SDD 6.3)
test('mixed task states: each task is under the right milestone with progress, assignee, reason and working evidence', async () => {
  // Created out of join order, so the response must re-order them.
  const omarDraft = await makeTask(omar, draft);
  const lenaDraft = await makeTask(lena, draft);
  const priyaDraft = await makeTask(priya, draft);
  const lenaFinal = await makeTask(lena, final);
  const omarAnalysis = await makeTask(omar, analysis);

  expect((await addLink(lena, lenaDraft, LINK, 'secret note')).status).toBe(201);
  const file = await addFile(lena, lenaDraft, BYTES, 'schema.txt', 'file note');
  expect(file.status).toBe(201);
  expect((await setStatus(lena, lenaDraft, 'complete')).status).toBe(201);
  expect((await setStatus(omar, omarDraft, 'in_progress')).status).toBe(201);
  expect((await setStatus(omar, omarAnalysis, 'complete')).status).toBe(201);

  const res = await progress(priya);
  expect(res.status).toBe(200);
  expect(res.body.accepted).toBe(true);
  // Sorted by due date, then title.
  expect(res.body.milestones.map((m) => m.title)).toEqual(['Analysis', 'Draft', 'Final']);
  const [a, d, f] = res.body.milestones;
  expect(d).toMatchObject({ id: draft.id, dueDate: '2027-01-05T00:00:00.000Z' });

  // Member join order within a milestone.
  expect(d.tasks.map((t) => t.id)).toEqual([priyaDraft.id, lenaDraft.id, omarDraft.id]);
  const [p, l, o] = d.tasks;
  expect(p).toMatchObject({ progress: 'not_started', assignee: { id: priya.id, name: 'Priya' }, reason: 'Priya reason.', objective: 'Design a relational schema', evidence: [] });
  expect(l).toMatchObject({ progress: 'complete', assignee: { id: lena.id, name: 'Lena' }, reason: 'Lena reason.' });
  expect(o).toMatchObject({ progress: 'in_progress', assignee: { id: omar.id, name: 'Omar' }, evidence: [] });
  expect(a.tasks.map((t) => [t.id, t.progress])).toEqual([[omarAnalysis.id, 'complete']]);
  expect(f.tasks.map((t) => [t.id, t.progress])).toEqual([[lenaFinal.id, 'not_started']]);

  // Evidence oldest first; the link is the submitted URL and the file downloads through the existing endpoint.
  expect(l.evidence).toHaveLength(2);
  expect(l.evidence[0]).toEqual({ id: expect.any(String), kind: 'link', url: LINK, createdAt: expect.any(String) });
  expect(l.evidence[1]).toEqual({ id: file.body.update.id, kind: 'file', name: 'schema.txt', createdAt: expect.any(String) });
  const dl = await download(omar, lenaDraft, l.evidence[1].id);
  expect(dl.status).toBe(200);
  expect(Buffer.compare(dl.body, BYTES)).toBe(0);
});

test('status-only records are not evidence; no fileId or note is exposed', async () => {
  const t = await makeTask(lena, draft);
  await setStatus(lena, t, 'in_progress');
  await addFile(lena, t, BYTES, 'schema.txt', 'private note');
  await addLink(lena, t, LINK, 'another note');
  await setStatus(lena, t, 'complete');
  const res = await progress(omar);
  const [ev1, ev2] = res.body.milestones[0].tasks[0].evidence;
  expect(res.body.milestones[0].tasks[0].evidence).toHaveLength(2);
  expect(ev1.kind).toBe('file');
  expect(ev2.kind).toBe('link');
  const text = JSON.stringify(res.body);
  expect(text).not.toMatch(/fileId|note|private note|another note|"size"/);
});

// RC-06: proposals never appear
test('proposed tasks are excluded, and milestones with no accepted task are left out', async () => {
  await makeTask(lena, draft);
  await makeTask(omar, draft, { status: 'proposed' });
  await makeTask(omar, final, { status: 'proposed' });
  const res = await progress(priya);
  expect(res.body.milestones.map((m) => m.title)).toEqual(['Draft']);
  expect(res.body.milestones[0].tasks.map((t) => t.assignee.name)).toEqual(['Lena']);
});

test('no allocation, or only a proposal, gives { accepted: false, milestones: [] }', async () => {
  expect((await progress(priya)).body).toEqual({ accepted: false, milestones: [] });
  await makeTask(lena, draft, { status: 'proposed' });
  expect((await progress(priya)).body).toEqual({ accepted: false, milestones: [] });
});

test('a plain member can read the whole team progress', async () => {
  await makeTask(priya, draft);
  await makeTask(lena, draft);
  const res = await progress(omar);
  expect(res.status).toBe(200);
  expect(res.body.milestones[0].tasks.map((t) => t.assignee.name)).toEqual(['Priya', 'Lena']);
});

describe('negative (RC-03)', () => {
  // Testing item 2
  test("another project's user gets 404 for this project's progress", async () => {
    await makeTask(lena, draft);
    const res = await progress(kai, projA);
    expect(res.status).toBe(404);
    expect(res.body.milestones).toBeUndefined();
  });

  test('a user on both projects only sees the requested project', async () => {
    await makeTask(lena, draft);
    const bMs = await Milestone.create({ projectId: projB._id, title: 'Bridge plan', dueDate: new Date('2027-03-01T00:00:00Z') });
    const bTask = await Task.create({ projectId: projB._id, milestoneId: bMs._id, assigneeId: lena._id, objectiveIds: [], status: 'active', reason: 'B reason.' });
    await ProgressUpdate.create({ projectId: projB._id, taskId: bTask._id, authorId: lena._id, evidence: { kind: 'link', url: 'https://b.example.com/plan' }, createdAt: new Date() });

    const a = await progress(lena, projA);
    expect(a.body.milestones.map((m) => m.title)).toEqual(['Draft']);
    expect(JSON.stringify(a.body)).not.toMatch(/Bridge plan|B reason|b\.example\.com/);
    const b = await progress(lena, projB);
    expect(b.body.milestones.map((m) => m.title)).toEqual(['Bridge plan']);
    expect(b.body.milestones[0].tasks[0].evidence.map((e) => e.url)).toEqual(['https://b.example.com/plan']);
    expect(JSON.stringify(b.body)).not.toMatch(/Draft|Lena reason/);
  });

  test('no token gets 401', async () => {
    expect((await progress(null)).status).toBe(401);
  });

  test('an invalid or unknown project id gets 404', async () => {
    expect((await progress(priya, 'not-an-id')).status).toBe(404);
    expect((await progress(priya, new mongoose.Types.ObjectId().toString())).status).toBe(404);
  });
});
