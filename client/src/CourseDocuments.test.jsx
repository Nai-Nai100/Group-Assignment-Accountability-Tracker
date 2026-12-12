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
const DRAFTS = [
  { id: 'o1', text: 'Design a relational schema.', status: 'draft' },
  { id: 'o2', text: 'Write unit tests for a REST API.', status: 'draft' },
];

// GET returns `documents` (and `objectives` for /objectives); PUT /:kind echoes the file back as a document;
// PUT /notes echoes the text; POST /objectives/extract answers with `extract()` (default: the two DRAFTS).
function stubApi(documents = [], { profNote = '', putError, pendingPut, objectives = [], extract } = {}) {
  const fetchMock = vi.fn((url, opts = {}) => {
    if (url.endsWith('/objectives/extract')) return extract ? extract() : json(201, { objectives: DRAFTS });
    if (url.endsWith('/objectives')) return json(200, { objectives });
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
    expect(disclosure).toHaveTextContent(/The text of uploaded documents and your professor's notes is sent to Google's Gemini API/);
    expect(disclosure).toHaveTextContent(/On the free tier, Google may use it to improve its services\./);
    expect(disclosure).toHaveTextContent(/shows it only to your team and uses it for nothing else/);
  });

  test('the extract button is aria-disabled (still focusable) and described by the disclosure and hint', async () => {
    stubApi([PROMPT]);
    renderDocs(LEAD);
    await loaded();
    const button = extractButton();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    expect(button).toHaveAccessibleDescription(/Google's Gemini API.*Upload both documents to continue \(1 of 2\)\./);
  });

  test('each file input is described by its state and the disclosure', async () => {
    stubApi([PROMPT]);
    renderDocs(LEAD);
    await loaded();
    expect(screen.getByLabelText('Replace the assignment prompt')).toHaveAccessibleDescription(
      /Uploaded: prompt\.pdf \(2 KB\).*Google's Gemini API/,
    );
    expect(screen.getByLabelText('Choose the course syllabus file')).toHaveAccessibleDescription(
      /No file uploaded.*Google's Gemini API/,
    );
  });

  test('uploaded documents show their name and size, and the hint says both are uploaded', async () => {
    stubApi([PROMPT, SYLLABUS], { profNote: 'Present the demo.' });
    renderDocs(LEAD);
    await loaded();
    expect(screen.getByText('prompt.pdf').parentElement).toHaveTextContent('Uploaded: prompt.pdf (2 KB)');
    expect(screen.getByText('syllabus.txt').parentElement).toHaveTextContent('Uploaded: syllabus.txt (3.0 MB)');
    expect(screen.getByLabelText('Replace the course syllabus')).toBeInTheDocument();
    expect(screen.getByText("You'll review the extracted list before anything is used.")).toBeInTheDocument();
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
      expect(screen.getByRole('status')).toHaveTextContent('Wait for the current upload or extraction to finish, then try again.'),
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

describe('Extract learning objectives (#18, US-09, RC-04, RC-12)', () => {
  const posts = (fetchMock) => fetchMock.mock.calls.filter(([, o]) => o?.method === 'POST');
  const status = () => screen.getByRole('status');
  const deferred = () => {
    let resolve;
    const promise = new Promise((r) => {
      resolve = r;
    });
    return { promise, resolve };
  };
  const tick = () => new Promise((r) => setTimeout(r, 0));

  test('extract POSTs to the API, announces the count, and shows the drafts section with focus on its heading', async () => {
    const fetchMock = stubApi([PROMPT, SYLLABUS]);
    renderDocs(LEAD);
    await loaded();
    expect(screen.queryByRole('region', { name: /Draft learning objectives/ })).toBeNull();
    const button = extractButton();
    expect(button).not.toHaveAttribute('aria-disabled');
    button.focus();
    fireEvent.click(button);
    await waitFor(() =>
      expect(status()).toHaveTextContent('2 draft learning objectives extracted. Review them before they are used.'),
    );
    const [url, opts] = posts(fetchMock)[0];
    expect(url).toBe('/api/projects/1/objectives/extract');
    expect(opts.headers).toEqual({ Authorization: 'Bearer tok123' });
    expect(puts(fetchMock)).toHaveLength(0); // notes unchanged, so not re-saved

    const heading = screen.getByRole('heading', { level: 2, name: 'Draft learning objectives (2)' });
    await waitFor(() => expect(heading).toHaveFocus());
    expect(heading).toHaveAccessibleDescription(/Draft · not reviewed\. Nothing here is used to allocate tasks/);
    const region = screen.getByRole('region', { name: 'Draft learning objectives (2)' });
    expect(within(region).getAllByRole('listitem').map((li) => li.textContent)).toEqual(DRAFTS.map((d) => d.text));
    expect(screen.getByRole('button', { name: 'Re-extract learning objectives' })).toBeInTheDocument();
    expect(screen.getByText('Re-extracting replaces the current draft.')).toBeInTheDocument();
  });

  test('one objective uses the singular message', async () => {
    stubApi([PROMPT, SYLLABUS], { extract: () => json(201, { objectives: [DRAFTS[0]] }) });
    renderDocs(LEAD);
    await loaded();
    fireEvent.click(extractButton());
    await waitFor(() =>
      expect(status()).toHaveTextContent(/^1 draft learning objective extracted\. Review them before they are used\.$/),
    );
    expect(screen.getByRole('heading', { level: 2, name: 'Draft learning objectives (1)' })).toBeInTheDocument();
  });

  test('while extracting, the button says so and other actions ask the user to wait', async () => {
    const pending = deferred();
    const fetchMock = stubApi([PROMPT, SYLLABUS], { extract: () => pending.promise });
    renderDocs(LEAD);
    await loaded();
    fireEvent.click(extractButton());
    await waitFor(() => expect(status()).toHaveTextContent('Extracting learning objectives. This can take up to a minute…'));
    const busyButton = screen.getByRole('button', { name: 'Extracting learning objectives…' });
    expect(busyButton).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(busyButton);
    await waitFor(() =>
      expect(status()).toHaveTextContent('Wait for the current upload or extraction to finish, then try again.'),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save notes' }));
    expect(posts(fetchMock)).toHaveLength(1);
    expect(puts(fetchMock)).toHaveLength(0);
    pending.resolve(await json(201, { objectives: DRAFTS }));
    await screen.findByRole('button', { name: 'Re-extract learning objectives' });
  });

  test('unsaved notes are saved first ("Saving your notes first…"), then extraction runs', async () => {
    const notesPut = deferred();
    const fetchMock = stubApi([PROMPT, SYLLABUS], { profNote: 'Old note.' });
    const base = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((url, opts = {}) => (url.endsWith('/notes') ? notesPut.promise : base(url, opts)));
    renderDocs(LEAD);
    await loaded();
    fireEvent.change(screen.getByLabelText(/Notes from your professor/), { target: { value: '  New note.  ' } });
    fireEvent.click(extractButton());
    await waitFor(() => expect(status()).toHaveTextContent('Saving your notes first…'));
    expect(puts(fetchMock)).toHaveLength(1);
    expect(JSON.parse(puts(fetchMock)[0][1].body)).toEqual({ text: '  New note.  ' });
    expect(posts(fetchMock)).toHaveLength(0); // not before the notes are saved
    notesPut.resolve(await json(200, { profNote: 'New note.' }));
    await waitFor(() => expect(status()).toHaveTextContent('2 draft learning objectives extracted.'));
    const order = fetchMock.mock.calls.map(([u, o]) => `${o?.method || 'GET'} ${u}`);
    expect(order.indexOf('PUT /api/projects/1/documents/notes')).toBeLessThan(order.indexOf('POST /api/projects/1/objectives/extract'));
  });

  test('a failed notes save stops extraction and is announced', async () => {
    const fetchMock = stubApi([PROMPT, SYLLABUS], { putError: 'Notes are too long.' });
    renderDocs(LEAD);
    await loaded();
    fireEvent.change(screen.getByLabelText(/Notes from your professor/), { target: { value: 'x' } });
    fireEvent.click(extractButton());
    await waitFor(() => expect(status()).toHaveTextContent('Not extracted: Notes are too long.'));
    expect(posts(fetchMock)).toHaveLength(0);
  });

  test('with fewer than two documents, pressing the aria-disabled button announces why and sends nothing', async () => {
    const fetchMock = stubApi([PROMPT]);
    renderDocs(LEAD);
    await loaded();
    fireEvent.click(extractButton());
    await waitFor(() => expect(status()).toHaveTextContent('Upload both documents to continue (1 of 2).'));
    expect(posts(fetchMock)).toHaveLength(0);
  });

  test('a server error is announced and no drafts appear', async () => {
    stubApi([PROMPT, SYLLABUS], {
      extract: () => json(502, { error: 'The AI service could not be reached. Try again in a moment.' }),
    });
    renderDocs(LEAD);
    await loaded();
    fireEvent.click(extractButton());
    await waitFor(() =>
      expect(status()).toHaveTextContent('Not extracted: The AI service could not be reached. Try again in a moment.'),
    );
    expect(screen.queryByRole('heading', { name: /Draft learning objectives/ })).toBeNull();
    expect(extractButton()).not.toHaveAttribute('aria-disabled');
  });

  test('a failed re-extract keeps the earlier drafts on screen', async () => {
    stubApi([PROMPT, SYLLABUS], { objectives: DRAFTS, extract: () => json(422, { error: 'No learning objectives were found.' }) });
    renderDocs(LEAD);
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Re-extract learning objectives' }));
    await waitFor(() => expect(status()).toHaveTextContent('Not extracted: No learning objectives were found.'));
    expect(screen.getByRole('heading', { level: 2, name: 'Draft learning objectives (2)' })).toBeInTheDocument();
  });

  test('if the user moved focus while waiting, focus stays where they put it', async () => {
    const pending = deferred();
    stubApi([PROMPT, SYLLABUS], { extract: () => pending.promise });
    renderDocs(LEAD);
    await loaded();
    const button = extractButton();
    button.focus();
    fireEvent.click(button);
    await waitFor(() => expect(status()).toHaveTextContent('Extracting learning objectives.'));
    const notes = screen.getByLabelText(/Notes from your professor/);
    notes.focus();
    pending.resolve(await json(201, { objectives: DRAFTS }));
    await screen.findByRole('heading', { level: 2, name: 'Draft learning objectives (2)' });
    await tick();
    await tick();
    expect(notes).toHaveFocus();
  });

  test('on load, existing drafts are shown (accepted ones are not drafts) and the button says Re-extract', async () => {
    stubApi([PROMPT, SYLLABUS], { objectives: [...DRAFTS, { id: 'o3', text: 'Accepted one.', status: 'accepted' }] });
    renderDocs(LEAD);
    await loaded();
    const region = screen.getByRole('region', { name: 'Draft learning objectives (2)' });
    expect(within(region).queryByText('Accepted one.')).toBeNull();
    expect(screen.getByRole('button', { name: 'Re-extract learning objectives' })).toBeInTheDocument();
  });

  test('if GET objectives fails on load, the page still loads with no drafts and no error', async () => {
    const fetchMock = stubApi([PROMPT, SYLLABUS]);
    const base = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((url, opts) => (url.endsWith('/objectives') ? json(500, { error: 'x' }) : base(url, opts)));
    renderDocs(LEAD);
    await loaded();
    await screen.findByText('prompt.pdf');
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.queryByRole('heading', { name: /Draft learning objectives/ })).toBeNull();
    expect(extractButton()).not.toHaveAttribute('aria-disabled');
  });

  test('a 401 on GET objectives or on extract signs out', async () => {
    const onSignOut = vi.fn();
    const fetchMock = stubApi([PROMPT, SYLLABUS]);
    const base = fetchMock.getMockImplementation();
    fetchMock.mockImplementation((url, opts) => (url.endsWith('/objectives') ? json(401, {}) : base(url, opts)));
    render(<CourseDocuments token="tok123" project={LEAD} onSignOut={onSignOut} />);
    await waitFor(() => expect(onSignOut).toHaveBeenCalledTimes(1));
    cleanup();

    const onSignOut2 = vi.fn();
    stubApi([PROMPT, SYLLABUS], { extract: () => json(401, {}) });
    render(<CourseDocuments token="tok123" project={LEAD} onSignOut={onSignOut2} />);
    await loaded();
    fireEvent.click(extractButton());
    await waitFor(() => expect(onSignOut2).toHaveBeenCalledTimes(1));
  });

  test('a member never loads objectives or sees the extract button', async () => {
    const fetchMock = stubApi([PROMPT, SYLLABUS]);
    renderDocs(MEMBER);
    await loaded();
    expect(screen.queryByRole('button', { name: /extract learning objectives/i })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  test('SDD Figure 1: load, notes save and extract all go to /api/projects/', async () => {
    const fetchMock = stubApi([PROMPT, SYLLABUS]);
    renderDocs(LEAD);
    await loaded();
    fireEvent.change(screen.getByLabelText(/Notes from your professor/), { target: { value: 'n' } });
    fireEvent.click(extractButton());
    await waitFor(() => expect(posts(fetchMock)).toHaveLength(1));
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(4);
    for (const [url] of fetchMock.mock.calls) expect(url.startsWith('/api/projects/')).toBe(true);
  });

  test('RC-12: no client source contains an AI key, the Gemini endpoint or its key header', () => {
    const dir = dirname(fileURLToPath(import.meta.url));
    const root = join(dir, '..');
    const files = [];
    const walk = (d) => {
      for (const e of readdirSync(d, { withFileTypes: true })) {
        if (['node_modules', 'dist', '.git'].includes(e.name)) continue;
        const p = join(d, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(jsx?|html|json|css)$/.test(e.name) && !e.name.includes('.test.') && e.name !== 'package-lock.json') files.push(p);
      }
    };
    walk(root);
    expect(files.some((f) => f.endsWith('CourseDocuments.jsx'))).toBe(true);
    for (const f of files) {
      // The disclosure names "Google's Gemini API" for users (owner decision, #33); the endpoint, key, key header,
      // env variable and model ids stay server-side.
      expect(readFileSync(f, 'utf8'), f).not.toMatch(/generativelanguage|gemini-\d|GEMINI_API_KEY|x-goog-api-key|AIza/i);
    }
  });
});

describe('Remove an uploaded document (#69)', () => {
  // stubApi for everything else; DELETE answers with `del()`.
  function stubDelete(documents, del) {
    const api = stubApi(documents);
    const fetchMock = vi.fn((url, opts = {}) => (opts.method === 'DELETE' ? del() : api(url, opts)));
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }
  const deletes = (fetchMock) => fetchMock.mock.calls.filter(([, o]) => o?.method === 'DELETE');
  const removeButton = (name) => screen.getByRole('button', { name });

  test('the remove button appears only for uploaded documents, with an accessible name', async () => {
    stubApi([PROMPT]);
    renderDocs(LEAD);
    await loaded();
    expect(removeButton('Remove the assignment prompt')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove the course syllabus' })).toBeNull();
    expect(document.getElementById('assignment-state')).not.toContainElement(removeButton('Remove the assignment prompt'));
  });

  test('a click DELETEs the right URL, resets the slot, moves focus to the file input and announces it', async () => {
    const fetchMock = stubDelete([PROMPT, SYLLABUS], () => json(200, { deleted: 'syllabus' }));
    renderDocs(LEAD);
    await loaded();
    fireEvent.click(removeButton('Remove the course syllabus'));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Course syllabus removed: syllabus.txt.'));
    expect(deletes(fetchMock)).toEqual([[`${URL}/syllabus`, { method: 'DELETE', headers: { Authorization: 'Bearer tok123' } }]]);
    expect(document.getElementById('syllabus-state')).toHaveTextContent('No file uploaded');
    expect(screen.queryByText('syllabus.txt')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Remove the course syllabus' })).toBeNull();
    const input = screen.getByLabelText('Choose the course syllabus file');
    await waitFor(() => expect(document.activeElement).toBe(input));
    expect(input).toHaveAccessibleDescription(/No file uploaded/);
    expect(screen.getByText('prompt.pdf')).toBeInTheDocument(); // the other slot is untouched
  });

  test('an error is announced and the file stays', async () => {
    stubDelete([PROMPT], () => json(500, { error: 'Something went wrong.' }));
    renderDocs(LEAD);
    await loaded();
    fireEvent.click(removeButton('Remove the assignment prompt'));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Assignment prompt not removed: Something went wrong.'),
    );
    expect(document.getElementById('assignment-state')).toHaveTextContent('Uploaded: prompt.pdf (2 KB)');
    expect(removeButton('Remove the assignment prompt')).toBeInTheDocument();
  });

  test('a 401 signs out', async () => {
    const api = stubApi([PROMPT]);
    vi.stubGlobal('fetch', vi.fn((url, opts = {}) => (opts.method === 'DELETE' ? json(401, {}) : api(url, opts))));
    const onSignOut = vi.fn();
    render(<CourseDocuments token="tok123" project={LEAD} onSignOut={onSignOut} />);
    await loaded();
    fireEvent.click(removeButton('Remove the assignment prompt'));
    await waitFor(() => expect(onSignOut).toHaveBeenCalledTimes(1));
  });

  test('while a remove is in progress, another remove asks the user to wait', async () => {
    const fetchMock = stubDelete([PROMPT, SYLLABUS], () => new Promise(() => {}));
    renderDocs(LEAD);
    await loaded();
    fireEvent.click(removeButton('Remove the assignment prompt'));
    await waitFor(() => expect(removeButton('Remove the course syllabus')).toHaveAttribute('aria-disabled', 'true'));
    fireEvent.click(removeButton('Remove the course syllabus'));
    expect(screen.getByRole('status')).toHaveTextContent('Wait for the current upload or extraction to finish, then try again.');
    expect(deletes(fetchMock)).toHaveLength(1);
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
      '/api/projects/1/objectives': () => json(200, { objectives: [] }),
      '/api/notifications': () => json(200, { notifications: [] }),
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
