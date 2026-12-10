const http = require('http');
const mongoose = require('mongoose');
const request = require('supertest');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('../src/app');
const User = require('../src/models/User');
const Project = require('../src/models/Project');
const Membership = require('../src/models/Membership');
const CourseDocument = require('../src/models/CourseDocument');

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
  jest.restoreAllMocks();
  await Promise.all([User, Project, Membership, CourseDocument].map((M) => M.deleteMany({})));
  await Promise.all(['courseDocuments.files', 'courseDocuments.chunks'].map((c) => mongoose.connection.db.collection(c).deleteMany({})));
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

const bearer = (u) => `Bearer ${jwt.sign({ sub: u.id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const base = (p) => `/api/projects/${p.id}/documents`;
const auth = (req, u) => (u ? req.set('Authorization', bearer(u)) : req);

const PDF = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\n%%EOF\n');
const TEXT = Buffer.from('Learning objectives: café, naïve résumé.\n', 'utf8');

const upload = (p, u, kind, body, { type = 'application/pdf', name = 'prompt.pdf' } = {}) => {
  let req = request(app).put(`${base(p)}/${kind}`);
  if (type) req = req.set('Content-Type', type);
  if (name !== null) req = req.set('X-File-Name', encodeURIComponent(name));
  return auth(req, u).send(body);
};
const list = (p, u) => auth(request(app).get(base(p)), u);
const download = (p, u, kind) =>
  auth(request(app).get(`${base(p)}/${kind}/file`), u)
    .buffer(true)
    .parse((res, cb) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => cb(null, Buffer.concat(chunks)));
    });
const notes = (p, u, body) => auth(request(app).put(`${base(p)}/notes`), u).send(body);
const gridFiles = () => mongoose.connection.db.collection('courseDocuments.files').find().toArray();

describe('upload and list (US-09, OQ-05)', () => {
  test('lead uploads both documents; bytes are in GridFS, metadata in MongoDB, both listed for that project', async () => {
    const a = await upload(projA, priya, 'assignment', PDF, { name: 'prompt.pdf' });
    const s = await upload(projA, priya, 'syllabus', TEXT, { type: 'text/plain', name: 'syllabus.txt' });
    expect(a.status).toBe(201);
    expect(s.status).toBe(201);
    expect(s.body.document).toEqual({
      kind: 'syllabus', name: 'syllabus.txt', contentType: 'text/plain', size: TEXT.length, uploadedAt: expect.any(String),
    });

    const docs = await CourseDocument.find({ projectId: projA._id }).lean();
    expect(docs).toHaveLength(2);
    const files = await gridFiles();
    expect(files.map((f) => String(f._id)).sort()).toEqual(docs.map((d) => String(d.fileId)).sort());
    expect(docs.every((d) => String(d.uploadedBy) === priya.id)).toBe(true);

    const res = await list(projA, lena); // any member can list
    expect(res.status).toBe(200);
    expect(res.body.documents.map((d) => [d.kind, d.name, d.contentType, d.size])).toEqual([
      ['assignment', 'prompt.pdf', 'application/pdf', PDF.length],
      ['syllabus', 'syllabus.txt', 'text/plain', TEXT.length],
    ]);
    expect(JSON.stringify(res.body)).not.toMatch(/fileId|uploadedBy/);
    expect((await list(projB, omar)).body.documents).toEqual([]);
  });

  test('download returns identical bytes with safe headers', async () => {
    await upload(projA, priya, 'syllabus', TEXT, { type: 'text/plain', name: 'Syllabus – fall.txt' });
    const res = await download(projA, lena, 'syllabus');
    expect(res.status).toBe(200);
    expect(Buffer.compare(res.body, TEXT)).toBe(0);
    expect(res.headers['content-type']).toMatch(/^text\/plain/);
    expect(res.headers['content-length']).toBe(String(TEXT.length));
    expect(res.headers['content-disposition']).toBe(`attachment; filename*=UTF-8''${encodeURIComponent('Syllabus – fall.txt')}`);
    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['cache-control']).toBe('private, no-store');
  });

  test('re-upload replaces the document (200) and deletes the old GridFS bytes', async () => {
    await upload(projA, priya, 'assignment', PDF, { name: 'v1.pdf' });
    const [oldFile] = await gridFiles();
    const v2 = Buffer.concat([PDF, Buffer.from('% version 2\n')]);
    const res = await upload(projA, priya, 'assignment', v2, { name: 'v2.pdf' });
    expect(res.status).toBe(200);
    expect(res.body.document.name).toBe('v2.pdf');
    const files = await gridFiles();
    expect(files).toHaveLength(1);
    expect(String(files[0]._id)).not.toBe(String(oldFile._id));
    expect(await mongoose.connection.db.collection('courseDocuments.chunks').countDocuments({ files_id: oldFile._id })).toBe(0);
    expect(await CourseDocument.countDocuments()).toBe(1);
    expect(Buffer.compare((await download(projA, priya, 'assignment')).body, v2)).toBe(0);
  });

  test('a failure after writing to GridFS removes the new file', async () => {
    jest.spyOn(CourseDocument, 'findOneAndUpdate').mockRejectedValueOnce(new Error('boom'));
    const res = await upload(projA, priya, 'assignment', PDF);
    expect(res.status).toBe(500);
    expect(await gridFiles()).toHaveLength(0);
    expect(await CourseDocument.countDocuments()).toBe(0);
  });

  test('a file of exactly 20 MB is accepted', async () => {
    const big = Buffer.alloc(20 * MB, 0x20);
    PDF.copy(big);
    const res = await upload(projA, priya, 'assignment', big);
    expect(res.status).toBe(201);
    expect(res.body.document.size).toBe(20 * MB);
  });
});

describe('upload validation', () => {
  const expectNothingStored = async () => {
    expect(await CourseDocument.countDocuments()).toBe(0);
    expect(await gridFiles()).toHaveLength(0);
  };

  test('over 20 MB returns 413 with a clear message', async () => {
    const res = await upload(projA, priya, 'assignment', Buffer.concat([PDF, Buffer.alloc(20 * MB)]));
    expect(res.status).toBe(413);
    expect(res.body.error).toBe('The file is larger than 20 MB.');
    await expectNothingStored();
  });

  test.each([
    ['Word document', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'],
    ['image', 'image/png'],
    ['JSON', 'application/json'],
  ])('%s content type returns 415', async (_, type) => {
    const res = await upload(projA, priya, 'assignment', PDF, { type });
    expect(res.status).toBe(415);
    await expectNothingStored();
  });

  test.each([
    ['empty file', Buffer.alloc(0), 'application/pdf'],
    ['PDF without the %PDF- header', Buffer.from('hello world'), 'application/pdf'],
    ['text with a NUL byte', Buffer.from('abc\u0000def'), 'text/plain'],
    ['text that is not valid UTF-8', Buffer.from([0x68, 0x69, 0xff, 0xfe, 0x21]), 'text/plain'],
    ['PDF bytes sent as text/plain with NUL', Buffer.concat([PDF, Buffer.from([0])]), 'text/plain'],
  ])('%s returns 400', async (_, body, type) => {
    const res = await upload(projA, priya, 'assignment', body, { type });
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual(expect.any(String));
    await expectNothingStored();
  });

  test.each([
    ['missing name', null],
    ['empty name', ''],
    ['name over 200 characters', `${'x'.repeat(197)}.pdf`],
    ['only control characters', '\u0001\u0002'],
    ['only a folder path', 'folder/'],
  ])('%s returns 400', async (_, name) => {
    const res = await upload(projA, priya, 'assignment', PDF, { name });
    expect(res.status).toBe(400);
    await expectNothingStored();
  });

  test('a badly encoded name returns 400', async () => {
    const res = await auth(request(app).put(`${base(projA)}/assignment`), priya)
      .set('Content-Type', 'application/pdf')
      .set('X-File-Name', '%E0%A4%A')
      .send(PDF);
    expect(res.status).toBe(400);
    await expectNothingStored();
  });

  test('folder path and control characters are stripped from the name; 200 characters is accepted', async () => {
    const res = await upload(projA, priya, 'assignment', PDF, { name: 'C:\\Users\\me\\brief\u0007.pdf' });
    expect(res.status).toBe(201);
    expect(res.body.document.name).toBe('brief.pdf');
    const long = `${'x'.repeat(196)}.pdf`;
    expect((await upload(projA, priya, 'syllabus', PDF, { name: long })).body.document.name).toBe(long);
  });

  test('unknown kind returns 404 for upload and download', async () => {
    expect((await upload(projA, priya, 'homework', PDF)).status).toBe(404);
    expect((await download(projA, priya, 'homework')).status).toBe(404);
    await expectNothingStored();
  });

  test('download with nothing uploaded returns 404', async () => {
    expect((await download(projA, priya, 'assignment')).status).toBe(404);
  });
});

describe('access control (RC-02, RC-03, RC-08)', () => {
  test('a team member upload gets 403 and nothing is stored (no GridFS file either)', async () => {
    const res = await upload(projA, lena, 'assignment', PDF);
    expect(res.status).toBe(403);
    expect(await CourseDocument.countDocuments()).toBe(0);
    expect(await gridFiles()).toHaveLength(0);
  });

  test('a team member is refused before the body is read (403, not 413, 415 or 400)', async () => {
    // Announce a 21 MB body but send only a few bytes: the server must answer without waiting for the rest.
    const server = app.listen(0);
    try {
      const status = await new Promise((resolve, reject) => {
        const req = http.request(
          {
            port: server.address().port,
            method: 'PUT',
            path: `${base(projA)}/assignment`,
            headers: { Authorization: bearer(lena), 'Content-Type': 'application/pdf', 'Content-Length': 21 * MB, 'X-File-Name': 'a.pdf' },
          },
          (res) => {
            res.resume();
            resolve(res.statusCode);
            req.destroy();
          },
        );
        req.on('error', (e) => (e.code === 'ECONNRESET' ? null : reject(e)));
        req.write(PDF);
      });
      expect(status).toBe(403);
    } finally {
      server.close();
    }
    expect((await upload(projA, lena, 'assignment', PDF, { type: 'image/png' })).status).toBe(403);
    expect((await upload(projA, lena, 'assignment', PDF, { name: '' })).status).toBe(403);
  });

  test('a member of another project gets 404 for list, download and upload, with no data leaked', async () => {
    await upload(projA, priya, 'assignment', PDF, { name: 'secret-prompt.pdf' });
    await notes(projA, priya, { text: 'Secret professor note' });

    const responses = [
      await list(projA, omar),
      await download(projA, omar, 'assignment'),
      await upload(projA, omar, 'assignment', Buffer.from('%PDF-overwrite')),
      await upload(projA, omar, 'syllabus', PDF),
      await notes(projA, omar, { text: 'hijack' }),
    ];
    for (const res of responses) {
      expect(res.status).toBe(404);
      expect(res.body.toString()).not.toMatch(/secret|PDF/i);
      expect(JSON.stringify(res.body)).not.toMatch(/secret|PDF/i);
    }
    expect(await CourseDocument.countDocuments()).toBe(1);
    expect(await gridFiles()).toHaveLength(1);
    expect((await Project.findById(projA._id).lean()).profNote.text).toBe('Secret professor note');
  });

  test('no token returns 401 on every route', async () => {
    const responses = [
      await list(projA),
      await download(projA, null, 'assignment'),
      await upload(projA, null, 'assignment', PDF),
      await notes(projA, null, { text: 'x' }),
    ];
    expect(responses.map((r) => r.status)).toEqual([401, 401, 401, 401]);
    expect(await gridFiles()).toHaveLength(0);
  });
});

describe('professor notes', () => {
  test('lead saves trimmed notes; members see them in the list', async () => {
    const res = await notes(projA, priya, { text: '  Every member writes one API route.  ' });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ profNote: 'Every member writes one API route.' });
    const project = await Project.findById(projA._id).lean();
    expect(project.profNote.text).toBe('Every member writes one API route.');
    expect(String(project.profNote.updatedBy)).toBe(priya.id);
    expect((await list(projA, lena)).body.profNote).toBe('Every member writes one API route.');
  });

  test('2000 characters is accepted; 2001 returns 400', async () => {
    expect((await notes(projA, priya, { text: 'x'.repeat(2000) })).status).toBe(200);
    expect((await notes(projA, priya, { text: 'y'.repeat(2001) })).status).toBe(400);
    expect((await Project.findById(projA._id).lean()).profNote.text).toBe('x'.repeat(2000));
  });

  test.each([
    ['missing text', {}],
    ['non-string text', { text: 42 }],
  ])('%s returns 400', async (_, body) => {
    expect((await notes(projA, priya, body)).status).toBe(400);
  });

  test('a team member gets 403 and the notes are unchanged', async () => {
    await notes(projA, priya, { text: 'Original' });
    const res = await notes(projA, lena, { text: 'Changed' });
    expect(res.status).toBe(403);
    expect((await Project.findById(projA._id).lean()).profNote.text).toBe('Original');
  });

  test('list returns an empty note when none was saved', async () => {
    expect((await list(projA, priya)).body).toEqual({ documents: [], profNote: '' });
  });
});

describe('delete (Issue #69, RC-02, RC-03)', () => {
  const Objective = require('../src/models/Objective');
  const remove = (p, u, kind) => auth(request(app).delete(`${base(p)}/${kind}`), u);
  const seedBoth = async () => {
    await upload(projA, priya, 'assignment', PDF, { name: 'prompt.pdf' });
    await upload(projA, priya, 'syllabus', TEXT, { type: 'text/plain', name: 'syllabus.txt' });
  };
  const kinds = async () => (await CourseDocument.find({ projectId: projA._id }).lean()).map((d) => d.kind).sort();

  afterEach(() => Objective.deleteMany({}));

  test('lead deletes a document: 200, metadata and GridFS bytes are gone, download gets 404', async () => {
    await seedBoth();
    const { fileId } = await CourseDocument.findOne({ projectId: projA._id, kind: 'assignment' }).lean();
    const res = await remove(projA, priya, 'assignment');
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ deleted: 'assignment' });
    expect(await kinds()).toEqual(['syllabus']);
    expect(await mongoose.connection.db.collection('courseDocuments.files').countDocuments({ _id: fileId })).toBe(0);
    expect(await mongoose.connection.db.collection('courseDocuments.chunks').countDocuments({ files_id: fileId })).toBe(0);
    expect((await download(projA, priya, 'assignment')).status).toBe(404);
    expect((await list(projA, priya)).body.documents.map((d) => d.kind)).toEqual(['syllabus']);
  });

  test('the other document kind is untouched', async () => {
    await seedBoth();
    await remove(projA, priya, 'assignment');
    expect(await gridFiles()).toHaveLength(1);
    expect(Buffer.compare((await download(projA, lena, 'syllabus')).body, TEXT)).toBe(0);
  });

  test('extracted objectives are untouched', async () => {
    await seedBoth();
    await Objective.create([
      { projectId: projA._id, text: 'Draft objective.' },
      { projectId: projA._id, text: 'Accepted objective.', status: 'accepted' },
    ]);
    await remove(projA, priya, 'syllabus');
    const left = await Objective.find({ projectId: projA._id }).sort({ text: 1 }).lean();
    expect(left.map((o) => [o.text, o.status])).toEqual([
      ['Accepted objective.', 'accepted'],
      ['Draft objective.', 'draft'],
    ]);
  });

  test('a team member gets 403 and the document stays', async () => {
    await seedBoth();
    expect((await remove(projA, lena, 'assignment')).status).toBe(403);
    expect(await kinds()).toEqual(['assignment', 'syllabus']);
    expect(await gridFiles()).toHaveLength(2);
  });

  test('a user from another project (even its lead) gets 404 and the document stays', async () => {
    await seedBoth();
    const res = await remove(projA, omar, 'assignment');
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toMatch(/prompt/i);
    expect(await kinds()).toEqual(['assignment', 'syllabus']);
    expect(await gridFiles()).toHaveLength(2);
  });

  test("project B's lead deleting through project B's URL cannot reach project A's document", async () => {
    await seedBoth();
    expect((await remove(projB, omar, 'assignment')).status).toBe(404);
    expect(await kinds()).toEqual(['assignment', 'syllabus']);
    expect(await gridFiles()).toHaveLength(2);
  });

  test('no token gets 401 and the document stays', async () => {
    await seedBoth();
    expect((await remove(projA, null, 'assignment')).status).toBe(401);
    expect(await kinds()).toEqual(['assignment', 'syllabus']);
  });

  test('an unknown kind gets 404', async () => {
    await seedBoth();
    expect((await remove(projA, priya, 'homework')).status).toBe(404);
    expect(await kinds()).toEqual(['assignment', 'syllabus']);
  });

  test('deleting a missing document gets 404', async () => {
    expect((await remove(projA, priya, 'assignment')).status).toBe(404);
    await upload(projA, priya, 'assignment', PDF);
    expect((await remove(projA, priya, 'assignment')).status).toBe(200);
    expect((await remove(projA, priya, 'assignment')).status).toBe(404);
  });

  test('an already-missing GridFS file still deletes the metadata', async () => {
    await upload(projA, priya, 'assignment', PDF);
    const { fileId } = await CourseDocument.findOne({ kind: 'assignment' }).lean();
    await CourseDocument.bucket().delete(fileId);
    expect((await remove(projA, priya, 'assignment')).status).toBe(200);
    expect(await CourseDocument.countDocuments()).toBe(0);
  });
});
