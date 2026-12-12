const mongoose = require('mongoose');
const request = require('supertest');
const bcrypt = require('bcrypt');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('../src/app');
const { runDeadlineJob } = require('../src/notifications');
const User = require('../src/models/User');

// Issue #31 (TMP-23): one scripted run of the whole flow, lead setup to member completion, through the real API.
// Each step uses the real output of the steps before it (tokens, ids, join codes). The only direct database
// writes are the two accounts below: there is no public sign-up, so in real use the seed script makes the lead.
// Gemini is mocked the same way as objectives.test.js; the real API is never called.
jest.setTimeout(120000);

const SECRET = 'test-only-jwt-secret';
const KEY = 'test-only-gemini-key';
const app = createApp({ jwtSecret: SECRET, geminiApiKey: KEY });

// Fixed dates far ahead, so allocation (which uses the real "today") always picks M1, and the deadline job is run
// with a NOW exactly three days before M1.
const NOW = new Date('2099-03-01T12:00:00Z');
const M1_DATE = '2099-03-04';
const M2_DATE = '2099-04-15';

const LEAD = { name: 'Priya', email: 'priya@university.edu', password: 'Correct-Horse-42' };
const OUTSIDER = { name: 'Omar', email: 'omar@university.edu', password: 'Correct-Horse-42' };
const MEMBER = { name: 'Mia', email: 'mia@university.edu', password: 'New-Password-1' };

const SYLLABUS = [
  'CSCI 9999 Imaginary Systems - Syllabus',
  'Learning objectives. By the end of the course students will be able to:',
  '1. Design a relational schema for a small application.',
  '2. Write unit tests for a REST API.',
  '3. Explain the trade-offs of caching strategies.',
].join('\n');
const ASSIGNMENT = 'Group project: build a library booking web app and present a live demo.';
const NOTES = 'Every member must write at least one API route.';
const DRAFTS = [
  'Design a relational schema for a small application.',
  'Write unit tests for a REST API.',
  'Explain the trade-offs of caching strategies.',
];
const ACCEPTED = [
  'Design a relational database schema for a small application.', // edited
  'Write unit tests for a REST API.', // kept
  'Present a live demo of the web app.', // added; the caching draft is removed
];
const EVIDENCE_BYTES = Buffer.from('Schema diagram notes v1');
const SHARED_BYTES = Buffer.from('Draft report outline');

let mongod;
// Shared state, filled in step by step from real responses.
let leadToken;
let leadId;
let memberToken;
let memberId;
let outsiderToken;
let projectId;
let projectBId;
let joinCode;
let drafts;
let m1;
let m2;
let tasks; // accepted allocation, in task order
let memberTaskId;
let fileUpdateId;
let notificationId;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  for (const u of [LEAD, OUTSIDER]) {
    await User.create({ name: u.name, email: u.email, passwordHash: await bcrypt.hash(u.password, 4) });
  }
});

afterAll(async () => {
  jest.restoreAllMocks();
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

const call = (method, url, token) => {
  const req = request(app)[method](url);
  return token ? req.set('Authorization', `Bearer ${token}`) : req;
};
const p = (id = projectId) => `/api/projects/${id}`;
const signIn = (u, password = u.password) => request(app).post('/api/auth/signin').send({ email: u.email, password });
const bytesOf = (req) =>
  req.buffer(true).parse((res, cb) => {
    const chunks = [];
    res.on('data', (c) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  });
const justNow = (iso, before) => {
  const t = new Date(iso).getTime();
  expect(t).toBeGreaterThanOrEqual(before);
  expect(t).toBeLessThanOrEqual(Date.now());
};

describe('End-to-end run: lead setup to member completion (#31)', () => {
  test('US-01 sign-in: lead signs in; a wrong password is refused', async () => {
    const wrong = await signIn(LEAD, 'nope-nope');
    expect(wrong.status).toBe(401);
    expect(wrong.body.token).toBeUndefined();
    const unknown = await signIn({ email: 'nobody@university.edu', password: LEAD.password });
    expect(unknown.status).toBe(401);
    expect(unknown.body).toEqual(wrong.body);

    const res = await signIn(LEAD);
    expect(res.status).toBe(200);
    expect(res.body.token).toEqual(expect.any(String));
    expect(res.body.user).toEqual({ id: expect.any(String), name: LEAD.name, email: LEAD.email });
    leadToken = res.body.token;
    leadId = res.body.user.id;

    // Reaches the dashboard (the project list); without a token it is denied.
    const dash = await call('get', '/api/projects', leadToken);
    expect(dash.status).toBe(200);
    expect(dash.body.projects).toEqual([]);
    expect((await call('get', '/api/projects')).status).toBe(401);
  });

  test('US-08 create team: lead creates a project, becomes its lead, and gets the join code', async () => {
    expect((await call('post', '/api/projects').send({ name: 'No token' })).status).toBe(401);

    const res = await call('post', '/api/projects', leadToken).send({ name: 'Transit study', course: 'CSCI 9999' });
    expect(res.status).toBe(201);
    expect(res.body.project).toMatchObject({ name: 'Transit study', role: 'lead' });
    projectId = res.body.project.id;

    const list = await call('get', '/api/projects', leadToken);
    expect(list.body.projects).toEqual([expect.objectContaining({ id: projectId, role: 'lead', memberCount: 1 })]);

    const code = await call('get', `${p()}/join-code`, leadToken);
    expect(code.status).toBe(200);
    expect(code.body.joinCode).toMatch(/^\d{6}$/);
    expect(code.body.joinCode).toBe(res.body.project.joinCode);
    joinCode = code.body.joinCode;
  });

  test('US-15 join with a code: wrong code rejected; correct code adds a member; an outsider cannot reach the project', async () => {
    const wrongCode = joinCode === '000000' ? '111111' : '000000';
    const wrong = await request(app).post('/api/auth/join').send({ ...MEMBER, code: wrongCode });
    expect(wrong.status).toBe(400);
    expect(wrong.body.error).toMatch(/join code/i);
    expect((await signIn(MEMBER)).status).toBe(401); // no account was made

    const res = await request(app).post('/api/auth/join').send({ ...MEMBER, code: joinCode });
    expect(res.status).toBe(201);
    expect(res.body.project).toEqual({ id: projectId, name: 'Transit study', role: 'member' });
    memberToken = res.body.token;
    memberId = res.body.user.id;

    const mine = await call('get', '/api/projects', memberToken);
    expect(mine.body.projects).toEqual([expect.objectContaining({ id: projectId, role: 'member' })]);
    // The code can't be used again by someone already on the team; a member can't see the code.
    expect((await request(app).post('/api/auth/join').send({ ...MEMBER, code: joinCode })).status).toBe(409);
    expect((await call('get', `${p()}/join-code`, memberToken)).status).toBe(403);

    // US-08: an uninvited person can't reach the project.
    outsiderToken = (await signIn(OUTSIDER)).body.token;
    const out = await call('get', p(), outsiderToken);
    expect(out.status).toBe(404);
    expect(JSON.stringify(out.body)).not.toMatch(/Transit/);
    expect((await call('get', `${p()}/milestones`, outsiderToken)).status).toBe(404);
  });

  test('US-14 several projects: the lead also joins a second project; each shows its own role and only its own data', async () => {
    const b = await call('post', '/api/projects', outsiderToken).send({ name: 'Bridge report' });
    expect(b.status).toBe(201);
    projectBId = b.body.project.id;
    const joined = await call('post', '/api/projects/join', leadToken).send({ code: b.body.project.joinCode });
    expect(joined.status).toBe(201);
    expect(joined.body.project).toEqual({ id: projectBId, name: 'Bridge report', role: 'member' });

    const list = await call('get', '/api/projects', leadToken);
    const roles = Object.fromEntries(list.body.projects.map((x) => [x.id, x.role]));
    expect(roles).toEqual({ [projectId]: 'lead', [projectBId]: 'member' });

    const a = await call('get', p(), leadToken);
    expect(a.body.project.role).toBe('lead');
    expect(a.body.project.members.map((m) => [m.name, m.role])).toEqual([['Priya', 'lead'], ['Mia', 'member']]);
    const bView = await call('get', p(projectBId), leadToken);
    expect(bView.body.project.role).toBe('member');
    expect(bView.body.project.members.map((m) => [m.name, m.role])).toEqual([['Omar', 'lead'], ['Priya', 'member']]);
    // A lead on A is only a member on B; Mia (A only) can't reach B.
    expect((await call('get', `${p(projectBId)}/join-code`, leadToken)).status).toBe(403);
    expect((await call('get', p(projectBId), memberToken)).status).toBe(404);
  });

  test('US-02 skill profiles: lead and member save profiles; they persist after signing in again', async () => {
    const leadProfile = { strengths: ['unit tests'], wantToPractice: ['live demo'] };
    const memberProfile = { strengths: ['schema'], wantToPractice: ['REST API'] };
    expect((await call('put', `${p()}/profiles/me`, leadToken).send(leadProfile)).status).toBe(200);
    expect((await call('put', `${p()}/profiles/${memberId}`, memberToken).send(memberProfile)).status).toBe(200);
    // Nobody saves another person's profile, the lead included.
    expect((await call('put', `${p()}/profiles/${memberId}`, leadToken).send(leadProfile)).status).toBe(403);
    expect((await call('put', `${p()}/profiles/me`).send(leadProfile)).status).toBe(401);

    leadToken = (await signIn(LEAD)).body.token;
    memberToken = (await signIn(MEMBER)).body.token;
    expect((await call('get', `${p()}/profiles/me`, leadToken)).body.profile).toEqual(leadProfile);
    expect((await call('get', `${p()}/profiles/me`, memberToken)).body.profile).toEqual(memberProfile);
    // Profiles are per project.
    expect((await call('get', `${p(projectBId)}/profiles/me`, leadToken)).body.profile).toEqual({ strengths: [], wantToPractice: [] });
  });

  test('US-09 upload and extract: lead uploads both documents and notes; member is refused (D6); drafts come back from Gemini with the notes', async () => {
    const fetchSpy = jest.spyOn(global, 'fetch').mockImplementation(
      async () =>
        new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: JSON.stringify(DRAFTS) }] } }] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        }),
    );
    const upload = (token, kind, text) =>
      call('put', `${p()}/documents/${kind}`, token).set('Content-Type', 'text/plain').set('X-File-Name', `${kind}.txt`).send(Buffer.from(text));

    // D6: a team member trying a lead-only action is refused, and nothing reaches Gemini.
    expect((await upload(memberToken, 'syllabus', SYLLABUS)).status).toBe(403);
    expect((await call('put', `${p()}/documents/notes`, memberToken).send({ text: NOTES })).status).toBe(403);
    expect((await call('post', `${p()}/objectives/extract`, memberToken)).status).toBe(403);
    expect((await call('post', `${p()}/objectives/extract`, outsiderToken)).status).toBe(404);
    expect(fetchSpy).not.toHaveBeenCalled();

    expect((await upload(leadToken, 'assignment', ASSIGNMENT)).status).toBe(201);
    expect((await upload(leadToken, 'syllabus', SYLLABUS)).status).toBe(201);
    expect((await call('put', `${p()}/documents/notes`, leadToken).send({ text: NOTES })).status).toBe(200);

    const stored = await call('get', `${p()}/documents`, memberToken);
    expect(stored.body.documents.map((d) => d.kind).sort()).toEqual(['assignment', 'syllabus']);
    expect(stored.body.profNote).toBe(NOTES);

    const res = await call('post', `${p()}/objectives/extract`, leadToken);
    expect(res.status).toBe(201);
    expect(res.body.objectives.map((o) => [o.text, o.status])).toEqual(DRAFTS.map((t) => [t, 'draft']));
    drafts = res.body.objectives;

    expect(fetchSpy).toHaveBeenCalledTimes(1);
    const prompt = JSON.parse(fetchSpy.mock.calls[0][1].body).contents[0].parts.map((x) => x.text).join('');
    expect(prompt).toContain(NOTES);
    expect(prompt).toContain(ASSIGNMENT);
    expect(prompt).toContain(DRAFTS[0]);
    fetchSpy.mockRestore();
  });

  test('US-10 review objectives: lead edits, adds and removes, then accepts; the saved list is what comes back', async () => {
    expect((await call('get', `${p()}/objectives`, memberToken)).status).toBe(403);
    const body = {
      objectives: [{ id: drafts[0].id, text: ACCEPTED[0] }, { id: drafts[1].id, text: drafts[1].text }, { text: ACCEPTED[2] }],
    };
    expect((await call('put', `${p()}/objectives`, memberToken).send(body)).status).toBe(403);

    const res = await call('put', `${p()}/objectives`, leadToken).send(body);
    expect(res.status).toBe(200);
    expect(res.body.objectives.map((o) => [o.text, o.status])).toEqual(ACCEPTED.map((t) => [t, 'accepted']));
    expect(res.body.objectives[0].id).toBe(drafts[0].id);

    const saved = await call('get', `${p()}/objectives`, leadToken);
    expect(saved.body.objectives).toEqual(res.body.objectives); // the removed draft is gone
  });

  test('US-12 milestones: lead creates two milestones with distinct due dates; a member cannot', async () => {
    expect((await call('post', `${p()}/milestones`, memberToken).send({ title: 'Nope', dueDate: M1_DATE })).status).toBe(403);
    const r2 = await call('post', `${p()}/milestones`, leadToken).send({ title: 'Final report', dueDate: M2_DATE });
    const r1 = await call('post', `${p()}/milestones`, leadToken).send({ title: 'Draft report', dueDate: M1_DATE });
    expect([r1.status, r2.status]).toEqual([201, 201]);
    m1 = r1.body.milestone;
    m2 = r2.body.milestone;

    const list = await call('get', `${p()}/milestones`, memberToken);
    expect(list.body.milestones).toEqual([
      { id: m1.id, title: 'Draft report', dueDate: M1_DATE },
      { id: m2.id, title: 'Final report', dueDate: M2_DATE },
    ]);
  });

  test('US-11 allocation: proposal shows assignee and reason; nothing assigned before acceptance; lead reassigns, then accepts', async () => {
    expect((await call('post', `${p()}/allocation`, memberToken)).status).toBe(403);
    const proposed = await call('post', `${p()}/allocation`, leadToken);
    expect(proposed.status).toBe(201);
    expect(proposed.body.tasks).toHaveLength(3);

    const review = await call('get', `${p()}/allocation`, leadToken);
    expect(review.status).toBe(200);
    expect(review.body.status).toBe('proposed');
    // US-10: allocation uses the saved list. With these profiles the rule gives Mia tasks 1-2 and Priya task 3.
    expect(review.body.tasks.map((t) => t.objective)).toEqual(ACCEPTED);
    expect(review.body.tasks.map((t) => String(t.assigneeId))).toEqual([memberId, memberId, leadId]);
    for (const t of review.body.tasks) {
      expect(t.reason).toMatch(/^Covers the objective ".+"\. Assigned to (Mia|Priya) /);
      expect(t.milestone).toEqual({ title: 'Draft report', dueDate: `${M1_DATE}T00:00:00.000Z` });
    }
    expect(review.body.tasks[0].reason).toContain('lists "schema" as a strength');
    expect(review.body.tasks[2].reason).toContain('wants to practice "live demo"'); // the lead's profile is used

    // Nothing is assigned yet.
    const mine = await call('get', `${p()}/tasks/mine`, memberToken);
    expect(mine.body).toEqual({ accepted: false, tasks: [] });
    expect((await call('get', `${p()}/tasks`, memberToken)).body.milestones).toEqual([]);

    // Lead reassigns task 2 to themselves; a member can't.
    const taskTwo = review.body.tasks[1].id;
    expect((await call('patch', `${p()}/allocation/tasks/${taskTwo}`, memberToken).send({ assigneeId: memberId })).status).toBe(403);
    const moved = await call('patch', `${p()}/allocation/tasks/${taskTwo}`, leadToken).send({ assigneeId: leadId });
    expect(moved.status).toBe(200);
    expect(moved.body.task).toMatchObject({ assigneeId: leadId, reassigned: true, status: 'proposed' });
    expect(moved.body.task.reason).toContain('Reassigned by the team lead to Priya');
    expect((await call('get', `${p()}/tasks/mine`, leadToken)).body.tasks).toEqual([]);

    expect((await call('post', `${p()}/allocation/accept`, memberToken)).status).toBe(403);
    expect((await call('post', `${p()}/allocation/accept`, outsiderToken)).status).toBe(404);
    const accepted = await call('post', `${p()}/allocation/accept`, leadToken);
    expect(accepted.status).toBe(200);
    expect(accepted.body).toEqual({ accepted: 3 });

    const after = await call('get', `${p()}/allocation`, leadToken);
    expect(after.body.status).toBe('accepted');
    tasks = after.body.tasks;
    expect(tasks.map((t) => [t.status, String(t.assigneeId)])).toEqual([
      ['active', memberId],
      ['active', leadId],
      ['active', leadId],
    ]);
    // US-12: every task belongs to exactly one milestone of this project.
    for (const t of tasks) expect([m1.id, m2.id]).toContain(t.milestoneId);
    memberTaskId = tasks[0].id;
  });

  test("US-03 my tasks: the member's task shows its milestone, due date and allocation reason", async () => {
    const res = await call('get', `${p()}/tasks/mine`, memberToken);
    expect(res.status).toBe(200);
    expect(res.body.accepted).toBe(true);
    expect(res.body.tasks).toEqual([
      {
        id: memberTaskId,
        status: 'active',
        progress: 'not_started',
        objective: ACCEPTED[0],
        reason: tasks[0].reason,
        milestone: { title: 'Draft report', dueDate: `${M1_DATE}T00:00:00.000Z` },
      },
    ]);
    expect(res.body.tasks[0].reason).toMatch(/Assigned to Mia/);
    expect((await call('get', `${p()}/tasks/mine`)).status).toBe(401);
  });

  test("US-04 progress: the member sets status and adds a link and a file; saved with author and server time; the lead sees it", async () => {
    const t = `${p()}/tasks/${memberTaskId}`;
    // RC-07: only the assignee updates the task, not even the lead.
    expect((await call('put', `${t}/status`, leadToken).send({ progress: 'complete' })).status).toBe(403);
    expect((await call('get', t, outsiderToken)).status).toBe(404);

    const before = Date.now();
    const fake = '2000-01-01T00:00:00.000Z';
    const status = await call('put', `${t}/status`, memberToken).send({ progress: 'in_progress', createdAt: fake });
    expect(status.status).toBe(201);
    const link = await call('post', `${t}/evidence`, memberToken).send({ link: 'https://example.org/schema-diagram', note: 'ER diagram' });
    expect(link.status).toBe(201);
    const file = await call('post', `${t}/evidence`, memberToken)
      .set('Content-Type', 'application/octet-stream')
      .set('X-File-Name', encodeURIComponent('schema notes.txt'))
      .send(EVIDENCE_BYTES);
    expect(file.status).toBe(201);
    fileUpdateId = file.body.update.id;

    const seen = await call('get', t, leadToken);
    expect(seen.status).toBe(200);
    expect(seen.body.task.progress).toBe('in_progress');
    const updates = seen.body.task.updates;
    expect(updates.map((u) => [u.author.name, u.progress, u.evidence])).toEqual([
      ['Mia', 'in_progress', null],
      ['Mia', null, { kind: 'link', url: 'https://example.org/schema-diagram' }],
      ['Mia', null, { kind: 'file', name: 'schema notes.txt', size: EVIDENCE_BYTES.length }],
    ]);
    for (const u of updates) {
      expect(u.author.id).toBe(memberId);
      justNow(u.createdAt, before); // server time, not the client's
    }
    const dl = await bytesOf(call('get', `${t}/evidence/${fileUpdateId}/file`, leadToken));
    expect(dl.status).toBe(200);
    expect(Buffer.compare(dl.body, EVIDENCE_BYTES)).toBe(0);
  });

  test("US-13 team progress: every member's open and completed tasks per milestone, with links to evidence", async () => {
    // The lead completes their own two tasks, so the view has open and completed work.
    for (const t of tasks.slice(1)) {
      expect((await call('put', `${p()}/tasks/${t.id}/status`, leadToken).send({ progress: 'complete' })).status).toBe(201);
    }
    expect((await call('get', `${p()}/tasks`, outsiderToken)).status).toBe(404);

    const res = await call('get', `${p()}/tasks`, memberToken);
    expect(res.status).toBe(200);
    expect(res.body.milestones.map((m) => [m.id, m.title])).toEqual([[m1.id, 'Draft report']]);
    const rows = res.body.milestones[0].tasks; // in member join order: the lead first
    expect(rows.map((r) => [r.assignee.name, r.objective, r.progress])).toEqual([
      ['Priya', ACCEPTED[1], 'complete'],
      ['Priya', ACCEPTED[2], 'complete'],
      ['Mia', ACCEPTED[0], 'in_progress'],
    ]);
    const mia = rows[2];
    expect(mia.evidence.map((e) => [e.kind, e.url || e.name])).toEqual([
      ['link', 'https://example.org/schema-diagram'],
      ['file', 'schema notes.txt'],
    ]);
    // The file evidence link works for a teammate.
    const dl = await bytesOf(call('get', `${p()}/tasks/${mia.id}/evidence/${mia.evidence[1].id}/file`, leadToken));
    expect(Buffer.compare(dl.body, EVIDENCE_BYTES)).toBe(0);
  });

  test('US-06 board: member posts, lead replies; both visible to all with author and time', async () => {
    const before = Date.now();
    const post = await call('post', `${p()}/posts`, memberToken).send({ title: 'Schema question', body: 'Should bookings have their own table?' });
    expect(post.status).toBe(201);
    const reply = await call('post', `${p()}/posts/${post.body.post.id}/replies`, leadToken).send({ body: 'Yes, one row per booking.' });
    expect(reply.status).toBe(201);
    expect((await call('post', `${p()}/posts`, outsiderToken).send({ title: 'x', body: 'y' })).status).toBe(404);

    for (const token of [memberToken, leadToken]) {
      const board = await call('get', `${p()}/posts`, token);
      expect(board.status).toBe(200);
      expect(board.body.posts).toHaveLength(1);
      const [top] = board.body.posts;
      expect(top).toMatchObject({ title: 'Schema question', author: { id: memberId, name: 'Mia' } });
      justNow(top.createdAt, before);
      expect(top.replies).toHaveLength(1);
      expect(top.replies[0]).toMatchObject({ body: 'Yes, one row per booking.', author: { id: leadId, name: 'Priya' } });
      justNow(top.replies[0].createdAt, before);
    }
  });

  test('US-07 file space: lead uploads under a milestone; the member sees it there with uploader and time, and downloads it', async () => {
    const before = Date.now();
    const up = await call('post', `${p()}/files`, leadToken)
      .set('Content-Type', 'application/octet-stream')
      .set('X-File-Name', 'outline.txt')
      .set('X-Milestone-Id', m2.id)
      .send(SHARED_BYTES);
    expect(up.status).toBe(201);

    const list = await call('get', `${p()}/files`, memberToken);
    expect(list.status).toBe(200);
    const byId = Object.fromEntries(list.body.milestones.map((m) => [m.id, m.files]));
    expect(byId[m1.id]).toEqual([]);
    expect(byId[m2.id]).toEqual([
      { id: up.body.file.id, name: 'outline.txt', size: SHARED_BYTES.length, uploader: { id: leadId, name: 'Priya' }, uploadedAt: expect.any(String) },
    ]);
    justNow(byId[m2.id][0].uploadedAt, before);

    const dl = await bytesOf(call('get', `${p()}/files/${up.body.file.id}/download`, memberToken));
    expect(dl.status).toBe(200);
    expect(dl.headers['content-disposition']).toMatch(/^attachment/);
    expect(Buffer.compare(dl.body, SHARED_BYTES)).toBe(0);
    expect((await call('get', `${p()}/files/${up.body.file.id}/download`, outsiderToken)).status).toBe(404);
  });

  test('US-05 deadline notification: the member with an incomplete task 3 days ahead is notified; the lead (all complete) is not', async () => {
    expect((await call('get', '/api/notifications', memberToken)).body.notifications).toEqual([]);
    expect(await runDeadlineJob(NOW)).toBe(1);

    const res = await call('get', '/api/notifications', memberToken);
    expect(res.status).toBe(200);
    expect(res.body.notifications).toEqual([
      expect.objectContaining({
        projectId,
        taskId: memberTaskId,
        task: ACCEPTED[0],
        milestone: { title: 'Draft report', dueDate: M1_DATE },
        read: false,
      }),
    ]);
    notificationId = res.body.notifications[0].id;
    expect((await call('get', '/api/notifications', leadToken)).body.notifications).toEqual([]);
    expect((await call('get', '/api/notifications', outsiderToken)).body.notifications).toEqual([]);
    expect((await call('get', '/api/notifications')).status).toBe(401);

    // Only its owner can mark it read.
    expect((await call('patch', `/api/notifications/${notificationId}/read`, leadToken)).status).toBe(404);
    expect((await call('patch', `/api/notifications/${notificationId}/read`, memberToken)).status).toBe(204);
    const after = await call('get', '/api/notifications', memberToken);
    expect(after.body.notifications[0]).toMatchObject({ id: notificationId, read: true });
  });
});
