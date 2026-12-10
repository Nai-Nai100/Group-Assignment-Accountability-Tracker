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

// Issue #24 (TMP-16): task status and evidence (US-04, RC-03, RC-07, OQ-05).
jest.setTimeout(120000);

const SECRET = 'test-only-jwt-secret';
const app = createApp({ jwtSecret: SECRET });
const MB = 1024 * 1024;

let mongod;
let priya; // leads A
let lena; // member of A (assignee) and of B
let omar; // member of A
let kai; // leads B only
let projA;
let projB;
let task; // Lena's accepted task on A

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
  const obj = await Objective.create({ projectId: projA._id, text: 'Design a relational schema', status: 'accepted' });
  const draft = await Milestone.create({ projectId: projA._id, title: 'Draft', dueDate: new Date('2027-01-05T00:00:00Z') });
  task = await Task.create({
    projectId: projA._id, milestoneId: draft._id, assigneeId: lena._id, objectiveIds: [obj._id], status: 'active', reason: 'Lena task.',
  });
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
const base = (t = task, p = projA) => `/api/projects/${p.id}/tasks/${t.id || t}`;
const getTask = (u, t, p) => auth(request(app).get(base(t, p)), u);
const setStatus = (u, body, t) => auth(request(app).put(`${base(t)}/status`), u).send(body);
const addLink = (u, body, t) => auth(request(app).post(`${base(t)}/evidence`), u).send(body);
const addFile = (u, bytes, { name = 'notes.txt', note } = {}) => {
  let req = auth(request(app).post(`${base()}/evidence`), u).set('Content-Type', 'application/octet-stream');
  if (name !== null) req = req.set('X-File-Name', encodeURIComponent(name));
  if (note !== undefined) req = req.set('X-Note', encodeURIComponent(note));
  return req.send(bytes);
};
const download = (u, id, t, p) =>
  auth(request(app).get(`${base(t, p)}/evidence/${id}/file`), u)
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
const editNote = (u, id, note) => auth(request(app).patch(`${base()}/evidence/${id}`), u).send({ note });
const remove = (u, id) => auth(request(app).delete(`${base()}/evidence/${id}`), u);
const gridCount = () => mongoose.connection.db.collection('evidence.files').countDocuments();
const LINK = 'https://docs.example.com/schema';
const BYTES = Buffer.from('Schema draft v1 — café\n', 'utf8');

// Testing item 1, AC 1 (US-04, RC-07)
test('a member marks their own task complete with a link; saved with author and server time; a teammate sees it', async () => {
  const before = Date.now();
  expect((await addLink(lena, { link: LINK, note: 'First draft' })).status).toBe(201);
  expect((await setStatus(lena, { progress: 'complete' })).status).toBe(201);
  const after = Date.now();

  const res = await getTask(omar);
  expect(res.status).toBe(200);
  const { task: t } = res.body;
  expect(t.progress).toBe('complete');
  expect(t.canEdit).toBe(false);
  expect(t.assignee).toEqual({ id: lena.id, name: 'Lena' });
  expect(t.updates).toHaveLength(2);
  const [ev, st] = t.updates;
  expect(ev).toMatchObject({ author: { id: lena.id, name: 'Lena' }, mine: false, progress: null, evidence: { kind: 'link', url: LINK }, note: 'First draft' });
  expect(st).toMatchObject({ author: { id: lena.id, name: 'Lena' }, progress: 'complete', evidence: null });
  for (const u of t.updates) {
    const ms = new Date(u.createdAt).getTime();
    expect(ms).toBeGreaterThanOrEqual(before);
    expect(ms).toBeLessThanOrEqual(after);
  }
  expect((await getTask(priya)).body.task.updates).toHaveLength(2); // the lead sees it too
});

// Testing item 2 (RC-07)
test('a client-supplied timestamp is ignored for status changes and evidence', async () => {
  const fake = '2000-01-01T00:00:00.000Z';
  await setStatus(lena, { progress: 'in_progress', createdAt: fake });
  await addLink(lena, { link: LINK, createdAt: fake, authorId: omar.id });
  const records = await ProgressUpdate.find({ taskId: task._id });
  expect(records).toHaveLength(2);
  for (const r of records) {
    expect(r.createdAt.toISOString()).not.toBe(fake);
    expect(Date.now() - r.createdAt.getTime()).toBeLessThan(60000);
    expect(r.authorId.equals(lena._id)).toBe(true);
  }
});

describe('status (PUT /:taskId/status)', () => {
  test('the assignee changes status: 201 and one record; the same status again is 200 with no new record', async () => {
    expect((await setStatus(lena, { progress: 'in_progress' })).status).toBe(201);
    expect((await setStatus(lena, { progress: 'in_progress' })).status).toBe(200);
    expect(await ProgressUpdate.countDocuments({ taskId: task._id })).toBe(1);
    expect((await Task.findById(task._id)).progress).toBe('in_progress');
  });

  test('an invalid status gets 400', async () => {
    expect((await setStatus(lena, { progress: 'done' })).status).toBe(400);
    expect((await setStatus(lena, {})).status).toBe(400);
  });

  test('a teammate or the lead gets 403', async () => {
    expect((await setStatus(omar, { progress: 'complete' })).status).toBe(403);
    expect((await setStatus(priya, { progress: 'complete' })).status).toBe(403);
    expect((await Task.findById(task._id)).progress).toBe('not_started');
  });
});

describe('evidence (POST /:taskId/evidence)', () => {
  test.each(['javascript:alert(1)', 'data:text/html,hi', 'ftp://example.com/x', 'not a link', `https://e.com/${'a'.repeat(2000)}`])(
    'a non-http(s) or over-long link is refused with 400: %s',
    async (link) => {
      expect((await addLink(lena, { link })).status).toBe(400);
      expect(await ProgressUpdate.countDocuments()).toBe(0);
    },
  );

  test('a note over 280 characters gets 400; 280 is accepted', async () => {
    expect((await addLink(lena, { link: LINK, note: 'x'.repeat(281) })).status).toBe(400);
    expect((await addLink(lena, { link: LINK, note: 'x'.repeat(280) })).status).toBe(201);
  });

  test('a teammate or the lead gets 403 for a link or a file', async () => {
    for (const u of [omar, priya]) {
      expect((await addLink(u, { link: LINK })).status).toBe(403);
      expect((await addFile(u, BYTES)).status).toBe(403);
    }
    expect(await ProgressUpdate.countDocuments()).toBe(0);
    expect(await gridCount()).toBe(0);
  });

  // AC 3 (OQ-05): stored in GridFS like course documents
  test('file round trip: upload, then a teammate downloads the same bytes as an attachment', async () => {
    const up = await addFile(lena, BYTES, { name: 'schema draft é.txt', note: 'See section 2' });
    expect(up.status).toBe(201);
    expect(await gridCount()).toBe(1);
    const { task: t } = (await getTask(omar)).body;
    expect(t.updates[0]).toMatchObject({ evidence: { kind: 'file', name: 'schema draft é.txt', size: BYTES.length }, note: 'See section 2' });
    expect(t.updates[0].evidence.fileId).toBeUndefined();

    const res = await download(omar, up.body.update.id);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-disposition']).toMatch(/^attachment; filename\*=UTF-8''schema%20draft%20%C3%A9\.txt$/);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(Buffer.compare(res.body, BYTES)).toBe(0);
  });

  test('a file over 20 MB gets 413 and stores nothing', async () => {
    const res = await addFile(lena, Buffer.alloc(20 * MB + 1, 0x20));
    expect(res.status).toBe(413);
    expect(await gridCount()).toBe(0);
    expect(await ProgressUpdate.countDocuments()).toBe(0);
  });

  test('an empty file or a missing file name gets 400', async () => {
    expect((await addFile(lena, Buffer.alloc(0))).status).toBe(400);
    expect((await addFile(lena, BYTES, { name: null })).status).toBe(400);
    expect(await gridCount()).toBe(0);
  });
});

// Testing item 3, AC 2 (RC-07); owner decisions on Issue #24: evidence is never deleted, note edits are marked.
describe('edit and delete evidence', () => {
  let linkId;
  beforeEach(async () => {
    linkId = (await addLink(lena, { link: LINK, note: 'Original' })).body.update.id;
  });

  test('the author edits the note; editedAt is server time and teammates see it', async () => {
    expect((await getTask(omar)).body.task.updates[0].editedAt).toBeNull();
    const before = Date.now();
    const res = await editNote(lena, linkId, 'Updated');
    expect(res.status).toBe(200);
    expect(res.body.note).toBe('Updated');
    const ms = new Date(res.body.editedAt).getTime();
    expect(ms).toBeGreaterThanOrEqual(before);
    expect(ms).toBeLessThanOrEqual(Date.now());
    const [u] = (await getTask(omar)).body.task.updates;
    expect(u).toMatchObject({ note: 'Updated', editedAt: res.body.editedAt });
  });

  test('a client-sent editedAt (or createdAt) on a note edit is ignored', async () => {
    const fake = '2000-01-01T00:00:00.000Z';
    const original = (await ProgressUpdate.findById(linkId)).createdAt.toISOString();
    const res = await auth(request(app).patch(`${base()}/evidence/${linkId}`), lena).send({ note: 'Updated', editedAt: fake, createdAt: fake });
    expect(res.status).toBe(200);
    expect(res.body.editedAt).not.toBe(fake);
    const record = await ProgressUpdate.findById(linkId);
    expect(record.editedAt.toISOString()).not.toBe(fake);
    expect(Date.now() - record.editedAt.getTime()).toBeLessThan(60000);
    expect(record.createdAt.toISOString()).toBe(original);
  });

  test('the author cannot delete their own evidence: 403 and the record stays', async () => {
    const res = await remove(lena, linkId);
    expect(res.status).toBe(403);
    expect(res.body.error).toBe("Evidence can't be deleted once it is submitted.");
    expect(await ProgressUpdate.findById(linkId)).not.toBeNull();
  });

  test.each([['a teammate', () => omar], ['the lead', () => priya]])('%s editing or deleting gets 403', async (_, who) => {
    expect((await editNote(who(), linkId, 'Hijacked')).status).toBe(403);
    expect((await remove(who(), linkId)).status).toBe(403);
    const record = await ProgressUpdate.findById(linkId);
    expect(record.note).toBe('Original');
    expect(record.editedAt).toBeUndefined();
  });

  test('a note over 280 characters gets 400', async () => {
    expect((await editNote(lena, linkId, 'x'.repeat(281))).status).toBe(400);
  });

  test('a missing record, an invalid id, or a status-only record gets 404', async () => {
    expect((await editNote(lena, new mongoose.Types.ObjectId().toString(), 'x')).status).toBe(404);
    expect((await remove(lena, new mongoose.Types.ObjectId().toString())).status).toBe(404);
    expect((await remove(lena, 'not-an-id')).status).toBe(404);
    const statusId = (await setStatus(lena, { progress: 'in_progress' })).body.update.id;
    expect((await editNote(lena, statusId, 'x')).status).toBe(404);
    expect((await remove(lena, statusId)).status).toBe(404);
  });

  test('a file cannot be deleted by anyone: the GridFS bytes stay and the download still works', async () => {
    const fileId = (await addFile(lena, BYTES)).body.update.id;
    for (const u of [lena, omar, priya]) expect((await remove(u, fileId)).status).toBe(403);
    expect(await gridCount()).toBe(1);
    expect(await ProgressUpdate.findById(fileId)).not.toBeNull();
    const dl = await download(omar, fileId);
    expect(dl.status).toBe(200);
    expect(Buffer.compare(dl.body, BYTES)).toBe(0);
  });
});

// Testing item 4 (RC-03)
describe('another project or task', () => {
  let fileId;
  beforeEach(async () => {
    fileId = (await addFile(lena, BYTES)).body.update.id;
  });

  test('a user from another project gets 404 for the task, the file, and every write', async () => {
    expect((await getTask(kai)).status).toBe(404);
    const dl = await download(kai, fileId);
    expect(dl.status).toBe(404);
    expect(Buffer.compare(dl.body, BYTES)).not.toBe(0);
    expect((await setStatus(kai, { progress: 'complete' })).status).toBe(404);
    expect((await addLink(kai, { link: LINK })).status).toBe(404);
    expect((await editNote(kai, fileId, 'x')).status).toBe(404);
    expect((await remove(kai, fileId)).status).toBe(404);
    expect(await ProgressUpdate.countDocuments()).toBe(1);
  });

  test("a task requested through another project's path gets 404, even for a member of both", async () => {
    expect((await getTask(lena, task, projB)).status).toBe(404);
    expect((await download(lena, fileId, task, projB)).status).toBe(404);
  });

  test('evidence requested under a different task of the same project gets 404', async () => {
    const other = await Task.create({ projectId: projA._id, milestoneId: task.milestoneId, assigneeId: omar._id, status: 'active', reason: 'Omar task.' });
    expect((await download(lena, fileId, other)).status).toBe(404);
  });

  test('a proposed task, an unknown id or an invalid id gets 404', async () => {
    const proposed = await Task.create({ projectId: projA._id, milestoneId: task.milestoneId, assigneeId: lena._id, status: 'proposed', reason: 'P.' });
    expect((await getTask(lena, proposed)).status).toBe(404);
    expect((await setStatus(lena, { progress: 'complete' }, proposed)).status).toBe(404);
    expect((await getTask(lena, new mongoose.Types.ObjectId().toString())).status).toBe(404);
    expect((await getTask(lena, 'not-an-id')).status).toBe(404);
  });
});

test('not signed in gets 401 on every route', async () => {
  const id = (await addLink(lena, { link: LINK })).body.update.id;
  expect((await getTask(null)).status).toBe(401);
  expect((await setStatus(null, { progress: 'complete' })).status).toBe(401);
  expect((await addLink(null, { link: LINK })).status).toBe(401);
  expect((await addFile(null, BYTES)).status).toBe(401);
  expect((await download(null, id)).status).toBe(401);
  expect((await editNote(null, id, 'x')).status).toBe(401);
  expect((await remove(null, id)).status).toBe(401);
});

test('GET returns updates oldest first and marks the caller\'s own records', async () => {
  await setStatus(lena, { progress: 'in_progress' });
  await addLink(lena, { link: LINK });
  await setStatus(lena, { progress: 'complete' });
  const { task: t } = (await getTask(lena)).body;
  expect(t.canEdit).toBe(true);
  expect(t.updates.map((u) => u.progress)).toEqual(['in_progress', null, 'complete']);
  expect(t.updates.every((u) => u.mine)).toBe(true);
  expect(t).toMatchObject({ objective: 'Design a relational schema', reason: 'Lena task.', milestone: { title: 'Draft', dueDate: '2027-01-05T00:00:00.000Z' } });
});

test('GET /mine returns each task\'s progress', async () => {
  await setStatus(lena, { progress: 'in_progress' });
  const res = await auth(request(app).get(`/api/projects/${projA.id}/tasks/mine`), lena);
  expect(res.body.tasks[0].progress).toBe('in_progress');
});
