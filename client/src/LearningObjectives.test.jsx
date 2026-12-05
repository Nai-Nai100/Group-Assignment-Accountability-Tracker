import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import LearningObjectives from './LearningObjectives.jsx';

// Issue #19 (TMP-11), frame A7.
const json = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
const URL = '/api/projects/1/objectives';
const LEAD = { id: '1', name: 'Transit study', role: 'lead', lead: { name: 'Priya' } };
const MEMBER = { ...LEAD, role: 'member' };
const DRAFTS = [
  { id: 'o1', text: 'Design a relational schema.', status: 'draft' },
  { id: 'o2', text: 'Write unit tests.', status: 'draft' },
  { id: 'o3', text: 'Explain caching.', status: 'draft' },
];
const accepted = (list) => list.map((o) => ({ ...o, status: 'accepted' }));

// GET returns `objectives`; PUT echoes the body back as accepted objectives (new items get an id), or `putReply`.
function stubApi(objectives = DRAFTS, { putReply } = {}) {
  const fetchMock = vi.fn((url, opts = {}) => {
    if (opts.method === 'PUT') {
      if (putReply) return putReply();
      const sent = JSON.parse(opts.body).objectives;
      return json(200, { objectives: sent.map((o, i) => ({ id: o.id || `new${i}`, text: o.text, status: 'accepted' })) });
    }
    return json(200, { objectives });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const renderPage = (project = LEAD) => render(<LearningObjectives token="tok123" project={project} onSignOut={() => {}} />);
const loaded = () => screen.findByRole('heading', { level: 1, name: 'Review learning objectives' });
const puts = (fetchMock) => fetchMock.mock.calls.filter(([, o]) => o?.method === 'PUT');
const stateBox = () => document.getElementById('objectives-state');

function reset() {
  cleanup();
  vi.unstubAllGlobals();
}
beforeEach(reset);
afterEach(reset);

describe('Learning objective review (A7)', () => {
  test('drafts show the "Unreviewed draft · not accepted" state as text, with editable labelled rows', async () => {
    stubApi(DRAFTS);
    renderPage();
    await loaded();
    expect(stateBox()).toHaveTextContent('Unreviewed draft · not accepted');
    expect(stateBox()).toHaveTextContent(/Nothing in this draft is used to allocate tasks until you accept it/);
    expect(screen.getByLabelText('Objective 1')).toHaveValue('Design a relational schema.');
    expect(screen.getByLabelText('Objective 3')).toHaveValue('Explain caching.');
    expect(screen.getByRole('list')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Accept 3 learning objectives' })).toBeInTheDocument();
  });

  test('RC-09: the state is real text, not colour only; the symbol is hidden from screen readers', async () => {
    stubApi(DRAFTS);
    renderPage();
    const h1 = await loaded();
    expect(h1).toHaveAccessibleDescription(/Unreviewed draft · not accepted/);
    expect(within(stateBox()).getByText('◌', { exact: false })).toHaveAttribute('aria-hidden', 'true');
  });

  test('only accepted objectives show the "Accepted" state and no accept button', async () => {
    stubApi(accepted(DRAFTS));
    renderPage();
    const h1 = await loaded();
    expect(h1).toHaveAccessibleDescription(/^Accepted/);
    expect(stateBox()).not.toHaveTextContent(/draft/i);
    expect(screen.queryByRole('button', { name: /^Accept / })).toBeNull();
  });

  test('editing an accepted list turns it back into an unaccepted draft', async () => {
    stubApi(accepted(DRAFTS));
    renderPage();
    await loaded();
    fireEvent.change(screen.getByLabelText('Objective 1'), { target: { value: 'Changed.' } });
    expect(stateBox()).toHaveTextContent('Unreviewed draft · not accepted');
    expect(stateBox()).toHaveTextContent(/previously accepted list stays in use/);
  });

  test('DD-02: with no objectives, only the upload link shows (no add form, no accept button)', async () => {
    const fetchMock = stubApi([]);
    renderPage();
    await loaded();
    expect(screen.getByRole('link', { name: 'Upload the course documents' })).toHaveAttribute('href', '#/projects/1/documents');
    expect(screen.queryByLabelText('New learning objective')).toBeNull();
    expect(screen.queryByRole('button', { name: /Accept|Add objective/ })).toBeNull();
    expect(puts(fetchMock)).toHaveLength(0);
  });

  test('edit, add and delete, then accept: sends the whole list in order and shows Accepted; focus on the heading', async () => {
    const fetchMock = stubApi(DRAFTS);
    renderPage();
    const h1 = await loaded();
    fireEvent.change(screen.getByLabelText('Objective 1'), { target: { value: 'Design a schema for the app.' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete objective 2' }));
    fireEvent.change(screen.getByLabelText('New learning objective'), { target: { value: '  Present a live demo. ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add objective' }));
    fireEvent.click(screen.getByRole('button', { name: 'Accept 3 learning objectives' }));

    await waitFor(() => expect(stateBox()).toHaveTextContent('Accepted'));
    const [[url, opts]] = puts(fetchMock);
    expect(url).toBe(URL);
    expect(opts.headers.Authorization).toBe('Bearer tok123');
    expect(JSON.parse(opts.body)).toEqual({
      objectives: [
        { id: 'o1', text: 'Design a schema for the app.' },
        { id: 'o3', text: 'Explain caching.' },
        { text: 'Present a live demo.' },
      ],
    });
    expect(stateBox()).not.toHaveTextContent(/draft/i);
    expect(screen.getByRole('status')).toHaveTextContent('3 learning objectives accepted.');
    expect(screen.queryByRole('button', { name: /^Accept / })).toBeNull();
    expect(h1).toHaveFocus();
  });

  test('"Saving the learning objectives…" is announced before the PUT answers', async () => {
    stubApi(DRAFTS, { putReply: () => new Promise(() => {}) });
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Accept 3 learning objectives' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saving the learning objectives…'));
  });

  test('an empty row is not sent: it is marked invalid, described by the status message and focused', async () => {
    const fetchMock = stubApi(DRAFTS);
    renderPage();
    await loaded();
    const input = screen.getByLabelText('Objective 2');
    fireEvent.change(input, { target: { value: '   ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Accept 3 learning objectives' }));
    expect(puts(fetchMock)).toHaveLength(0);
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAttribute('aria-describedby', 'objectives-status');
    expect(input).toHaveFocus();
    expect(input).toHaveAccessibleDescription('Objective 2 is empty. Type it or delete it.');
  });

  test('a server error keeps the draft state and announces why', async () => {
    stubApi(DRAFTS, { putReply: () => json(400, { error: 'The list refers to an objective that is not in this project.' }) });
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Accept 3 learning objectives' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent(/Not accepted: The list refers to an objective/));
    expect(stateBox()).toHaveTextContent('Unreviewed draft · not accepted');
  });

  test('RC-02: a member sees the D6 refusal, no controls, and nothing is fetched', async () => {
    const fetchMock = stubApi();
    renderPage(MEMBER);
    await loaded();
    expect(screen.getByText(/Only the team lead can open this page\./)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
