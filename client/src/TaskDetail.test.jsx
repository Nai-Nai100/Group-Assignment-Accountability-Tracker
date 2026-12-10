import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import TaskDetail from './TaskDetail.jsx';

// Issue #24 (TMP-16), frames B7 Task detail and B8 Complete with evidence.
const json = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
const PROJECT = { id: '1', name: 'Transit study', role: 'member' };
const URL_BASE = '/api/projects/1/tasks/t1';
const LENA = { id: 'u-lena', name: 'Lena' };
const LINK = 'https://docs.example.com/schema';
const MB = 1024 * 1024;

const baseTask = (over = {}) => ({
  id: 't1',
  objective: 'Design a relational schema',
  reason: 'Covers the objective. Assigned to Lena.',
  progress: 'not_started',
  milestone: { title: 'Draft', dueDate: '2027-01-05T00:00:00.000Z' },
  assignee: LENA,
  canEdit: true,
  updates: [],
  ...over,
});

// A small fake API that keeps the task in memory, like the server: PUT /status and POST /evidence add an update.
function stubApi(task, { postError } = {}) {
  let n = 0;
  const add = (u) => task.updates.push({ id: `p${++n}`, author: LENA, mine: true, progress: null, evidence: null, note: '', createdAt: '2026-12-10T10:00:00.000Z', ...u });
  const fetchMock = vi.fn((url, opts = {}) => {
    if (url === URL_BASE && !opts.method) return json(200, { task: structuredClone(task) });
    if (url === `${URL_BASE}/status`) {
      const { progress } = JSON.parse(opts.body);
      task.progress = progress;
      add({ progress });
      return json(201, { progress });
    }
    if (url === `${URL_BASE}/evidence`) {
      if (postError) return json(400, { error: postError });
      if (opts.headers['Content-Type'] === 'application/json') {
        const { link, note } = JSON.parse(opts.body);
        add({ evidence: { kind: 'link', url: link }, note });
      } else {
        add({ evidence: { kind: 'file', name: decodeURIComponent(opts.headers['X-File-Name']), size: opts.body.size } });
      }
      return json(201, { update: { id: `p${n}` } });
    }
    if (url.endsWith('/file')) return Promise.resolve({ ok: true, status: 200, blob: async () => new Blob(['x']) });
    return json(404, { error: 'Not found.' });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const renderPage = (onSignOut = () => {}) => render(<TaskDetail token="tok123" project={PROJECT} taskId="t1" onSignOut={onSignOut} />);
const loaded = () => screen.findByRole('heading', { level: 1, name: 'Design a relational schema' });
const linkInput = () => screen.getByRole('textbox', { name: 'Link URL' });
const posts = (fetchMock) => fetchMock.mock.calls.filter(([, o]) => o?.method === 'POST');
const statusButton = (name) => within(screen.getByRole('group', { name: 'Status' })).getByRole('button', { name });
const fileOf = (name, size) => {
  const file = new File(['x'], name, { type: 'text/plain' });
  if (size !== undefined) Object.defineProperty(file, 'size', { value: size });
  return file;
};

function reset() {
  cleanup();
  vi.unstubAllGlobals();
}
beforeEach(reset);
afterEach(reset);

describe('Task detail (B7)', () => {
  test('shows the objective, the status by symbol and text, the facts and the reason; the heading gets focus', async () => {
    const fetchMock = stubApi(baseTask());
    renderPage();
    const h1 = await loaded();
    expect(fetchMock.mock.calls[0][0]).toBe(URL_BASE);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer tok123');
    await waitFor(() => expect(h1).toHaveFocus());
    const chip = document.getElementById('task-progress');
    expect(chip).toHaveTextContent('○ Not started');
    expect(within(chip).getByText('○', { exact: false })).toHaveAttribute('aria-hidden', 'true');
    const facts = screen.getByRole('region', { name: 'Task details' });
    expect(facts).toHaveTextContent('Assigned toLena');
    expect(facts).toHaveTextContent('MilestoneDraft');
    expect(facts).toHaveTextContent('Due5 Jan 2027');
    expect(facts).toHaveTextContent('Allocation reason: Covers the objective. Assigned to Lena.');
  });

  test('the assignee changes the status with aria-pressed buttons; the change is announced and logged', async () => {
    const fetchMock = stubApi(baseTask());
    renderPage();
    await loaded();
    expect(statusButton('Not started')).toHaveAttribute('aria-pressed', 'true');
    fireEvent.click(statusButton('In progress'));
    await waitFor(() => expect(statusButton('In progress')).toHaveAttribute('aria-pressed', 'true'));
    expect(statusButton('Not started')).toHaveAttribute('aria-pressed', 'false');
    const put = fetchMock.mock.calls.find(([, o]) => o?.method === 'PUT');
    expect(put[0]).toBe(`${URL_BASE}/status`);
    expect(JSON.parse(put[1].body)).toEqual({ progress: 'in_progress' });
    expect(put[1].headers.Authorization).toBe('Bearer tok123');
    expect(screen.getAllByRole('status').at(-1)).toHaveTextContent('Status changed to In progress.');
    expect(screen.getByRole('region', { name: 'Activity' })).toHaveTextContent('Status changed to In progress');
  });

  test('a teammate gets a read-only view: no status buttons or form, but sees the evidence', async () => {
    stubApi(baseTask({ canEdit: false, updates: [{ id: 'e1', author: LENA, mine: false, progress: null, evidence: { kind: 'link', url: LINK }, note: 'Draft', createdAt: '2026-12-10T10:00:00.000Z' }] }));
    renderPage();
    await loaded();
    expect(screen.getByText("Only Lena can update this task's status and evidence.")).toBeVisible();
    expect(screen.queryByRole('group', { name: 'Status' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Attach evidence' })).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'Link URL' })).toBeNull();
    const link = within(screen.getByRole('region', { name: 'Evidence' })).getByRole('link', { name: `${LINK} (opens in a new tab)` });
    expect(link).toHaveAttribute('href', LINK);
  });

  test('an edited note shows "note edited <time>" in the meta line; an unedited one does not', async () => {
    const at = '2026-12-10T10:00:00.000Z';
    const ev = (id, url, editedAt) => ({ id, author: LENA, mine: false, progress: null, evidence: { kind: 'link', url }, note: 'n', createdAt: at, editedAt });
    stubApi(baseTask({ canEdit: false, updates: [ev('e1', LINK, '2026-12-11T09:30:00.000Z'), ev('e2', 'https://b.example.com/', null)] }));
    renderPage();
    await loaded();
    const [edited, plain] = within(screen.getByRole('region', { name: 'Evidence' })).getAllByRole('listitem');
    const editedText = new Date('2026-12-11T09:30:00.000Z').toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
    expect(edited).toHaveTextContent(`Lena · ${new Date(at).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })} · note edited ${editedText}`);
    expect(plain).not.toHaveTextContent('note edited');
  });

  test('a 404 shows "Task unavailable" with an alert; a 401 signs out', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json(404, {})));
    renderPage();
    expect(await screen.findByRole('heading', { level: 1, name: 'Task unavailable' })).toBeVisible();
    expect(screen.getByRole('alert')).toHaveTextContent('Task not found.');
    cleanup();
    vi.stubGlobal('fetch', vi.fn(() => json(401, {})));
    const onSignOut = vi.fn();
    renderPage(onSignOut);
    await waitFor(() => expect(onSignOut).toHaveBeenCalled());
  });

  test('activity is listed newest first', async () => {
    const at = '2026-12-10T10:00:00.000Z';
    stubApi(baseTask({
      updates: [
        { id: 'a', author: LENA, mine: true, progress: 'in_progress', evidence: null, note: '', createdAt: at },
        { id: 'b', author: LENA, mine: true, progress: null, evidence: { kind: 'link', url: LINK }, note: '', createdAt: at },
      ],
    }));
    renderPage();
    await loaded();
    const items = within(screen.getByRole('region', { name: 'Activity' })).getAllByRole('listitem');
    expect(items[0]).toHaveTextContent(`Attached evidence: ${LINK}`);
    expect(items[1]).toHaveTextContent('Status changed to In progress');
  });
});

describe('Attach evidence (B8)', () => {
  test('attach a link with a note: sent as JSON, listed as a new-tab link with noopener noreferrer, form cleared', async () => {
    const fetchMock = stubApi(baseTask());
    renderPage();
    await loaded();
    fireEvent.change(linkInput(), { target: { value: LINK } });
    fireEvent.change(screen.getByLabelText('Short note (optional)'), { target: { value: 'First draft' } });
    fireEvent.click(screen.getByRole('button', { name: 'Attach evidence' }));
    const link = await within(screen.getByRole('region', { name: 'Evidence' })).findByRole('link', { name: `${LINK} (opens in a new tab)` });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText('First draft')).toBeVisible();
    const [[url, opts]] = posts(fetchMock);
    expect(url).toBe(`${URL_BASE}/evidence`);
    expect(JSON.parse(opts.body)).toEqual({ link: LINK, note: 'First draft' });
    expect(linkInput()).toHaveValue('');
    expect(screen.getByLabelText('Short note (optional)')).toHaveValue('');
    expect(screen.getAllByRole('status').at(-1)).toHaveTextContent('Evidence attached.');
    expect(fetchMock.mock.calls.some(([, o]) => o?.method === 'PUT')).toBe(false); // status unchanged
  });

  test('attach and mark complete: posts the evidence, then sets complete; the button goes and focus moves to Attach evidence', async () => {
    const fetchMock = stubApi(baseTask());
    renderPage();
    await loaded();
    fireEvent.change(linkInput(), { target: { value: LINK } });
    fireEvent.click(screen.getByRole('button', { name: 'Attach and mark complete' }));
    await waitFor(() => expect(document.getElementById('task-progress')).toHaveTextContent('● Complete'));
    const writes = fetchMock.mock.calls.filter(([, o]) => o?.method);
    expect(writes.map(([u, o]) => `${o.method} ${u}`)).toEqual([`POST ${URL_BASE}/evidence`, `PUT ${URL_BASE}/status`]);
    expect(JSON.parse(writes[1][1].body)).toEqual({ progress: 'complete' });
    expect(screen.queryByRole('button', { name: 'Attach and mark complete' })).toBeNull();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Attach evidence' })).toHaveFocus());
    expect(screen.getAllByRole('status').at(-1)).toHaveTextContent('Evidence attached and task marked complete.');
  });

  test('attach a file: raw body with the URI-encoded name; downloading it uses the token', async () => {
    const fetchMock = stubApi(baseTask());
    URL.createObjectURL = vi.fn(() => 'blob:x'); // not provided by jsdom
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole('radio', { name: 'File' }));
    const file = fileOf('schema é.txt');
    fireEvent.change(screen.getByLabelText('File, up to 20 MB'), { target: { files: [file] } });
    fireEvent.change(screen.getByLabelText('Short note (optional)'), { target: { value: 'See §2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Attach evidence' }));
    const btn = await screen.findByRole('button', { name: 'schema é.txt (download)' });
    const [[, opts]] = posts(fetchMock);
    expect(opts.body).toBe(file);
    expect(opts.headers).toMatchObject({
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent('schema é.txt'),
      'X-Note': encodeURIComponent('See §2'),
      Authorization: 'Bearer tok123',
    });

    fireEvent.click(btn);
    await waitFor(() => expect(click).toHaveBeenCalled());
    const dl = fetchMock.mock.calls.find(([u]) => u.endsWith('/file'));
    expect(dl[0]).toBe(`${URL_BASE}/evidence/p1/file`);
    expect(dl[1].headers.Authorization).toBe('Bearer tok123');
    click.mockRestore();
  });

  test.each([
    ['an empty link', 'link', '', 'Enter a link to attach.'],
    ['a javascript: link', 'link', 'javascript:alert(1)', 'Enter a full link starting with https://'],
    ['no file chosen', 'file', null, 'Choose a file to attach.'],
    ['a file over 20 MB', 'file', fileOf('big.zip', 20 * MB + 1), 'The file is larger than 20 MB.'],
    ['an empty file', 'file', fileOf('empty.txt', 0), 'The file is empty.'],
  ])('form error for %s goes to an alert and nothing is sent', async (_, kind, value, message) => {
    const fetchMock = stubApi(baseTask());
    renderPage();
    await loaded();
    if (kind === 'link') {
      fireEvent.change(linkInput(), { target: { value } });
    } else {
      fireEvent.click(screen.getByRole('radio', { name: 'File' }));
      if (value) fireEvent.change(screen.getByLabelText('File, up to 20 MB'), { target: { files: [value] } });
    }
    fireEvent.click(screen.getByRole('button', { name: 'Attach evidence' })); // the form is noValidate
    expect(await screen.findByRole('alert')).toHaveTextContent(message);
    const input = kind === 'link' ? linkInput() : screen.getByLabelText('File, up to 20 MB');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', 'evidence-error');
    expect(posts(fetchMock)).toHaveLength(0);
  });

  test('the form is noValidate and its radios are grouped under "Evidence type"', async () => {
    stubApi(baseTask());
    renderPage();
    await loaded();
    const form = screen.getByRole('button', { name: 'Attach evidence' }).closest('form');
    expect(form).toHaveAttribute('novalidate');
    expect(within(screen.getByRole('group', { name: 'Evidence type' })).getAllByRole('radio')).toHaveLength(2);
    expect(linkInput()).not.toHaveAttribute('aria-invalid');
  });

  test('submitting the same empty link twice still leaves the alert with the message', async () => {
    stubApi(baseTask());
    renderPage();
    await loaded();
    const submit = screen.getByRole('button', { name: 'Attach evidence' });
    fireEvent.click(submit);
    const first = await screen.findByRole('alert');
    expect(first).toHaveTextContent(/^Enter a link to attach\.\s*$/);
    fireEvent.click(submit);
    // The text changes (a trailing space is added) so it is announced again; \s accepts a space or U+00A0.
    await waitFor(() => expect(screen.getByRole('alert').textContent).toMatch(/^Enter a link to attach\.\s$/));
    expect(screen.getByRole('alert')).toHaveTextContent(/Enter a link to attach\./);
    expect(linkInput()).toHaveAttribute('aria-invalid', 'true');
  });

  test('the error stays until a successful attach clears it', async () => {
    stubApi(baseTask());
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Attach evidence' }));
    await screen.findByRole('alert');
    fireEvent.change(linkInput(), { target: { value: LINK } });
    expect(screen.getByRole('alert')).toHaveTextContent(/Enter a link to attach/);
    fireEvent.click(screen.getByRole('button', { name: 'Attach evidence' }));
    await within(screen.getByRole('region', { name: 'Evidence' })).findByRole('link', { name: `${LINK} (opens in a new tab)` });
    expect(screen.queryByRole('alert')).toBeNull();
    expect(linkInput()).not.toHaveAttribute('aria-invalid');
  });

  test('a server error is shown in the alert', async () => {
    stubApi(baseTask(), { postError: 'The note can be up to 280 characters.' });
    renderPage();
    await loaded();
    fireEvent.change(linkInput(), { target: { value: LINK } });
    fireEvent.click(screen.getByRole('button', { name: 'Attach evidence' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Not attached: The note can be up to 280 characters.');
  });
});
