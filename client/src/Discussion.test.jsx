import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Discussion from './Discussion.jsx';

// Issue #26 (TMP-18), frame D2 Discussion board (US-06, RC-03, RC-09).
const json = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
const PROJECT = { id: '1', name: 'Transit study', role: 'member' };
const API = '/api/projects/1/posts';

const POST = {
  id: 'p1',
  title: 'Survey draft',
  author: { id: 'u1', name: 'Lena' },
  body: 'First pass is up.',
  createdAt: '2026-12-10T10:00:00.000Z',
  replies: [{ id: 'r1', author: { id: 'u2', name: 'Priya' }, body: 'Looks good.', createdAt: '2026-12-10T11:00:00.000Z' }],
};

// A small in-memory board: POSTs add to it, unless a status override is given.
function stubApi(initial = [POST], { getStatus = 200, postStatus = 201, error = 'Server said no.' } = {}) {
  let posts = structuredClone(initial);
  const fetchMock = vi.fn((url, opts = {}) => {
    if (!opts.method) return json(getStatus, { posts });
    if (postStatus !== 201) return json(postStatus, { error });
    const payload = JSON.parse(opts.body);
    const createdAt = '2026-12-10T12:00:00.000Z';
    const author = { id: 'me', name: 'Omar' };
    if (url === API) {
      posts = [{ id: `p${posts.length + 1}`, title: payload.title.trim(), author, body: payload.body.trim(), createdAt, replies: [] }, ...posts];
      return json(201, { post: { id: posts[0].id, createdAt } });
    }
    const parent = posts.find((p) => url === `${API}/${p.id}/replies`);
    parent.replies.push({ id: `r${parent.replies.length + 9}`, author, body: payload.body.trim(), createdAt });
    return json(201, { reply: { id: 'rx', createdAt } });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const renderPage = (onSignOut = () => {}) => render(<Discussion token="tok123" project={PROJECT} onSignOut={onSignOut} />);
const loaded = () => screen.findByRole('heading', { level: 1, name: 'Discussion board' });
const article = (title) => within(screen.getByRole('article', { name: title }));
const posts = () => screen.getAllByRole('article').map((a) => within(a).getByRole('heading', { level: 2 }).textContent);

function reset() {
  cleanup();
  vi.unstubAllGlobals();
}
beforeEach(reset);
afterEach(reset);

describe('Discussion board (D2)', () => {
  test('loads with the token and focuses the h1', async () => {
    const fetchMock = stubApi();
    renderPage();
    const h1 = await loaded();
    await waitFor(() => expect(h1).toHaveFocus());
    expect(fetchMock.mock.calls[0][0]).toBe(API);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer tok123');
  });

  test('a post shows its title, author, time, reply count, body and nested replies', async () => {
    stubApi();
    renderPage();
    await loaded();
    const a = article('Survey draft');
    expect(a.getByRole('heading', { level: 2, name: 'Survey draft' })).toBeInTheDocument();
    expect(a.getByText(/^Lena · .+ · 1 reply$/)).toBeInTheDocument();
    expect(a.getByText('First pass is up.')).toBeInTheDocument();
    const replies = within(a.getByRole('list', { name: 'Replies to Survey draft' }));
    expect(replies.getByText('Priya')).toBeInTheDocument();
    expect(replies.getByText('Looks good.')).toBeInTheDocument();
  });

  test('the reply count is plural for zero or several replies', async () => {
    stubApi([{ ...POST, replies: [] }]);
    renderPage();
    await loaded();
    expect(article('Survey draft').getByText(/· 0 replies$/)).toBeInTheDocument();
    expect(article('Survey draft').queryByRole('list')).toBeNull();
  });

  test('empty board shows the empty state', async () => {
    stubApi([]);
    renderPage();
    await loaded();
    expect(screen.getByText('No posts yet. Start the first one above.')).toBeInTheDocument();
  });

  test('the new post form is labelled and has noValidate', async () => {
    stubApi();
    renderPage();
    await loaded();
    const form = screen.getByRole('form', { name: 'New post' });
    expect(form).toHaveAttribute('novalidate');
    expect(within(form).getByLabelText('Title')).toBeInTheDocument();
    expect(within(form).getByLabelText('Post')).toBeInTheDocument();
  });

  test('blank title or body shows an alert, marks the inputs invalid and sends nothing', async () => {
    const fetchMock = stubApi();
    renderPage();
    await loaded();
    const title = screen.getByLabelText('Title');
    const body = screen.getByLabelText('Post');
    fireEvent.click(screen.getByRole('button', { name: 'Publish post' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Give the post a title.');
    // Only the field that failed is marked.
    expect(title).toHaveAttribute('aria-invalid', 'true');
    expect(title).toHaveAttribute('aria-describedby', 'post-error');
    expect(body).not.toHaveAttribute('aria-invalid');
    expect(body).not.toHaveAttribute('aria-describedby');

    fireEvent.change(title, { target: { value: 'Agenda' } });
    fireEvent.change(body, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish post' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Write something in the post.');
    expect(body).toHaveAttribute('aria-invalid', 'true');
    expect(body).toHaveAttribute('aria-describedby', 'post-error');
    expect(title).not.toHaveAttribute('aria-invalid');
    expect(title).not.toHaveAttribute('aria-describedby');
    expect(fetchMock).toHaveBeenCalledTimes(1); // only the initial load
  });

  test('publishing sends the post, clears the form, shows it first and announces it', async () => {
    const fetchMock = stubApi();
    renderPage();
    await loaded();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Agenda' } });
    fireEvent.change(screen.getByLabelText('Post'), { target: { value: 'Meet Friday?' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish post' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Post published.'));
    const [url, opts] = fetchMock.mock.calls[1];
    expect(url).toBe(API);
    expect(opts.method).toBe('POST');
    expect(JSON.parse(opts.body)).toEqual({ title: 'Agenda', body: 'Meet Friday?' });
    expect(screen.getByLabelText('Title')).toHaveValue('');
    expect(screen.getByLabelText('Post')).toHaveValue('');
    expect(screen.getByLabelText('Title')).not.toHaveAttribute('aria-invalid');
    expect(posts()).toEqual(['Agenda', 'Survey draft']);
  });

  test('a server error on publish shows "Not published: <msg>"', async () => {
    stubApi([POST], { postStatus: 400, error: 'Give the post a title of up to 120 characters.' });
    renderPage();
    await loaded();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'Agenda' } });
    fireEvent.change(screen.getByLabelText('Post'), { target: { value: 'b' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish post' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not published: Give the post a title of up to 120 characters.');
    expect(screen.getByLabelText('Title')).toHaveValue('Agenda');
    // A server error marks both fields.
    for (const field of [screen.getByLabelText('Title'), screen.getByLabelText('Post')]) {
      expect(field).toHaveAttribute('aria-invalid', 'true');
      expect(field).toHaveAttribute('aria-describedby', 'post-error');
    }
  });

  test('clicking Reply while a send is in flight does nothing', async () => {
    let release;
    const fetchMock = stubApi([POST, { ...POST, id: 'p2', title: 'Agenda', replies: [] }]);
    const original = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((url, opts = {}) =>
      opts.method ? new Promise((resolve) => { release = () => resolve(original(url, opts)); }) : original(url, opts),
    );
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Reply to Survey draft' }));
    fireEvent.change(screen.getByLabelText('Reply to Survey draft'), { target: { value: 'On it.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post reply' }));
    await waitFor(() => expect(release).toBeDefined());
    fireEvent.click(screen.getByRole('button', { name: 'Reply to Agenda' }));
    expect(screen.queryByLabelText('Reply to Agenda', { selector: 'textarea' })).toBeNull();
    expect(screen.getByLabelText('Reply to Survey draft', { selector: 'textarea' })).toHaveValue('On it.');
    release();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Reply posted to “Survey draft”.'));
  });

  test('Reply opens a labelled reply box with focus; Cancel closes it and returns focus', async () => {
    stubApi();
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Reply to Survey draft' }));
    const box = screen.getByLabelText('Reply to Survey draft');
    expect(box.tagName).toBe('TEXTAREA');
    await waitFor(() => expect(box).toHaveFocus());
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('textbox', { name: 'Reply to Survey draft' })).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reply to Survey draft' })).toHaveFocus());
  });

  test('an empty reply shows "Write a reply first." and sends nothing', async () => {
    const fetchMock = stubApi();
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Reply to Survey draft' }));
    fireEvent.click(screen.getByRole('button', { name: 'Post reply' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Write a reply first.');
    expect(screen.getByLabelText('Reply to Survey draft')).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByLabelText('Reply to Survey draft')).toHaveAttribute('aria-describedby', 'reply-error-p1');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  test('posting a reply nests it, closes the form, returns focus and announces it', async () => {
    const fetchMock = stubApi();
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Reply to Survey draft' }));
    fireEvent.change(screen.getByLabelText('Reply to Survey draft'), { target: { value: 'On it.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post reply' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Reply posted to “Survey draft”.'));
    const [url, opts] = fetchMock.mock.calls[1];
    expect(url).toBe(`${API}/p1/replies`);
    expect(JSON.parse(opts.body)).toEqual({ body: 'On it.' });
    expect(screen.queryByRole('button', { name: 'Post reply' })).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Reply to Survey draft' })).toHaveFocus());
    const replies = within(article('Survey draft').getByRole('list', { name: 'Replies to Survey draft' }));
    expect(replies.getAllByRole('listitem')).toHaveLength(2);
    expect(replies.getByText('On it.')).toBeInTheDocument();
    expect(article('Survey draft').getByText(/· 2 replies$/)).toBeInTheDocument();
  });

  test('a server error on reply shows "Not posted: <msg>" and keeps the form open', async () => {
    stubApi([POST], { postStatus: 404, error: 'Post not found.' });
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Reply to Survey draft' }));
    fireEvent.change(screen.getByLabelText('Reply to Survey draft'), { target: { value: 'x' } });
    fireEvent.click(screen.getByRole('button', { name: 'Post reply' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not posted: Post not found.');
    expect(screen.getByLabelText('Reply to Survey draft')).toHaveValue('x');
  });

  test('a 401 on load signs out', async () => {
    stubApi([], { getStatus: 401 });
    const onSignOut = vi.fn();
    renderPage(onSignOut);
    await waitFor(() => expect(onSignOut).toHaveBeenCalled());
  });

  test('a 401 on publish signs out', async () => {
    stubApi([POST], { postStatus: 401 });
    const onSignOut = vi.fn();
    renderPage(onSignOut);
    await loaded();
    fireEvent.change(screen.getByLabelText('Title'), { target: { value: 'A' } });
    fireEvent.change(screen.getByLabelText('Post'), { target: { value: 'b' } });
    fireEvent.click(screen.getByRole('button', { name: 'Publish post' }));
    await waitFor(() => expect(onSignOut).toHaveBeenCalled());
  });

  test('a load failure shows an error alert', async () => {
    stubApi([], { getStatus: 404 });
    renderPage();
    await loaded();
    expect(screen.getByRole('alert')).toHaveTextContent('Could not load the discussion board.');
  });
});
