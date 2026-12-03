import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import App from './App.jsx';
import CourseDocuments from './CourseDocuments.jsx';

const json = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
const URL = '/api/projects/1/documents';
const LEAD = { id: '1', name: 'Transit study', role: 'lead', lead: { name: 'Priya' } };
const MEMBER = { ...LEAD, role: 'member' };
const PROMPT = { kind: 'assignment', name: 'prompt.pdf', contentType: 'application/pdf', size: 2048, uploadedAt: '2026-12-01T10:00:00Z' };
const SYLLABUS = { kind: 'syllabus', name: 'syllabus.txt', contentType: 'text/plain', size: 3 * 1048576, uploadedAt: '2026-12-01T10:00:00Z' };

// GET returns `documents`; PUT /:kind echoes the file back as a document; PUT /notes echoes the text.
function stubApi(documents = [], { profNote = '', putError, pendingPut } = {}) {
  const fetchMock = vi.fn((url, opts = {}) => {
    if (opts.method === 'PUT') {
      if (pendingPut) return new Promise(() => {});
      if (putError) return json(400, { error: putError });
      if (url.endsWith('/notes')) return json(200, { profNote: JSON.parse(opts.body).text.trim() });
      const kind = url.split('/').pop();
      const file = opts.body;
      return json(201, { document: { kind, name: file.name, contentType: file.type, size: file.size, uploadedAt: 'now' } });
    }
    return json(200, { documents, profNote });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const renderDocs = (project) => render(<CourseDocuments token="tok123" project={project} onSignOut={() => {}} />);
const loaded = () => screen.findByRole('heading', { level: 1, name: 'Upload course documents' });
const puts = (fetchMock) => fetchMock.mock.calls.filter(([, o]) => o?.method === 'PUT');
const fileOf = (name, type, size) => {
  const file = new File(['x'], name, { type });
  if (size !== undefined) Object.defineProperty(file, 'size', { value: size });
  return file;
};
const choose = (label, file) => fireEvent.change(screen.getByLabelText(label), { target: { files: [file] } });
const extractButton = () => screen.getByRole('button', { name: 'Extract learning objectives' });

function reset() {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = '';
  sessionStorage.clear();
}
beforeEach(reset);
afterEach(reset);

describe('Course documents (A6b)', () => {
  test('a member sees the D6 refusal and no upload controls, and nothing is fetched', async () => {
    const fetchMock = stubApi();
    renderDocs(MEMBER);
    await loaded();
    expect(screen.getByText(/Only the team lead can open this page\./)).toBeInTheDocument();
    expect(screen.queryByLabelText(/Choose the/)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('the lead sees two empty slots with labelled file inputs', async () => {
    stubApi();
    renderDocs(LEAD);
    await loaded();
    expect(screen.getByRole('region', { name: 'Assignment prompt' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Course syllabus' })).toBeInTheDocument();
    expect(screen.getByLabelText('Choose the assignment prompt file')).toHaveAttribute('type', 'file');
    expect(screen.getByLabelText('Choose the course syllabus file')).toHaveAttribute('type', 'file');
    expect(screen.getAllByText('No file uploaded · PDF or plain text, up to 20 MB')).toHaveLength(2);
  });

  test('RC-08: with no documents, the disclosure is directly above the extract button and names documents and notes', async () => {
    stubApi([]);
    renderDocs(LEAD);
    await loaded();
    const disclosure = document.getElementById('ai-disclosure');
    expect(extractButton().parentElement.previousElementSibling).toBe(disclosure);
    expect(disclosure).toBeVisible();
    expect(disclosure).toHaveTextContent(/Uploaded documents and your professor's notes are sent to a third-party AI service/);
    expect(disclosure).toHaveTextContent(/visible only to your team/);
    expect(disclosure).toHaveTextContent(/not used for anything else/);
  });

  test('the extract button is aria-disabled (still focusable) and described by the disclosure and hint', async () => {
    stubApi([PROMPT]);
    renderDocs(LEAD);
    await loaded();
    const button = extractButton();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveAccessibleDescription(/third-party AI service.*Upload both documents to continue \(1 of 2\)\./);
  });

  test('each file input is described by its state and the disclosure', async () => {
    stubApi([PROMPT]);
    renderDocs(LEAD);
    await loaded();
    expect(screen.getByLabelText('Replace the assignment prompt')).toHaveAccessibleDescription(
      /Uploaded: prompt\.pdf \(2 KB\).*third-party AI service/,
    );
    expect(screen.getByLabelText('Choose the course syllabus file')).toHaveAccessibleDescription(
      /No file uploaded.*third-party AI service/,
    );
  });

  test('uploaded documents show their name and size, and the hint says both are uploaded', async () => {
    stubApi([PROMPT, SYLLABUS], { profNote: 'Present the demo.' });
    renderDocs(LEAD);
    await loaded();
    expect(screen.getByText('prompt.pdf').parentElement).toHaveTextContent('Uploaded: prompt.pdf (2 KB)');
    expect(screen.getByText('syllabus.txt').parentElement).toHaveTextContent('Uploaded: syllabus.txt (3.0 MB)');
    expect(screen.getByLabelText('Replace the course syllabus')).toBeInTheDocument();
    expect(screen.getByText(/Both documents are uploaded\./)).toBeInTheDocument();
    expect(screen.getByLabelText(/Notes from your professor/)).toHaveValue('Present the demo.');
  });

  test('uploading PUTs the file as the body with Content-Type and X-File-Name, then shows it', async () => {
    const fetchMock = stubApi([]);
    renderDocs(LEAD);
    await loaded();
    const file = fileOf('Brief – v2.pdf', 'application/pdf');
    choose('Choose the assignment prompt file', file);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Assignment prompt uploaded: Brief – v2.pdf.'));
    const [url, opts] = puts(fetchMock)[0];
    expect(url).toBe(`${URL}/assignment`);
    expect(opts.body).toBe(file);
    expect(opts.headers).toEqual({
      Authorization: 'Bearer tok123',
      'Content-Type': 'application/pdf',
      'X-File-Name': encodeURIComponent('Brief – v2.pdf'),
    });
    expect(screen.getByText(/Upload both documents to continue \(1 of 2\)\./)).toBeInTheDocument();
  });

  test('a .txt file with an empty browser type is sent as text/plain', async () => {
    const fetchMock = stubApi([]);
    renderDocs(LEAD);
    await loaded();
    choose('Choose the course syllabus file', fileOf('syllabus.TXT', ''));
    await waitFor(() => expect(puts(fetchMock)).toHaveLength(1));
    expect(puts(fetchMock)[0][1].headers['Content-Type']).toBe('text/plain');
  });

  test.each([
    ['a Word file', fileOf('brief.docx', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'), 'choose a PDF or plain text (.txt) file.'],
    ['a file over 20 MB', fileOf('big.pdf', 'application/pdf', 20 * 1024 * 1024 + 1), 'the file is larger than 20 MB.'],
    ['an empty file', fileOf('empty.pdf', 'application/pdf', 0), 'the file is empty.'],
  ])('%s is rejected with a message and no request', async (_, file, msg) => {
    const fetchMock = stubApi([]);
    renderDocs(LEAD);
    await loaded();
    choose('Choose the assignment prompt file', file);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(`Assignment prompt not uploaded: ${msg}`));
    expect(puts(fetchMock)).toHaveLength(0);
  });

  test('a server error is announced', async () => {
    stubApi([], { putError: 'The file is larger than 20 MB.' });
    renderDocs(LEAD);
    await loaded();
    choose('Choose the course syllabus file', fileOf('s.pdf', 'application/pdf'));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Course syllabus not uploaded: The file is larger than 20 MB.'),
    );
  });

  test('while an upload is in progress, another upload or Save notes asks the user to wait', async () => {
    const fetchMock = stubApi([], { pendingPut: true });
    renderDocs(LEAD);
    await loaded();
    choose('Choose the assignment prompt file', fileOf('a.pdf', 'application/pdf'));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Uploading a.pdf…'));
    choose('Choose the course syllabus file', fileOf('s.pdf', 'application/pdf'));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Wait for the current upload to finish, then try again.'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save notes' }));
    expect(puts(fetchMock)).toHaveLength(1);
  });

  test('the notes textarea is named and described, limited to 2000, and Save notes PUTs JSON', async () => {
    const fetchMock = stubApi([]);
    renderDocs(LEAD);
    await loaded();
    const notes = screen.getByRole('textbox', { name: 'Optional Notes from your professor' });
    expect(notes).toHaveAccessibleDescription(/Anything special your instructor said/);
    expect(notes).toHaveAttribute('maxLength', '2000');
    fireEvent.change(notes, { target: { value: 'Everyone writes one route.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save notes' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Notes saved.'));
    const [url, opts] = puts(fetchMock)[0];
    expect(url).toBe(`${URL}/notes`);
    expect(opts.headers['Content-Type']).toBe('application/json');
    expect(JSON.parse(opts.body)).toEqual({ text: 'Everyone writes one route.' });
  });

  test('there is exactly one status region, placed after the document sections and before the notes form', async () => {
    stubApi([]);
    renderDocs(LEAD);
    await loaded();
    const status = screen.getByRole('status');
    expect(screen.getAllByRole('status')).toHaveLength(1);
    const pos = (a, b) => a.compareDocumentPosition(b);
    expect(pos(screen.getByRole('region', { name: 'Course syllabus' }), status) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(pos(status, screen.getByLabelText(/Notes from your professor/)) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });

  test('SDD Figure 1: every request goes to the API, never to storage', async () => {
    const fetchMock = stubApi([]);
    renderDocs(LEAD);
    await loaded();
    choose('Choose the assignment prompt file', fileOf('a.pdf', 'application/pdf'));
    await waitFor(() => expect(puts(fetchMock)).toHaveLength(1));
    fireEvent.click(screen.getByRole('button', { name: 'Save notes' }));
    await waitFor(() => expect(puts(fetchMock)).toHaveLength(2));
    for (const [url] of fetchMock.mock.calls) expect(url.startsWith('/api/projects/')).toBe(true);
  });

  test('RC-12: no client source mentions MongoDB, GridFS or storage credentials', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const sources = readdirSync(dir).filter((f) => /\.jsx?$/.test(f) && !f.includes('.test.'));
    for (const f of sources) {
      expect(readFileSync(join(dir, f), 'utf8')).not.toMatch(/mongodb|gridfs|MONGODB_URI|accessKey|secretKey/i);
    }
  });
});

describe('navigation', () => {
  function openApp(role, hash) {
    sessionStorage.setItem('token', 'tok123');
    sessionStorage.setItem('userName', 'Priya');
    window.location.hash = hash;
    const project = { id: '1', name: 'Transit study', role };
    const routes = {
      '/api/projects': () => json(200, { projects: [project] }),
      '/api/projects/1': () =>
        json(200, { project: { ...project, lead: { name: 'Priya' }, members: [{ id: 'u1', name: 'Priya', role: 'lead' }] } }),
      [URL]: () => json(200, { documents: [], profNote: '' }),
    };
    vi.stubGlobal('fetch', vi.fn((url) => (routes[url] || (() => json(200, {})))()));
    render(<App />);
  }

  test('the lead sidebar links to Upload Course Documents, current when open', async () => {
    openApp('lead', '#/projects/1/documents');
    await loaded();
    const nav = screen.getByRole('navigation', { name: 'Project' });
    const link = within(nav).getByRole('link', { name: 'Upload Course Documents' });
    expect(link).toHaveAttribute('href', '#/projects/1/documents');
    expect(link).toHaveAttribute('aria-current', 'page');
    expect(screen.getByLabelText('Choose the assignment prompt file')).toBeInTheDocument();
  });

  test('a member opening the URL sees the refusal', async () => {
    openApp('member', '#/projects/1/documents');
    await loaded();
    expect(screen.getByText(/Only the team lead can open this page\./)).toBeInTheDocument();
    expect(screen.queryByLabelText('Choose the assignment prompt file')).toBeNull();
  });

  test('the lead dashboard links to Upload course documents', async () => {
    openApp('lead', '#/projects/1');
    const setup = await screen.findByRole('region', { name: 'Project setup' });
    expect(within(setup).getByRole('link', { name: 'Upload course documents' })).toHaveAttribute('href', '#/projects/1/documents');
  });
});
