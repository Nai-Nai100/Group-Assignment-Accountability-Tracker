const mongoose = require('mongoose');
const request = require('supertest');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('../src/app');
const User = require('../src/models/User');
const Project = require('../src/models/Project');
const Membership = require('../src/models/Membership');
const Profile = require('../src/models/Profile');

jest.setTimeout(60000);

const SECRET = 'test-only-jwt-secret';
const PASSWORD = 'Correct-Horse-42';
const app = createApp({ jwtSecret: SECRET });

let mongod;
let priya; // leads A, member on B
let lena; // member on A
let sam; // member on A
let omar; // leads B
let dana; // leads C only
let projA;
let projB;
let projC;

beforeAll(async () => {
  mongod = await MongoMemoryServer.create();
  await mongoose.connect(mongod.getUri());
  await Promise.all([User.syncIndexes(), Project.syncIndexes(), Membership.syncIndexes(), Profile.syncIndexes()]);
});

beforeEach(async () => {
  const passwordHash = await bcrypt.hash(PASSWORD, 4);
  const user = (name) => User.create({ name, email: `${name.toLowerCase()}@university.edu`, passwordHash });
  [priya, lena, sam, omar, dana] = await Promise.all(['Priya', 'Lena', 'Sam', 'Omar', 'Dana'].map(user));
  projA = await Project.create({ name: 'Transit study', createdBy: priya._id, joinCode: '111111' });
  projB = await Project.create({ name: 'Bridge report', createdBy: omar._id, joinCode: '222222' });
  projC = await Project.create({ name: 'Secret plan', createdBy: dana._id, joinCode: '333333' });
  await Membership.create([
    { userId: priya._id, projectId: projA._id, role: 'lead' },
    { userId: lena._id, projectId: projA._id, role: 'member' },
    { userId: sam._id, projectId: projA._id, role: 'member' },
    { userId: omar._id, projectId: projB._id, role: 'lead' },
    { userId: priya._id, projectId: projB._id, role: 'member' },
    { userId: dana._id, projectId: projC._id, role: 'lead' },
  ]);
});

afterEach(async () => {
  await Promise.all([User.deleteMany({}), Project.deleteMany({}), Membership.deleteMany({}), Profile.deleteMany({})]);
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

const bearer = (u) => `Bearer ${jwt.sign({ sub: u.id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const url = (project, who = 'me') => `/api/projects/${project.id}/profiles/${who}`;
const getMine = (project, u) => {
  const req = request(app).get(url(project));
  return u ? req.set('Authorization', bearer(u)) : req;
};
const put = (project, u, body, who = 'me') => {
  const req = request(app).put(url(project, who)).send(body);
  return u ? req.set('Authorization', bearer(u)) : req;
};
const lists = (strengths, wantToPractice) => ({ strengths, wantToPractice });

describe('saving and reading your own profile', () => {
  test('GET returns empty lists before anything is saved', async () => {
    const res = await getMine(projA, lena);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ profile: lists([], []) });
  });

  test('AC1: a saved profile persists after signing out and back in (real sign-in route)', async () => {
    const saved = await put(projA, lena, lists(['Testing'], ['Front-end']));
    expect(saved.status).toBe(200);
    expect(saved.body).toEqual({ profile: lists(['Testing'], ['Front-end']) });

    const signin = await request(app).post('/api/auth/signin').send({ email: 'lena@university.edu', password: PASSWORD });
    expect(signin.status).toBe(200);
    const res = await request(app).get(url(projA)).set('Authorization', `Bearer ${signin.body.token}`);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ profile: lists(['Testing'], ['Front-end']) });
  });

  test('PUT with your own id works like "me", and a second save replaces the first', async () => {
    await put(projA, lena, lists(['Testing'], []));
    const res = await put(projA, lena, lists(['Back-end'], ['Slide design']), lena.id);
    expect(res.status).toBe(200);
    expect(await Profile.countDocuments({ userId: lena._id, projectId: projA._id })).toBe(1);
    expect((await getMine(projA, lena)).body.profile).toEqual(lists(['Back-end'], ['Slide design']));
  });

  test('the same user keeps a separate profile on each project', async () => {
    await put(projA, priya, lists(['Testing'], []));
    expect((await getMine(projB, priya)).body.profile).toEqual(lists([], []));
  });
});

describe('AC2: allocation input', () => {
  test('includes the lead profile alongside members, and nothing from other projects', async () => {
    await put(projA, priya, lists(['Slide design'], ['Data analysis']));
    await put(projA, lena, lists(['Testing'], ['Back-end']));
    await put(projB, priya, lists(['Other project skill'], []));
    await put(projB, omar, lists(['Bridge maths'], []));
    await put(projC, dana, lists(['Secret skill'], []));

    const inputs = await Profile.allocationInputs(projA._id);
    const byId = Object.fromEntries(inputs.map((i) => [String(i.userId), i]));
    expect(inputs).toHaveLength(3);
    expect(byId[priya.id]).toMatchObject({ role: 'lead', strengths: ['Slide design'], wantToPractice: ['Data analysis'] });
    expect(byId[lena.id]).toMatchObject({ role: 'member', strengths: ['Testing'], wantToPractice: ['Back-end'] });
    expect(byId[sam.id]).toMatchObject({ role: 'member', strengths: [], wantToPractice: [] });
    expect(JSON.stringify(inputs)).not.toMatch(/Other project skill|Bridge maths|Secret skill/);
  });
});

describe('AC3: only the owner may change a profile', () => {
  test("a member PUTting another member's profile gets 403 and it is unchanged", async () => {
    await put(projA, sam, lists(['Testing'], []));
    const res = await put(projA, lena, lists(['Hacked'], []), sam.id);
    expect(res.status).toBe(403);
    expect(res.body).toEqual({ error: 'You can only change your own skill profile.' });
    expect((await getMine(projA, sam)).body.profile).toEqual(lists(['Testing'], []));
    expect(await Profile.countDocuments({ userId: lena._id })).toBe(0);
  });

  test("the lead PUTting a member's profile gets 403", async () => {
    const res = await put(projA, priya, lists(['Hacked'], []), lena.id);
    expect(res.status).toBe(403);
    expect(await Profile.countDocuments({})).toBe(0);
  });
});

describe('AC4: outsiders and signed-out callers', () => {
  test('a user from another project gets 404 on GET and PUT, and nothing is created', async () => {
    expect((await getMine(projA, dana)).status).toBe(404);
    const res = await put(projA, dana, lists(['Testing'], []));
    expect(res.status).toBe(404);
    expect(res.text).not.toMatch(/Transit study|Priya|Lena/);
    expect(await Profile.countDocuments({})).toBe(0);
  });

  test('no token gets 401 on GET and PUT, and nothing is created', async () => {
    expect((await getMine(projA)).status).toBe(401);
    expect((await put(projA, null, lists(['Testing'], []))).status).toBe(401);
    expect(await Profile.countDocuments({})).toBe(0);
  });
});

describe('AC5: validation', () => {
  const tooMany = Array.from({ length: 21 }, (_, i) => `Skill ${i}`);
  const bad = {
    'a skill in both lists (case-insensitive)': lists(['Testing'], ['testing']),
    'a skill repeated in one list': lists(['Testing', 'TESTING '], []),
    'a list that is not an array': lists('Testing', []),
    'a missing list': { strengths: ['Testing'] },
    'a skill over 50 characters': lists(['x'.repeat(51)], []),
    'more than 20 skills': lists(tooMany, []),
    'an empty string': lists([''], []),
    'a whitespace-only string': lists(['   '], []),
    'a non-string item': lists([42], []),
  };

  test.each(Object.entries(bad))('400 for %s, nothing saved', async (_, body) => {
    const res = await put(projA, lena, body);
    expect(res.status).toBe(400);
    expect(await Profile.countDocuments({})).toBe(0);
  });

  test('accepts exactly 20 skills of 50 characters and trims whitespace', async () => {
    const twenty = Array.from({ length: 20 }, (_, i) => `${i}`.padEnd(50, 'x'));
    expect((await put(projA, lena, lists(twenty, []))).status).toBe(200);
    const res = await put(projA, lena, lists(['  Testing  '], ['\tFront-end ']));
    expect(res.status).toBe(200);
    expect(res.body.profile).toEqual(lists(['Testing'], ['Front-end']));
  });
});
