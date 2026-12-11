const mongoose = require('mongoose');
const request = require('supertest');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const { MongoMemoryServer } = require('mongodb-memory-server');
const { createApp } = require('../src/app');
const User = require('../src/models/User');
const Project = require('../src/models/Project');
const Membership = require('../src/models/Membership');
const Post = require('../src/models/Post');

// Issue #26 (TMP-18), frame D2 discussion board (US-06, RC-03).
jest.setTimeout(120000);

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
  await Promise.all([User, Project, Membership, Post].map((M) => M.deleteMany({})));
});

afterAll(async () => {
  await mongoose.disconnect();
  if (mongod) await mongod.stop();
});

const bearer = (u) => `Bearer ${jwt.sign({ sub: u.id }, SECRET, { algorithm: 'HS256', expiresIn: '1h' })}`;
const base = (p) => `/api/projects/${p.id}/posts`;
const auth = (req, u) => (u ? req.set('Authorization', bearer(u)) : req);
const board = (p, u) => auth(request(app).get(base(p)), u);
const post = (p, u, body) => auth(request(app).post(base(p)), u).send(body);
const reply = (p, u, postId, body) => auth(request(app).post(`${base(p)}/${postId}/replies`), u).send(body);

describe('post and reply (US-06)', () => {
  test('a member posts, a teammate replies; both shown with author and time, reply nested under the post', async () => {
    const p = await post(projA, lena, { title: '  Survey draft  ', body: '  First pass is up.  ' });
    expect(p.status).toBe(201);
    expect(p.body.post).toEqual({ id: expect.any(String), createdAt: expect.any(String) });

    const r = await reply(projA, priya, p.body.post.id, { body: 'Looks good.' });
    expect(r.status).toBe(201);
    expect(r.body.reply).toEqual({ id: expect.any(String), createdAt: expect.any(String) });

    const res = await board(projA, lena);
    expect(res.status).toBe(200);
    expect(res.body.posts).toEqual([
      {
        id: p.body.post.id,
        title: 'Survey draft',
        author: { id: lena.id, name: 'Lena' },
        body: 'First pass is up.',
        createdAt: p.body.post.createdAt,
        replies: [{ id: r.body.reply.id, author: { id: priya.id, name: 'Priya' }, body: 'Looks good.', createdAt: r.body.reply.createdAt }],
      },
    ]);
  });

  test('posts are newest first, replies oldest first', async () => {
    const first = await post(projA, priya, { title: 'First', body: 'a' });
    const second = await post(projA, lena, { title: 'Second', body: 'b' });
    await reply(projA, lena, first.body.post.id, { body: 'r1' });
    await reply(projA, priya, first.body.post.id, { body: 'r2' });
    await reply(projA, lena, first.body.post.id, { body: 'r3' });

    const { posts } = (await board(projA, priya)).body;
    expect(posts.map((x) => x.title)).toEqual(['Second', 'First']);
    expect(posts[0].id).toBe(second.body.post.id);
    expect(posts[1].replies.map((x) => x.body)).toEqual(['r1', 'r2', 'r3']);
    expect(posts[0].replies).toEqual([]);
  });

  test('client-sent author, time, parent and project fields are ignored', async () => {
    const other = await post(projA, priya, { title: 'Other', body: 'x' });
    const p = await post(projA, lena, {
      title: 'Mine', body: 'y', authorId: omar.id, createdAt: '2000-01-01T00:00:00.000Z', parentId: other.body.post.id, projectId: projB.id,
    });
    expect(p.status).toBe(201);
    const saved = await Post.findById(p.body.post.id).lean();
    expect(String(saved.authorId)).toBe(lena.id);
    expect(String(saved.projectId)).toBe(projA.id);
    expect(saved.parentId).toBeNull();
    expect(Date.now() - saved.createdAt.getTime()).toBeLessThan(60000);

    const r = await reply(projA, lena, other.body.post.id, { body: 'z', authorId: omar.id, createdAt: '2000-01-01T00:00:00.000Z', title: 'Sneaky' });
    expect(r.status).toBe(201);
    const savedReply = await Post.findById(r.body.reply.id).lean();
    expect(String(savedReply.authorId)).toBe(lena.id);
    expect(savedReply.title).toBeUndefined();
    expect(Date.now() - savedReply.createdAt.getTime()).toBeLessThan(60000);

    const { posts } = (await board(projA, lena)).body;
    expect(posts.map((x) => x.title)).toEqual(['Mine', 'Other']); // still top-level
  });

  test('threads are one level deep: replying to a reply is 404 and nothing is saved', async () => {
    const p = await post(projA, priya, { title: 'T', body: 'b' });
    const r = await reply(projA, lena, p.body.post.id, { body: 'level 1' });
    const deep = await reply(projA, priya, r.body.reply.id, { body: 'level 2' });
    expect(deep.status).toBe(404);
    expect(await Post.countDocuments()).toBe(2);
  });

  test('replying to an invalid or unknown post id is 404', async () => {
    expect((await reply(projA, lena, 'not-an-id', { body: 'x' })).status).toBe(404);
    expect((await reply(projA, lena, new mongoose.Types.ObjectId().toString(), { body: 'x' })).status).toBe(404);
  });

  test('a plain member (not lead) can post and reply', async () => {
    const p = await post(projA, lena, { title: 'From a member', body: 'b' });
    expect(p.status).toBe(201);
    expect((await reply(projA, lena, p.body.post.id, { body: 'self reply' })).status).toBe(201);
  });
});

describe('validation', () => {
  test.each([
    ['missing title', { body: 'b' }],
    ['blank title', { title: '   ', body: 'b' }],
    ['non-string title', { title: 42, body: 'b' }],
    ['title over 120', { title: 'x'.repeat(121), body: 'b' }],
    ['missing body', { title: 't' }],
    ['blank body', { title: 't', body: '  \n ' }],
    ['body over 4000', { title: 't', body: 'x'.repeat(4001) }],
  ])('post with %s is 400 and nothing is saved', async (_, payload) => {
    const res = await post(projA, lena, payload);
    expect(res.status).toBe(400);
    expect(res.body.error).toEqual(expect.any(String));
    expect(await Post.countDocuments()).toBe(0);
  });

  test('title of exactly 120 and body of exactly 4000 (after trimming) are accepted', async () => {
    const res = await post(projA, lena, { title: ` ${'t'.repeat(120)} `, body: ` ${'b'.repeat(4000)} ` });
    expect(res.status).toBe(201);
  });

  test.each([
    ['missing body', {}],
    ['blank body', { body: '   ' }],
    ['body over 4000', { body: 'x'.repeat(4001) }],
  ])('reply with %s is 400', async (_, payload) => {
    const p = await post(projA, priya, { title: 'T', body: 'b' });
    const res = await reply(projA, lena, p.body.post.id, payload);
    expect(res.status).toBe(400);
    expect(await Post.countDocuments()).toBe(1);
  });

  test('the model requires a title on a top-level post and forbids one on a reply', async () => {
    const top = new Post({ projectId: projA._id, authorId: lena._id, body: 'b', createdAt: new Date() });
    await expect(top.validate()).rejects.toThrow(/title/);
    const r = new Post({ projectId: projA._id, authorId: lena._id, parentId: new mongoose.Types.ObjectId(), title: 'T', body: 'b', createdAt: new Date() });
    await expect(r.validate()).rejects.toThrow(/title/);
  });
});

describe('access (RC-03)', () => {
  test('unauthenticated GET and POSTs are 401', async () => {
    const p = await post(projA, priya, { title: 'T', body: 'b' });
    expect((await board(projA)).status).toBe(401);
    expect((await post(projA, null, { title: 'T', body: 'b' })).status).toBe(401);
    expect((await reply(projA, null, p.body.post.id, { body: 'x' })).status).toBe(401);
    expect(await Post.countDocuments()).toBe(1);
  });

  test('a user from another project gets 404 reading, posting or replying on this board', async () => {
    const p = await post(projA, priya, { title: 'Secret plan', body: 'b' });
    const read = await board(projA, omar);
    expect(read.status).toBe(404);
    expect(JSON.stringify(read.body)).not.toMatch(/Secret plan/);
    expect((await post(projA, omar, { title: 'T', body: 'b' })).status).toBe(404);
    expect((await reply(projA, omar, p.body.post.id, { body: 'x' })).status).toBe(404);
    expect(await Post.countDocuments()).toBe(1);
  });

  test("replying to this project's post through another project's path is 404", async () => {
    const p = await post(projA, priya, { title: 'T', body: 'b' });
    const res = await reply(projB, omar, p.body.post.id, { body: 'x' });
    expect(res.status).toBe(404);
    expect(await Post.countDocuments()).toBe(1);
  });

  test("another project's posts never appear on this board", async () => {
    await post(projB, omar, { title: 'B only', body: 'b' });
    expect((await board(projA, lena)).body.posts).toEqual([]);
  });
});
