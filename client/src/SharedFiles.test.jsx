import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import SharedFiles from './SharedFiles.jsx';

// Issue #27 (TMP-19), frame D3 Shared files.
const json = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
const PROJECT = { id: '1', name: 'Transit study', role: 'member' };
const BASE = '/api/projects/1/files';
const MB = 1024 * 1024;

const milestones = () => [
  { id: 'm1', title: 'Draft', dueDate: '2027-01-05T00:00:00.000Z', files: [] },
  {
    id: 'm2',
    title: 'Final',
    dueDate: '2027-02-01T00:00:00.000Z',
    files: [{ id: 'f1', name: 'plan.pdf', size: 2048, uploader: { id: 'u1', name: 'Priya' }, uploadedAt: '2026-12-10T10:00:00.000Z' }],
  },
];

// A small fake API: POST adds the file under the chosen milestone, like the server.
function stubApi({ data = { milestones: milestones() }, postStatus = 201, postError } = {}) {
  const fetchMock = vi.fn((url, opts = {}) => {
    if (url === BASE && !opts.method) return json(200, structuredClone(data));
    if (url === BASE && opts.method === 'POST') {
      if (postStatus !== 201) return json(postStatus, postError ? { error: postError } : {});
      const file = { id: 'f2', name: decodeURIComponent(opts.headers['X-File-Name']), size: opts.body.size, uploader: { id: 'u2', name: 'Lena' }, uploadedAt: '2026-12-10T11:00:00.000Z' };
      data.milestones.find((m) => m.id === opts.headers['X-Milestone-Id']).files.push(file);
      return json(201, { file });
    }
    if (url.endsWith('/download')) return Promise.resolve({ ok: true, status: 200, blob: async () => new Blob(['x']) });
    return json(404, { error: 'Not found.' });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const renderPage = (onSignOut = vi.fn()) => {
  render(<SharedFiles token="tok123" project={PROJECT} onSignOut={onSignOut} />);
  return onSignOut;
};
const loaded = () => screen.findByRole('heading', { level: 1, name: 'Shared files' });
const fileOf = (name, size) => {
  const file = new File(['x'], name, { type: 'text/plain' });
  if (size !== undefined) Object.defineProperty(file, 'size', { value: size });
  return file;
};
const choose = (file) => fireEvent.change(screen.getByLabelText('Upload file'), { target: { files: [file] } });
const posts = (fetchMock) => fetchMock.mock.calls.filter(([, o]) => o?.method === 'POST');
const status = () => screen.getByRole('status');
const section = (title) => within(screen.getByRole('region', { name: title }));

function reset() {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
}
beforeEach(reset);
afterEach(reset);

describe('layout (frame D3, RC-09)', () => {
  test('focuses the h1 on load and shows the note line', async () => {
    stubApi();
    renderPage();
    const h1 = await loaded();
    await waitFor(() => expect(h1).toHaveFocus());
    expect(screen.getByText(/Files for the whole team, by milestone/)).toBeInTheDocument();
  });

  test('labelled controls: Milestone select defaults to the first milestone; file input has a hint', async () => {
    stubApi();
    renderPage();
    await loaded();
    expect(screen.getByRole('combobox', { name: 'Milestone' })).toHaveValue('m1');
    const input = screen.getByLabelText('Upload file');
    expect(input).toHaveAttribute('type', 'file');
    expect(input).toHaveAccessibleDescription('Choosing a file uploads it straight away to the milestone you picked.');
    expect(status()).toBeInTheDocument();
  });

  // #77: the stacked CSS layout relies on this DOM order inside .file-upload.
  test('upload form order: Milestone label/select, then Upload file label/input, then the hint right after', async () => {
    stubApi();
    renderPage();
    await loaded();
    const form = document.querySelector('.file-upload');
    const [first, second, third] = form.children;
    expect(form.children).toHaveLength(3);
    expect(first.tagName).toBe('LABEL');
    expect(first).toContainElement(screen.getByRole('combobox', { name: 'Milestone' }));
    expect(second.tagName).toBe('LABEL');
    expect(second).toContainElement(screen.getByLabelText('Upload file'));
    expect(third).toHaveAttribute('id', 'file-upload-hint');
    expect(second.nextElementSibling).toBe(third);
  });

  test('one section per milestone with due date, count, files with uploader and time; empty milestone says so', async () => {
    stubApi();
    renderPage();
    await loaded();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Draft', 'Final']);
    expect(section('Draft').getByText('Due 5 Jan 2027 · 0 files')).toBeInTheDocument();
    expect(section('Draft').getByText('No files for this milestone yet.')).toBeInTheDocument();
    expect(section('Final').getByText('Due 1 Feb 2027 · 1 file')).toBeInTheDocument();
    expect(section('Final').getByRole('button', { name: 'plan.pdf (download)' })).toBeInTheDocument();
    expect(section('Final').getByText('(2 KB)')).toBeInTheDocument();
    expect(section('Final').getByText(/^Uploaded by Priya · .*2026/)).toBeInTheDocument();
  });

  test('with no milestones: a message linking to the milestones page, no upload controls', async () => {
    stubApi({ data: { milestones: [] } });
    renderPage();
    await loaded();
    expect(screen.getByRole('link', { name: 'milestones' })).toHaveAttribute('href', '#/projects/1/milestones');
    expect(screen.queryByLabelText('Upload file')).toBeNull();
  });
});

describe('upload', () => {
  test('choosing a file uploads it to the chosen milestone, reloads the list and announces it', async () => {
    const fetchMock = stubApi();
    renderPage();
    await loaded();
    fireEvent.change(screen.getByRole('combobox', { name: 'Milestone' }), { target: { value: 'm2' } });
    const file = fileOf('notes é.txt');
    choose(file);
    expect(await section('Final').findByRole('button', { name: 'notes é.txt (download)' })).toBeInTheDocument();
    const [[url, opts]] = posts(fetchMock);
    expect(url).toBe(BASE);
    expect(opts.body).toBe(file);
    expect(opts.headers).toMatchObject({
      Authorization: 'Bearer tok123',
      'Content-Type': 'application/octet-stream',
      'X-File-Name': encodeURIComponent('notes é.txt'),
      'X-Milestone-Id': 'm2',
    });
    await waitFor(() => expect(status()).toHaveTextContent('notes é.txt uploaded to Final.'));
    expect(section('Final').getByText(/^Uploaded by Lena/)).toBeInTheDocument();
  });

  test.each([
    ['over 20 MB', 20 * MB + 1, 'big.zip not uploaded: the file is larger than 20 MB.'],
    ['empty', 0, 'big.zip not uploaded: the file is empty.'],
  ])('a file %s is announced and not sent', async (_, size, message) => {
    const fetchMock = stubApi();
    renderPage();
    await loaded();
    choose(fileOf('big.zip', size));
    expect(status()).toHaveTextContent(message);
    expect(posts(fetchMock)).toHaveLength(0);
  });

  test('a server error is announced', async () => {
    stubApi({ postStatus: 400, postError: 'Choose one of this project’s milestones.' });
    renderPage();
    await loaded();
    choose(fileOf('a.txt'));
    await waitFor(() => expect(status()).toHaveTextContent('a.txt not uploaded: Choose one of this project’s milestones.'));
  });

  test('a 401 on upload signs out', async () => {
    stubApi({ postStatus: 401 });
    const onSignOut = renderPage();
    await loaded();
    choose(fileOf('a.txt'));
    await waitFor(() => expect(onSignOut).toHaveBeenCalled());
  });

  test('a 401 on load signs out', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json(401, {})));
    const onSignOut = renderPage();
    await waitFor(() => expect(onSignOut).toHaveBeenCalled());
  });
});

describe('download', () => {
  test('downloads through the API with the token and the file name', async () => {
    const fetchMock = stubApi();
    URL.createObjectURL = vi.fn(() => 'blob:x'); // not provided by jsdom
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'plan.pdf (download)' }));
    await waitFor(() => expect(click).toHaveBeenCalled());
    expect(fetchMock).toHaveBeenCalledWith(`${BASE}/f1/download`, { headers: { Authorization: 'Bearer tok123' } });
    expect(click.mock.instances[0].download).toBe('plan.pdf');
  });

  test('a 401 on download signs out', async () => {
    const fetchMock = stubApi();
    const onSignOut = renderPage();
    await loaded();
    fetchMock.mockImplementation(() => json(401, {}));
    fireEvent.click(screen.getByRole('button', { name: 'plan.pdf (download)' }));
    await waitFor(() => expect(onSignOut).toHaveBeenCalled());
  });
});
