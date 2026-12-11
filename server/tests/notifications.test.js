const mongoose = require('mongoose');
const request = require('supertest');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('../src/app');
const { runDeadlineJob, scheduleDeadlineJob } = require('../src/notifications');
const User = require('../src/models/User');
const Project = require('../src/models/Project');
const Membership = require('../src/models/Membership');
const Milestone = require('../src/models/Milestone');
const Objective = require('../src/models/Objective');
const Task = require('../src/models/Task');
const Notification = require('../src/models/Notification');

// Issue #28 (TMP-20): daily deadline notification job (US-05, RC-11), in-app only (OQ-04).
jest.setTimeout(120000);

const SECRET = 'test-only-jwt-secret';
const app = createApp({ jwtSecret: SECRET });
const NOW = new Date('2027-01-02T12:00:00Z'); // three days ahead is 2027-01-05

let mongod;
let lead;
let ana; // member A: incomplete task due in 3 days
let ben; // member B: only a complete task
let cal; // member of another project only
let proj;
let other;
let due3; // 2027-01-05
let schemaObj;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Notification.init(); // build the unique index before the duplicate test
});

beforeEach(async () => {
  const passwordHash = await bcrypt.hash('Correct-Horse-42', 4);
  const user = (name) => User.create({ name, email: `${name.toLowerCase()}@university.edu`, passwordHash });
  [lead, ana, ben, cal] = await Promise.all(['Lead', 'Ana', 'Ben', 'Cal'].map(user));
  proj = await Project.create({ name: 'Transit study', createdBy: lead._id, joinCode: '111111' });
  other = await Project.create({ name: 'Bridge report', createdBy: cal._id, joinCode: '222222' });
  for (const [u, p, role] of [[lead, proj, 'lead'], [ana, proj, 'member'], [ben, proj, 'member'], [cal, other, 'lead']]) {
    await Membership.create({ userId: u._id, projectId: p._id, role });
  }
  schemaObj = await Objective.create({ projectId: proj._id, text: 'Design a relational schema', status: 'accepted' });
  due3 = await milestone('Draft report', '2027-01-05');
});

afterEach(async () => {
  await Promise.all([User, Project, Membership, Milestone, Objective, Task, Notification].map((M) => M.deleteMany({})));
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

const milestone = (title, day, p = proj) => Milestone.create({ projectId: p._id, title, dueDate: new Date(`${day}T00:00:00Z`) });
const task = (assignee, m, extra = {}) =>
  Task.create({ projectId: m.projectId, milestoneId: m._id, assigneeId: assignee._id, objectiveIds: [schemaObj._id], status: 'active', reason: 'r', ...extra });
const bearer = (u) => `Bearer ${jwt.sign({ sub: u.id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const list = (u) => request(app).get('/api/notifications').set('Authorization', bearer(u));
const notified = async () => (await Notification.find().lean()).map((n) => String(n.userId));

// AC 2 + AC 3 (US-05), Testing fixture
test('only the member with an incomplete task on the 3-days-ahead milestone is notified, naming task and date', async () => {
  const t = await task(ana, due3, { progress: 'in_progress' });
  await task(ben, due3, { progress: 'complete' });
  expect(await runDeadlineJob(NOW)).toBe(1);
  expect(await notified()).toEqual([ana.id]);

  const res = await list(ana);
  expect(res.status).toBe(200);
  expect(res.body.notifications).toEqual([
    expect.objectContaining({
      projectId: proj.id,
      taskId: t.id,
      task: 'Design a relational schema',
      milestone: { title: 'Draft report', dueDate: '2027-01-05' },
      read: false,
    }),
  ]);
  expect((await list(ben)).body.notifications).toEqual([]);
});

// AC 1 (RC-11): the job needs no request, token or signed-in user
test('the job runs with no one signed in and still creates notifications', async () => {
  await task(ana, due3);
  expect(await runDeadlineJob(NOW)).toBe(1);
  expect(await Notification.countDocuments({ userId: ana._id })).toBe(1);
});

describe('edge cases', () => {
  test('milestones 2 and 4 days ahead get no notification', async () => {
    await task(ana, await milestone('Two days', '2027-01-04'));
    await task(ana, await milestone('Four days', '2027-01-06'));
    expect(await runDeadlineJob(NOW)).toBe(0);
  });

  test('a proposed (not accepted) task gets none', async () => {
    await task(ana, due3, { status: 'proposed' });
    expect(await runDeadlineJob(NOW)).toBe(0);
  });

  test('a complete task gets none', async () => {
    await task(ana, due3, { progress: 'complete' });
    expect(await runDeadlineJob(NOW)).toBe(0);
  });

  test('an unassigned task, or one whose assignee left the project, gets none', async () => {
    await Task.create({ projectId: proj._id, milestoneId: due3._id, objectiveIds: [], status: 'active', reason: 'r' });
    await task(ana, due3);
    await Membership.deleteOne({ userId: ana._id, projectId: proj._id });
    expect(await runDeadlineJob(NOW)).toBe(0);
  });

  test('running twice on the same day creates no duplicates', async () => {
    await task(ana, due3);
    expect(await runDeadlineJob(NOW)).toBe(1);
    expect(await runDeadlineJob(new Date('2027-01-02T18:00:00Z'))).toBe(0);
    expect(await Notification.countDocuments()).toBe(1);
  });

  test('UTC date boundary: 23:30 UTC counts from that UTC date, 00:30 UTC from the next', async () => {
    const jan4 = await milestone('Jan 4', '2027-01-04');
    await task(ana, jan4);
    await task(ben, due3);
    expect(await runDeadlineJob(new Date('2027-01-01T23:30:00Z'))).toBe(1);
    expect(await notified()).toEqual([ana.id]);
    expect(await runDeadlineJob(new Date('2027-01-02T00:30:00Z'))).toBe(1);
    expect((await notified()).sort()).toEqual([ana.id, ben.id].sort());
  });

  test('GET drops a notification once the member leaves the project', async () => {
    await task(ana, due3);
    await runDeadlineJob(NOW);
    await Membership.deleteOne({ userId: ana._id, projectId: proj._id });
    expect((await list(ana)).body.notifications).toEqual([]);
  });

  test('GET drops a notification whose task is gone', async () => {
    const t = await task(ana, due3);
    await runDeadlineJob(NOW);
    await Task.deleteOne({ _id: t._id });
    expect((await list(ana)).body.notifications).toEqual([]);
  });
});

describe('PATCH /api/notifications/:id/read', () => {
  test('marks the caller’s own notification read; a second call keeps the first readAt', async () => {
    await task(ana, due3);
    await runDeadlineJob(NOW);
    const n = await Notification.findOne({ userId: ana._id });
    const patch = () => request(app).patch(`/api/notifications/${n.id}/read`).set('Authorization', bearer(ana));
    expect((await patch()).status).toBe(204);
    const first = (await Notification.findById(n._id)).readAt;
    expect(first).toBeInstanceOf(Date);
    expect((await patch()).status).toBe(204);
    expect((await Notification.findById(n._id)).readAt).toEqual(first);
    expect((await list(ana)).body.notifications[0].read).toBe(true);
  });

  test('unknown and invalid ids get 404', async () => {
    for (const id of [new mongoose.Types.ObjectId().toString(), 'not-an-id']) {
      const res = await request(app).patch(`/api/notifications/${id}/read`).set('Authorization', bearer(ana));
      expect(res.status).toBe(404);
    }
  });
});

describe('negative', () => {
  test('a member cannot read or mark another member’s notifications', async () => {
    await task(ana, due3);
    await runDeadlineJob(NOW);
    const n = await Notification.findOne({ userId: ana._id });
    expect((await list(ben)).body.notifications).toEqual([]);
    expect((await list(cal)).body.notifications).toEqual([]); // other project too
    for (const u of [ben, cal, lead]) {
      const res = await request(app).patch(`/api/notifications/${n.id}/read`).set('Authorization', bearer(u));
      expect(res.status).toBe(404);
    }
    expect((await Notification.findById(n._id)).readAt).toBeNull();
  });

  test('no token gets 401 on GET and PATCH', async () => {
    const id = new mongoose.Types.ObjectId().toString();
    expect((await request(app).get('/api/notifications')).status).toBe(401);
    expect((await request(app).patch(`/api/notifications/${id}/read`)).status).toBe(401);
  });

  test('no client endpoint can trigger the job', async () => {
    await task(ana, due3);
    const attempts = [
      ['post', '/api/notifications/run'],
      ['get', '/api/notifications/run'],
      ['post', '/api/notifications/job'],
      ['get', '/api/notifications/job'],
      ['post', '/api/notifications'],
    ];
    for (const [method, url] of attempts) {
      for (const auth of [null, bearer(lead)]) {
        const req = request(app)[method](url);
        const res = await (auth ? req.set('Authorization', auth) : req);
        expect([401, 404]).toContain(res.status);
      }
    }
    expect(await Notification.countDocuments()).toBe(0);
  });
});

describe('scheduleDeadlineJob', () => {
  afterEach(() => jest.restoreAllMocks());

  test('runs once at startup, then at the next 06:00 UTC, and stop cancels it', async () => {
    const realSetTimeout = global.setTimeout;
    const scheduled = [];
    // Capture only the scheduler's own day-scale timers; let the database driver's timers through.
    jest.spyOn(global, 'setTimeout').mockImplementation((fn, ms, ...rest) => {
      if (ms < 60 * 60 * 1000) return realSetTimeout(fn, ms, ...rest);
      const handle = { fn, ms, unref: () => handle };
      scheduled.push(handle);
      return handle;
    });
    const clear = jest.spyOn(global, 'clearTimeout').mockImplementation(() => {});
    const nowSpy = jest.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-01-02T00:00:00Z'));
    const log = { log: jest.fn(), error: jest.fn() };

    const stop = scheduleDeadlineJob({ log });
    expect(scheduled).toHaveLength(1);
    expect(scheduled[0].ms).toBe(6 * 60 * 60 * 1000); // midnight -> 06:00 UTC
    await new Promise((r) => realSetTimeout(r, 200));
    expect(log.log).toHaveBeenCalledTimes(1); // the startup run

    nowSpy.mockReturnValue(Date.parse('2027-01-02T06:00:00Z'));
    scheduled[0].fn(); // 06:00 arrives
    await new Promise((r) => realSetTimeout(r, 200));
    expect(log.log).toHaveBeenCalledTimes(2);
    expect(log.error).not.toHaveBeenCalled();
    expect(scheduled).toHaveLength(2);
    expect(scheduled[1].ms).toBe(24 * 60 * 60 * 1000); // then the following 06:00

    stop();
    expect(clear).toHaveBeenCalledWith(scheduled[1]);
  });
});
