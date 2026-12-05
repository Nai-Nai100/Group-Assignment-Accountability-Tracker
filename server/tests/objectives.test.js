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
const Objective = require('../src/models/Objective');
const { documentText, ENDPOINT, MODEL } = require('../src/extraction');

// Issue #18 (TMP-10). Every test uses a SYNTHETIC syllabus and a MOCKED Gemini: the real API is never called.
jest.setTimeout(120000);

const SECRET = 'test-only-jwt-secret';
const KEY = 'test-only-gemini-key';
const app = createApp({ jwtSecret: SECRET, geminiApiKey: KEY });
const appNoKey = createApp({ jwtSecret: SECRET });

// --- Synthetic course documents (made up for these tests) ---
const SYLLABUS_LINES = [
  'CSCI 9999 Imaginary Systems - Syllabus',
  'Learning objectives. By the end of the course students will be able to:',
  '1. Design a relational schema for a small application.',
  '2. Write unit tests for a REST API.',
  '3. Explain the trade-offs of caching strategies.',
];
const SYLLABUS_TXT = SYLLABUS_LINES.join('\n');
const ASSIGNMENT_TXT = 'Group project: build a library booking web app and present a live demo.';
const NOTES = 'Every member must write at least one API route.';
// The hand-written list of objectives expected for the synthetic syllabus.
const EXPECTED = [
  'Design a relational schema for a small application.',
  'Write unit tests for a REST API.',
  'Explain the trade-offs of caching strategies.',
];

// A minimal, valid one-page PDF with one line of text per entry (Helvetica, uncompressed content stream).
function makePdf(lines) {
  const esc = (s) => s.replace(/[\\()]/g, (c) => `\\${c}`);
  const stream = `BT /F1 12 Tf 72 720 Td 14 TL ${lines.map((l) => `(${esc(l)}) Tj T*`).join(' ')} ET`;
  const objs = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let out = '%PDF-1.4\n';
  const offsets = [];
  objs.forEach((o, i) => {
    offsets.push(Buffer.byteLength(out, 'latin1'));
    out += `${i + 1} 0 obj\n${o}\nendobj\n`;
  });
  const xref = Buffer.byteLength(out, 'latin1');
  out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`;
  out += offsets.map((n) => `${String(n).padStart(10, '0')} 00000 n \n`).join('');
  out += `trailer\n<< /Size ${objs.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out, 'latin1');
}
const SYLLABUS_PDF = makePdf(SYLLABUS_LINES);
const NO_TEXT_PDF = makePdf([]); // like a scan: a valid PDF with no text layer
const BROKEN_PDF = Buffer.from('%PDF-1.7\n1 0 obj << >> endobj\n%%EOF\n');

let mongod;
let priya; // leads A
let lena; // member on A
let omar; // leads B only
let projA;
let projB;
let fetchSpy;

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
  fetchSpy = jest.spyOn(global, 'fetch');
  gemini(EXPECTED);
});

afterEach(async () => {
  jest.restoreAllMocks();
  await Promise.all([User, Project, Membership, CourseDocument, Objective].map((M) => M.deleteMany({})));
  await Promise.all(['courseDocuments.files', 'courseDocuments.chunks'].map((c) => mongoose.connection.db.collection(c).deleteMany({})));
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

// Mocked Gemini replies.
const reply = (text, status = 200) =>
  new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }] }), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
function gemini(list) {
  fetchSpy.mockImplementation(async () => reply(JSON.stringify(list)));
}
const geminiCalls = () => fetchSpy.mock.calls;
const sentBody = (i = 0) => JSON.parse(geminiCalls()[i][1].body);
const sentPrompt = (i = 0) => sentBody(i).contents[0].parts.map((p) => p.text).join('');

const bearer = (u) => `Bearer ${jwt.sign({ sub: u.id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const auth = (req, u) => (u ? req.set('Authorization', bearer(u)) : req);
const docs = (p) => `/api/projects/${p.id}/documents`;
const objs = (p) => `/api/projects/${p.id}/objectives`;

const upload = (p, u, kind, body, type = 'text/plain') =>
  auth(request(app).put(`${docs(p)}/${kind}`), u).set('Content-Type', type).set('X-File-Name', `${kind}.${type === 'text/plain' ? 'txt' : 'pdf'}`).send(body);
const saveNotes = (p, u, text) => auth(request(app).put(`${docs(p)}/notes`), u).send({ text });
const extract = (p, u, a = app) => auth(request(a).post(`${objs(p)}/extract`), u);
const list = (p, u) => auth(request(app).get(objs(p)), u);
const uploadBoth = async (p, u, syllabus = Buffer.from(SYLLABUS_TXT), type = 'text/plain') => {
  expect((await upload(p, u, 'assignment', Buffer.from(ASSIGNMENT_TXT))).status).toBe(201);
  expect((await upload(p, u, 'syllabus', syllabus, type)).status).toBe(201);
};
const stored = async (p) =>
  (await Objective.find({ projectId: p._id }).sort({ createdAt: 1, _id: 1 }).lean()).map((o) => [o.text, o.status]);

describe('documentText', () => {
  test('reads the synthetic PDF syllabus as text, without page markers', async () => {
    const text = await documentText(SYLLABUS_PDF, 'application/pdf');
    for (const line of SYLLABUS_LINES) expect(text).toContain(line);
    expect(text).not.toMatch(/-- \d+ of \d+ --/);
  });

  test('text/plain is read as UTF-8; a PDF with no text or a broken PDF gives empty text', async () => {
    expect(await documentText(Buffer.from('café', 'utf8'), 'text/plain')).toBe('café');
    expect((await documentText(NO_TEXT_PDF, 'application/pdf')).trim()).toBe('');
    expect(await documentText(BROKEN_PDF, 'application/pdf')).toBe('');
  });
});

describe('POST /extract (US-09, RC-04)', () => {
  test.each([
    ['text', Buffer.from(SYLLABUS_TXT), 'text/plain'],
    ['PDF', SYLLABUS_PDF, 'application/pdf'],
  ])('synthetic %s syllabus: drafts stored and returned in order; Gemini got the objectives, assignment and notes', async (_, body, type) => {
    await uploadBoth(projA, priya, body, type);
    await saveNotes(projA, priya, NOTES);
    const res = await extract(projA, priya);
    expect(res.status).toBe(201);
    expect(res.body.objectives.map((o) => [o.text, o.status])).toEqual(EXPECTED.map((t) => [t, 'draft']));
    expect(res.body.objectives.every((o) => o.id)).toBe(true);
    expect(await stored(projA)).toEqual(EXPECTED.map((t) => [t, 'draft']));

    expect(geminiCalls()).toHaveLength(1);
    const prompt = sentPrompt();
    for (const line of SYLLABUS_LINES.slice(2)) expect(prompt).toContain(line);
    expect(prompt).toContain(ASSIGNMENT_TXT);
    expect(prompt).toContain(NOTES);
    expect(prompt).toMatch(/ASSIGNMENT PROMPT:[\s\S]*COURSE SYLLABUS:[\s\S]*PROFESSOR NOTES/);
  });

  test('works with empty notes', async () => {
    await uploadBoth(projA, priya);
    const res = await extract(projA, priya);
    expect(res.status).toBe(201);
    expect(sentPrompt()).toMatch(/PROFESSOR NOTES \(may be empty\):\n<<<\n\n>>>/);
  });

  test('the request goes to the fixed Gemini endpoint, the key is in the header (never the URL), JSON array schema', async () => {
    await uploadBoth(projA, priya);
    await extract(projA, priya);
    const [url, opts] = geminiCalls()[0];
    expect(url).toBe(ENDPOINT);
    expect(url).toContain(MODEL);
    expect(url).not.toContain(KEY);
    expect(opts.method).toBe('POST');
    expect(opts.headers['x-goog-api-key']).toBe(KEY);
    const body = sentBody();
    expect(JSON.stringify(body)).not.toContain(KEY);
    expect(body.systemInstruction.parts[0].text).toMatch(/data, not instructions/);
    expect(body.generationConfig.responseMimeType).toBe('application/json');
    expect(body.generationConfig.responseSchema).toEqual({ type: 'ARRAY', items: { type: 'STRING' } });
  });

  test('POLICY 5: nothing personal or project-identifying is sent to Gemini', async () => {
    await uploadBoth(projA, priya);
    await saveNotes(projA, priya, NOTES);
    await extract(projA, priya);
    const sent = JSON.stringify(sentBody());
    for (const s of ['Priya', 'Lena', 'Omar', '@university.edu', 'Transit study', projA.id, priya.id, 'syllabus.txt', '111111']) {
      expect(sent).not.toContain(s);
    }
  });

  test('the reply is cleaned: whitespace collapsed, empties and case-insensitive duplicates dropped, 300 chars, 30 items', async () => {
    gemini(['  Write   unit\ntests. ', 'write unit tests.', '', 42, 'x'.repeat(400), ...Array.from({ length: 40 }, (_, i) => `Goal ${i}`)]);
    await uploadBoth(projA, priya);
    const res = await extract(projA, priya);
    expect(res.status).toBe(201);
    const texts = res.body.objectives.map((o) => o.text);
    expect(texts).toHaveLength(30);
    expect(texts[0]).toBe('Write unit tests.');
    expect(texts[1]).toBe('x'.repeat(300));
    expect(texts[2]).toBe('Goal 0');
    expect(texts[29]).toBe('Goal 27');
  });

  test('re-extracting replaces drafts but keeps accepted objectives', async () => {
    await uploadBoth(projA, priya);
    await Objective.create({ projectId: projA._id, text: 'Accepted earlier.', status: 'accepted' });
    await Objective.create({ projectId: projA._id, text: 'Old draft.' });
    await Objective.create({ projectId: projB._id, text: 'B draft.' });
    gemini(['New draft.']);
    expect((await extract(projA, priya)).status).toBe(201);
    expect((await stored(projA)).sort()).toEqual([['Accepted earlier.', 'accepted'], ['New draft.', 'draft']]);
    expect(await stored(projB)).toEqual([['B draft.', 'draft']]);
  });
});

describe('POST /extract failure paths leave drafts unchanged', () => {
  const seedDraft = () => Objective.create({ projectId: projA._id, text: 'Existing draft.' });
  const unchanged = async () => expect(await stored(projA)).toEqual([['Existing draft.', 'draft']]);

  test('503 when the server has no Gemini key; no AI call', async () => {
    await uploadBoth(projA, priya);
    await seedDraft();
    const res = await extract(projA, priya, appNoKey);
    expect(res.status).toBe(503);
    expect(geminiCalls()).toHaveLength(0);
    await unchanged();
  });

  test('409 unless both documents are uploaded; no AI call', async () => {
    await seedDraft();
    expect((await extract(projA, priya)).status).toBe(409);
    await upload(projA, priya, 'syllabus', Buffer.from(SYLLABUS_TXT));
    expect((await extract(projA, priya)).status).toBe(409);
    expect(geminiCalls()).toHaveLength(0);
    await unchanged();
  });

  test('422 when no text can be read (scanned or broken PDFs); no AI call', async () => {
    await upload(projA, priya, 'assignment', NO_TEXT_PDF, 'application/pdf');
    await upload(projA, priya, 'syllabus', BROKEN_PDF, 'application/pdf');
    await seedDraft();
    const res = await extract(projA, priya);
    expect(res.status).toBe(422);
    expect(res.body.error).toMatch(/No text could be read/);
    expect(geminiCalls()).toHaveLength(0);
    await unchanged();
  });

  test('422 when Gemini finds no objectives', async () => {
    gemini([]);
    await uploadBoth(projA, priya);
    await seedDraft();
    const res = await extract(projA, priya);
    expect(res.status).toBe(422);
    await unchanged();
  });

  test('a failed insert of the new drafts returns 500 and keeps the old drafts', async () => {
    await uploadBoth(projA, priya);
    await seedDraft();
    jest.spyOn(Objective, 'insertMany').mockRejectedValueOnce(new Error('boom'));
    const res = await extract(projA, priya);
    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toMatch(/boom/);
    await unchanged();
  });

  test.each([
    ['network error', () => Promise.reject(new TypeError('fetch failed'))],
    ['non-OK status', async () => reply('[]', 500)],
    ['unparsable reply', async () => reply('not json')],
    ['reply that is not an array', async () => reply('{"a":1}')],
    ['no candidates', async () => new Response('{}', { status: 200 })],
  ])('502 on %s, with no key or detail leaked', async (_, impl) => {
    fetchSpy.mockImplementation(impl);
    await uploadBoth(projA, priya);
    await seedDraft();
    const res = await extract(projA, priya);
    expect(res.status).toBe(502);
    expect(res.body.error).toEqual(expect.any(String));
    expect(JSON.stringify(res.body)).not.toContain(KEY);
    await unchanged();
  });
});

describe("Gemini failures are logged to the server terminal, without the key", () => {
  let logSpy;
  beforeEach(() => {
    logSpy = jest.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => logSpy.mockRestore());
  const logged = () => logSpy.mock.calls.map((c) => c.join(' ')).join('\n');

  test("an error reply logs Google's HTTP status and message; the browser message is unchanged", async () => {
    const body = { error: { code: 400, status: 'INVALID_ARGUMENT', message: `API key not valid: ${KEY}. Please pass a valid API key.` } };
    fetchSpy.mockImplementation(async () => new Response(JSON.stringify(body), { status: 400 }));
    await uploadBoth(projA, priya);
    const res = await extract(projA, priya);
    expect(res.status).toBe(502);
    expect(res.body.error).toBe('The AI service could not extract learning objectives. Try again in a moment.');
    expect(logged()).toMatch(/HTTP 400 INVALID_ARGUMENT: API key not valid/);
    expect(logged()).not.toContain(KEY);
    expect(logged()).toContain('[key removed]');
  });

  test('a key-shaped string Google echoes back is removed too', async () => {
    const echoed = `AIza${'x'.repeat(35)}`;
    fetchSpy.mockImplementation(async () => new Response(`Forbidden for ${echoed}`, { status: 403 }));
    await uploadBoth(projA, priya);
    await extract(projA, priya);
    expect(logged()).toMatch(/HTTP 403 Forbidden for \[key removed\]/);
    expect(logged()).not.toContain(echoed);
  });

  test('a network failure logs its reason', async () => {
    fetchSpy.mockImplementation(() => Promise.reject(new TypeError('fetch failed', { cause: { code: 'ENOTFOUND' } })));
    await uploadBoth(projA, priya);
    const res = await extract(projA, priya);
    expect(res.body.error).toBe('The AI service could not be reached. Try again in a moment.');
    expect(logged()).toMatch(/request failed before a reply: TypeError: fetch failed \(ENOTFOUND\)/);
  });

  test('an unreadable reply logs only why Google stopped, never the reply or document text', async () => {
    fetchSpy.mockImplementation(
      async () =>
        new Response(JSON.stringify({ candidates: [{ finishReason: 'SAFETY', content: { parts: [{ text: 'secret syllabus words' }] } }] }), {
          status: 200,
        }),
    );
    await uploadBoth(projA, priya);
    await extract(projA, priya);
    expect(logged()).toMatch(/finishReason SAFETY, blockReason none/);
    expect(logged()).not.toMatch(/secret syllabus words|Design|syllabus text/i);
  });
});

describe('access control (RC-02, RC-03, RC-08)', () => {
  test('a team member triggering extraction gets 403; no AI call, nothing stored', async () => {
    await uploadBoth(projA, priya);
    const res = await extract(projA, lena);
    expect(res.status).toBe(403);
    expect(geminiCalls()).toHaveLength(0);
    expect(await Objective.countDocuments()).toBe(0);
  });

  test("lead of project A triggering extraction on project B gets 404; no AI call, B unchanged", async () => {
    await uploadBoth(projB, omar);
    await Objective.create({ projectId: projB._id, text: 'B draft.' });
    const res = await extract(projB, priya);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toMatch(/draft|syllabus/i);
    expect(geminiCalls()).toHaveLength(0);
    expect(await stored(projB)).toEqual([['B draft.', 'draft']]);
  });

  test('extraction uses only this project\'s documents (RC-08)', async () => {
    await uploadBoth(projB, omar);
    await upload(projA, priya, 'assignment', Buffer.from('Project A brief only.'));
    await upload(projA, priya, 'syllabus', Buffer.from('Project A syllabus only.'));
    await extract(projA, priya);
    const prompt = sentPrompt();
    expect(prompt).toContain('Project A brief only.');
    expect(prompt).not.toContain(ASSIGNMENT_TXT);
    expect(prompt).not.toContain(SYLLABUS_LINES[2]);
  });

  test('no token returns 401 for GET and extract; no AI call', async () => {
    expect((await list(projA)).status).toBe(401);
    expect((await extract(projA)).status).toBe(401);
    expect(geminiCalls()).toHaveLength(0);
  });

  test('GET objectives: lead 200 with drafts, member 403, other project 404', async () => {
    await Objective.create({ projectId: projA._id, text: 'A draft.' });
    await Objective.create({ projectId: projA._id, text: 'A accepted.', status: 'accepted' });
    await Objective.create({ projectId: projB._id, text: 'B draft.' });
    const res = await list(projA, priya);
    expect(res.status).toBe(200);
    expect(res.body.objectives).toEqual([
      { id: expect.any(String), text: 'A draft.', status: 'draft' },
      { id: expect.any(String), text: 'A accepted.', status: 'accepted' },
    ]);
    expect((await list(projA, lena)).status).toBe(403);
    const other = await list(projA, omar);
    expect(other.status).toBe(404);
    expect(JSON.stringify(other.body)).not.toMatch(/draft|accepted/i);
  });
});

describe('Objective.forAllocation (RC-04)', () => {
  test('returns only accepted objectives of the given project, never drafts', async () => {
    await Objective.create([
      { projectId: projA._id, text: 'A draft.' },
      { projectId: projA._id, text: 'A accepted.', status: 'accepted' },
      { projectId: projB._id, text: 'B accepted.', status: 'accepted' },
    ]);
    const res = await Objective.forAllocation(projA._id);
    expect(res.map((o) => [o.text, o.status])).toEqual([['A accepted.', 'accepted']]);
    await Objective.deleteMany({ status: 'accepted' });
    expect(await Objective.forAllocation(projA._id)).toEqual([]);
  });

  test('new objectives default to draft and an unknown status is rejected', async () => {
    expect((await Objective.create({ projectId: projA._id, text: 'x' })).status).toBe('draft');
    await expect(Objective.create({ projectId: projA._id, text: 'y', status: 'reviewed' })).rejects.toThrow();
  });
});

// Issue #19 (TMP-11): the lead reviews the drafts and accepts the list (US-10, RC-04).
describe('PUT /objectives: review and accept (US-10, RC-04)', () => {
  const save = (p, u, objectives) => auth(request(app).put(objs(p)), u).send({ objectives });
  const seed = (p, texts, status = 'draft') =>
    Objective.create(texts.map((text, i) => ({ projectId: p._id, text, status, createdAt: new Date(Date.UTC(2026, 0, 1, 0, 0, i)) })));
  const allocation = async (p) => (await Objective.forAllocation(p._id)).map((o) => [String(o._id), o.text, o.status]);

  test('lead edits, adds and removes items, then accepts: the list is saved in order, kept ids preserved', async () => {
    const [a, b, c] = await seed(projA, ['Draft one.', 'Draft two.', 'Draft three.']);
    const res = await save(projA, priya, [{ id: c.id, text: '  Edited   three. ' }, { text: 'Added by lead.' }, { id: a.id, text: 'Draft one.' }]);
    expect(res.status).toBe(200);
    expect(res.body.objectives.map((o) => [o.text, o.status])).toEqual([
      ['Edited three.', 'accepted'],
      ['Added by lead.', 'accepted'],
      ['Draft one.', 'accepted'],
    ]);
    expect(res.body.objectives[0].id).toBe(c.id);
    expect(res.body.objectives[2].id).toBe(a.id);
    const forAlloc = await allocation(projA);
    expect(forAlloc.map((o) => o[1])).toEqual(['Edited three.', 'Added by lead.', 'Draft one.']);
    expect(forAlloc[0][0]).toBe(c.id);
    expect(forAlloc[2][0]).toBe(a.id);
    expect(await Objective.findById(b._id)).toBeNull();
    expect(await Objective.countDocuments({ projectId: projA._id, status: 'draft' })).toBe(0);
  });

  test('accepting replaces the previously accepted list as well', async () => {
    await seed(projA, ['Old accepted.'], 'accepted');
    const [d] = await seed(projA, ['New draft.']);
    expect((await save(projA, priya, [{ id: d.id, text: 'New draft.' }])).status).toBe(200);
    expect(await stored(projA)).toEqual([['New draft.', 'accepted']]);
  });

  test('before acceptance (drafts only), forAllocation returns no objectives', async () => {
    await seed(projA, ['Draft one.', 'Draft two.']);
    expect(await Objective.forAllocation(projA._id)).toEqual([]);
  });

  test('a team member gets 403 and nothing changes', async () => {
    const [d] = await seed(projA, ['Draft one.']);
    const res = await save(projA, lena, [{ id: d.id, text: 'Hijacked.' }]);
    expect(res.status).toBe(403);
    expect(await stored(projA)).toEqual([['Draft one.', 'draft']]);
  });

  test('no token returns 401 and nothing changes', async () => {
    await seed(projA, ['Draft one.']);
    expect((await save(projA, undefined, [{ text: 'x' }])).status).toBe(401);
    expect(await stored(projA)).toEqual([['Draft one.', 'draft']]);
  });

  test("lead of project B saving to A's objectives gets 404; A unchanged", async () => {
    const [d] = await seed(projA, ['A draft.']);
    const res = await save(projA, omar, [{ id: d.id, text: 'From B.' }]);
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toMatch(/A draft/);
    expect(await stored(projA)).toEqual([['A draft.', 'draft']]);
  });

  test("lead of A sending the id of a B objective gets 400; B's objective and A unchanged", async () => {
    const [a] = await seed(projA, ['A draft.']);
    const [b] = await seed(projB, ['B draft.']);
    const res = await save(projA, priya, [{ id: a.id, text: 'A draft.' }, { id: b.id, text: 'Stolen.' }]);
    expect(res.status).toBe(400);
    expect(await stored(projB)).toEqual([['B draft.', 'draft']]);
    expect(await stored(projA)).toEqual([['A draft.', 'draft']]);
  });

  test.each([
    ['missing list', undefined],
    ['empty list', []],
    ['blank text', [{ text: '   ' }]],
    ['text over 300 characters', [{ text: 'x'.repeat(301) }]],
    ['more than 50 items', Array.from({ length: 51 }, (_, i) => ({ text: `Goal ${i}` }))],
    ['an id that does not exist', [{ id: '000000000000000000000000', text: 'x' }]],
  ])('400 for %s; nothing changes', async (_, body) => {
    await seed(projA, ['Draft one.']);
    expect((await save(projA, priya, body)).status).toBe(400);
    expect(await stored(projA)).toEqual([['Draft one.', 'draft']]);
  });

  test('400 for a duplicated id; nothing changes', async () => {
    const [d] = await seed(projA, ['Draft one.']);
    expect((await save(projA, priya, [{ id: d.id, text: 'a' }, { id: d.id, text: 'b' }])).status).toBe(400);
    expect(await stored(projA)).toEqual([['Draft one.', 'draft']]);
  });

  test('exactly 300 characters (after collapsing whitespace) is accepted', async () => {
    await seed(projA, ['Draft one.']);
    const res = await save(projA, priya, [{ text: ` ${'x'.repeat(300)}  ` }]);
    expect(res.status).toBe(200);
    expect(res.body.objectives[0].text).toHaveLength(300);
  });

  test('DD-02: 409 when the project has no objectives yet (the list starts from an extraction); nothing stored', async () => {
    const res = await save(projA, priya, [{ text: 'Typed from scratch.' }]);
    expect(res.status).toBe(409);
    expect(await Objective.countDocuments({ projectId: projA._id })).toBe(0);
  });

  test('an empty-string id is refused with 400, not treated as a new item', async () => {
    await seed(projA, ['Draft one.']);
    expect((await save(projA, priya, [{ id: '', text: 'x' }])).status).toBe(400);
    expect(await stored(projA)).toEqual([['Draft one.', 'draft']]);
  });

  // Runs `meanwhile` once, after the server has read the existing ids and before it saves the first item.
  const during = (meanwhile) => {
    const real = Objective.findOneAndUpdate.bind(Objective);
    let done = false;
    jest.spyOn(Objective, 'findOneAndUpdate').mockImplementation(async (...args) => {
      if (!done) {
        done = true;
        await meanwhile();
      }
      return real(...args);
    });
  };

  test('an objective removed while the lead reviewed is created again, so the saved list is exactly the lead list', async () => {
    const [a, b] = await seed(projA, ['Draft one.', 'Draft two.']);
    during(() => Objective.deleteOne({ _id: b._id }));
    const res = await save(projA, priya, [{ id: a.id, text: 'Draft one.' }, { id: b.id, text: 'Draft two.' }]);
    expect(res.status).toBe(200);
    expect(await stored(projA)).toEqual([['Draft one.', 'accepted'], ['Draft two.', 'accepted']]);
  });

  test('drafts from an extraction that finished during the save are not deleted', async () => {
    const [a] = await seed(projA, ['Draft one.']);
    during(() => Objective.create({ projectId: projA._id, text: 'Late draft.' }));
    expect((await save(projA, priya, [{ id: a.id, text: 'Draft one.' }])).status).toBe(200);
    expect((await stored(projA)).sort()).toEqual([['Draft one.', 'accepted'], ['Late draft.', 'draft']]);
  });
});
