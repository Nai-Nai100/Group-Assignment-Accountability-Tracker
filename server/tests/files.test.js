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
const SharedFile = require('../src/models/SharedFile');

// Issue #27 (TMP-19), frame D3: shared files by milestone (US-07, RC-03). Any member uploads and downloads;
// nobody deletes (owner decision).
jest.setTimeout(120000);

const SECRET = 'test-only-jwt-secret';
const app = createApp({ jwtSecret: SECRET });
const MB = 1024 * 1024;

let mongod;
let priya; // leads A
let lena; // member on A
let omar; // leads B only
let projA;
let projB;
let m1; // A: "Draft", due first
let m2; // A: "Final", due later
let mEmpty; // A: "Analysis", same due date as Final, sorts before it by title
let mB; // B's milestone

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
  const date = (d) => new Date(`${d}T00:00:00Z`);
  [m2, m1, mEmpty, mB] = await Milestone.create([
    { projectId: projA._id, title: 'Final', dueDate: date('2027-02-01') },
    { projectId: projA._id, title: 'Draft', dueDate: date('2027-01-05') },
    { projectId: projA._id, title: 'Analysis', dueDate: date('2027-02-01') },
    { projectId: projB._id, title: 'Bridge draft', dueDate: date('2027-01-10') },
  ]);
});

afterEach(async () => {
  await Promise.all([User, Project, Membership, Milestone, SharedFile].map((M) => M.deleteMany({})));
  await Promise.all(['sharedFiles.files', 'sharedFiles.chunks'].map((c) => mongoose.connection.db.collection(c).deleteMany({})));
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

const bearer = (u) => `Bearer ${jwt.sign({ sub: u.id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const base = (p) => `/api/projects/${p.id}/files`;
const auth = (req, u) => (u ? req.set('Authorization', bearer(u)) : req);

const BYTES = Buffer.from([0x00, 0xff, 0x10, 0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a]); // binary, any type is allowed

const upload = (p, u, body = BYTES, { name = 'schema.png', milestone = m1, headers = {} } = {}) => {
  let req = request(app).post(base(p)).set('Content-Type', 'application/octet-stream');
  if (name !== null) req = req.set('X-File-Name', encodeURIComponent(name));
  if (milestone !== null) req = req.set('X-Milestone-Id', typeof milestone === 'string' ? milestone : milestone.id);
  for (const [k, v] of Object.entries(headers)) req = req.set(k, v);
  return auth(req, u).send(body);
};
const list = (p, u) => auth(request(app).get(base(p)), u);
const download = (p, u, id) =>
  auth(request(app).get(`${base(p)}/${id}/download`), u)
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
const gridFiles = () => mongoose.connection.db.collection('sharedFiles.files').find().toArray();
const expectNothingStored = async () => {
  expect(await SharedFile.countDocuments()).toBe(0);
  expect(await gridFiles()).toHaveLength(0);
};

describe('upload, list and download (US-07)', () => {
  test('a member uploads to M1: listed under M1 with uploader and time; a teammate downloads the same bytes', async () => {
    const before = Date.now();
    const res = await upload(projA, lena, BYTES, { name: 'schema.png', milestone: m1 });
    expect(res.status).toBe(201);
    expect(res.body.file).toEqual({ id: expect.any(String), name: 'schema.png', size: BYTES.length, uploadedAt: expect.any(String) });

    const listed = await list(projA, priya);
    expect(listed.status).toBe(200);
    const draft = listed.body.milestones.find((m) => m.id === m1.id);
    expect(draft.files).toEqual([
      { id: res.body.file.id, name: 'schema.png', size: BYTES.length, uploader: { id: lena.id, name: 'Lena' }, uploadedAt: res.body.file.uploadedAt },
    ]);
    expect(new Date(draft.files[0].uploadedAt).getTime()).toBeGreaterThanOrEqual(before);
    expect(listed.body.milestones.filter((m) => m.id !== m1.id).every((m) => m.files.length === 0)).toBe(true);

    const dl = await download(projA, priya, res.body.file.id);
    expect(dl.status).toBe(200);
    expect(Buffer.compare(dl.body, BYTES)).toBe(0);
  });

  test('bytes are in the sharedFiles GridFS bucket; the list never exposes the GridFS fileId', async () => {
    await upload(projA, lena);
    const [meta] = await SharedFile.find().lean();
    const files = await gridFiles();
    expect(files.map((f) => String(f._id))).toEqual([String(meta.fileId)]);
    const body = JSON.stringify((await list(projA, lena)).body);
    expect(body).not.toContain(String(meta.fileId));
    expect(body).not.toMatch(/fileId/);
  });

  test('every milestone is listed by due date then title, including empty ones; files oldest first', async () => {
    const a = await upload(projA, priya, BYTES, { name: 'first.txt', milestone: m2 });
    const b = await upload(projA, lena, BYTES, { name: 'second.txt', milestone: m2 });
    const res = await list(projA, lena);
    expect(res.body.milestones.map((m) => [m.title, m.dueDate.slice(0, 10), m.files.length])).toEqual([
      ['Draft', '2027-01-05', 0],
      ['Analysis', '2027-02-01', 0],
      ['Final', '2027-02-01', 2],
    ]);
    expect(res.body.milestones[2].files.map((f) => [f.id, f.uploader.name])).toEqual([
      [a.body.file.id, 'Priya'],
      [b.body.file.id, 'Lena'],
    ]);
    expect(res.body.milestones.find((m) => m.id === mEmpty.id).files).toEqual([]);
  });

  test('download headers: octet-stream attachment, UTF-8 file name, nosniff, private no-store', async () => {
    const name = 'Résumé – notes.html';
    const { body } = await upload(projA, lena, Buffer.from('<script>alert(1)</script>'), { name });
    const res = await download(projA, priya, body.file.id);
    expect(res.headers['content-type']).toBe('application/octet-stream');
    expect(res.headers['content-disposition']).toBe(`attachment; filename*=UTF-8''${encodeURIComponent(name)}`);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  test('a client-supplied uploader or time is ignored', async () => {
    const res = await upload(projA, lena, BYTES, {
      headers: { 'X-Uploaded-By': priya.id, 'X-Uploaded-At': '2000-01-01T00:00:00Z', 'X-Uploader': 'Priya' },
    });
    expect(res.status).toBe(201);
    const stored = await SharedFile.findById(res.body.file.id).lean();
    expect(String(stored.uploadedBy)).toBe(lena.id);
    expect(Math.abs(stored.uploadedAt.getTime() - Date.now())).toBeLessThan(60000);
    const [file] = (await list(projA, lena)).body.milestones.find((m) => m.id === m1.id).files;
    expect(file.uploader).toEqual({ id: lena.id, name: 'Lena' });
  });

  test('a file of exactly 20 MB is accepted', async () => {
    const res = await upload(projA, lena, Buffer.alloc(20 * MB, 1));
    expect(res.status).toBe(201);
    expect(res.body.file.size).toBe(20 * MB);
  });
});

describe('upload validation', () => {
  test('over 20 MB returns 413 and nothing is stored', async () => {
    const res = await upload(projA, lena, Buffer.alloc(20 * MB + 1, 1));
    expect(res.status).toBe(413);
    expect(res.body.error).toBe('The file is larger than 20 MB.');
    await expectNothingStored();
  });

  test('an empty body returns 400', async () => {
    const res = await upload(projA, lena, Buffer.alloc(0));
    expect(res.status).toBe(400);
    await expectNothingStored();
  });

  test.each([
    ['missing name', null],
    ['empty name', ''],
    ['name over 200 characters', `${'x'.repeat(197)}.txt`],
  ])('%s returns 400', async (_, name) => {
    expect((await upload(projA, lena, BYTES, { name })).status).toBe(400);
    await expectNothingStored();
  });

  test('a badly encoded name returns 400', async () => {
    const res = await auth(request(app).post(base(projA)), lena)
      .set('Content-Type', 'application/octet-stream')
      .set('X-File-Name', '%E0%A4%A')
      .set('X-Milestone-Id', m1.id)
      .send(BYTES);
    expect(res.status).toBe(400);
    await expectNothingStored();
  });

  test('a folder path in the name is stripped', async () => {
    const res = await upload(projA, lena, BYTES, { name: 'C:\\Users\\me\\plan.txt' });
    expect(res.body.file.name).toBe('plan.txt');
  });

  test.each([
    ['missing', () => null],
    ['not an ObjectId', () => 'nope'],
    ['unknown', () => new mongoose.Types.ObjectId().toString()],
    ["from another project", () => mB.id],
  ])('a %s milestone returns 400 with a clear message', async (_, milestone) => {
    const res = await upload(projA, lena, BYTES, { milestone: milestone() });
    expect(res.status).toBe(400);
    expect(res.body.error).toBe('Choose one of this project’s milestones.');
    await expectNothingStored();
  });
});

describe('access control (RC-02, RC-03)', () => {
  test('no token: list, upload and download all get 401', async () => {
    const { body } = await upload(projA, lena);
    const responses = [await list(projA), await upload(projA, null), await download(projA, null, body.file.id)];
    expect(responses.map((r) => r.status)).toEqual([401, 401, 401]);
    expect(await SharedFile.countDocuments()).toBe(1);
  });

  test("another project's user downloading by id gets 404 through this project's path and their own", async () => {
    const { body } = await upload(projA, lena, Buffer.from('secret plan'), { name: 'secret.txt' });
    for (const res of [await download(projA, omar, body.file.id), await download(projB, omar, body.file.id)]) {
      expect(res.status).toBe(404);
      expect(res.body.toString()).not.toMatch(/secret/);
    }
  });

  test("another project's user gets 404 for the list and for uploads, with nothing leaked or stored", async () => {
    await upload(projA, lena, BYTES, { name: 'secret.txt' });
    const res = await list(projA, omar);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toMatch(/secret|Draft/);
    expect((await upload(projA, omar, BYTES, { milestone: m1 })).status).toBe(404);
    expect((await upload(projB, omar, BYTES, { milestone: m1 })).status).toBe(400); // A's milestone via B
    expect(await SharedFile.countDocuments()).toBe(1);
    expect((await list(projB, omar)).body.milestones.map((m) => [m.title, m.files])).toEqual([['Bridge draft', []]]);
  });

  test('an unknown or invalid file id gets 404', async () => {
    expect((await download(projA, lena, new mongoose.Types.ObjectId().toString())).status).toBe(404);
    expect((await download(projA, lena, 'not-an-id')).status).toBe(404);
  });

  test('a team member (not lead) can list, upload and download: no lead-only actions', async () => {
    const { status, body } = await upload(projA, lena);
    expect(status).toBe(201);
    expect((await list(projA, lena)).status).toBe(200);
    expect((await download(projA, lena, body.file.id)).status).toBe(200);
  });
});

describe('no delete (owner decision, Issue #27)', () => {
  test('DELETE /:fileId gets 404 for the uploader and the lead, and the file remains', async () => {
    const { body } = await upload(projA, lena);
    for (const u of [lena, priya]) {
      expect((await auth(request(app).delete(`${base(projA)}/${body.file.id}`), u)).status).toBe(404);
    }
    expect(await SharedFile.countDocuments()).toBe(1);
    expect(await gridFiles()).toHaveLength(1);
    expect(Buffer.compare((await download(projA, priya, body.file.id)).body, BYTES)).toBe(0);
  });
});
