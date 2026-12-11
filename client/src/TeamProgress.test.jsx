import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import TeamProgress from './TeamProgress.jsx';

// Issue #25 (TMP-17), frame B9 Team progress (US-13, RC-03, RC-09).
const json = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
const LEAD = { id: '1', name: 'Transit study', role: 'lead' };
const MEMBER = { ...LEAD, role: 'member' };
const API = '/api/projects/1/tasks';
const LINK = 'https://docs.example.com/schema';

const DATA = {
  accepted: true,
  milestones: [
    {
      id: 'm1',
      title: 'Draft',
      dueDate: '2027-01-05T00:00:00.000Z',
      tasks: [
        {
          id: 't1', objective: 'Design a relational schema', reason: 'Lena listed SQL.', progress: 'complete',
          assignee: { id: 'u1', name: 'Lena' },
          evidence: [
            { id: 'e1', kind: 'link', url: LINK, createdAt: '2026-12-10T10:00:00.000Z' },
            { id: 'e2', kind: 'file', name: 'schema.txt', createdAt: '2026-12-10T11:00:00.000Z' },
          ],
        },
        { id: 't2', objective: 'Write the survey', reason: 'Omar asked for it.', progress: 'in_progress', assignee: { id: 'u2', name: 'Omar' }, evidence: [] },
      ],
    },
    { id: 'm2', title: 'Final', dueDate: '2027-02-01T00:00:00.000Z', tasks: [{ id: 't3', objective: '', reason: 'r', progress: 'not_started', assignee: { id: 'u2', name: 'Omar' }, evidence: [] }] },
  ],
};

function stubApi(body = DATA, { status = 200, fileStatus = 200 } = {}) {
  const fetchMock = vi.fn((url) => {
    if (url === API) return json(status, body);
    if (url.endsWith('/file')) return Promise.resolve({ ok: fileStatus === 200, status: fileStatus, blob: async () => new Blob(['x']) });
    return json(404, {});
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const renderPage = (project = LEAD, onSignOut = () => {}) => render(<TeamProgress token="tok123" project={project} onSignOut={onSignOut} />);
const loaded = () => screen.findByRole('heading', { level: 1, name: 'Team progress' });
const section = (name) => within(screen.getByRole('group', { name }));

function reset() {
  cleanup();
  vi.unstubAllGlobals();
}
beforeEach(reset);
afterEach(reset);

describe('Team progress (B9)', () => {
  test('loads with the token, focuses the heading and shows the lead eyebrow', async () => {
    const fetchMock = stubApi();
    renderPage();
    const h1 = await loaded();
    await waitFor(() => expect(h1).toHaveFocus());
    expect(fetchMock.mock.calls[0][0]).toBe(API);
    expect(fetchMock.mock.calls[0][1].headers.Authorization).toBe('Bearer tok123');
    expect(screen.getByText('Team lead view')).toBeInTheDocument();
  });

  test('a member sees the same data with a read-only eyebrow', async () => {
    stubApi();
    renderPage(MEMBER);
    await loaded();
    expect(screen.getByText('Read-only view')).toBeInTheDocument();
    expect(screen.getAllByRole('table')).toHaveLength(2);
  });

  // AC 1, AC 2, AC 4 (US-13, SDD 6.3, RC-09)
  test('one table per milestone with caption, column headers, row headers linking to the task, member, status and reason', async () => {
    stubApi();
    renderPage();
    await loaded();
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual(['Draft', 'Final']);
    const draft = section('Draft');
    expect(screen.getByText('Due 5 Jan 2027 · 1 of 2 complete')).toHaveClass('hint');
    expect(screen.getByText('Due 1 Feb 2027 · 0 of 1 complete')).toBeInTheDocument();
    const table = draft.getByRole('table', { name: 'Tasks for Draft, due 5 Jan 2027: 1 of 2 complete' });
    expect(table.querySelector('caption')).toHaveClass('sr-only');
    expect(within(table).getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Task', 'Member', 'Status', 'Evidence', 'Allocation reason']);
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    const rowHeader = within(rows[0]).getByRole('rowheader');
    expect(rowHeader).toHaveAttribute('scope', 'row');
    expect(within(rowHeader).getByRole('link', { name: 'Design a relational schema' })).toHaveAttribute('href', '#/projects/1/tasks/t1');
    const cells = within(rows[0]).getAllByRole('cell');
    expect(cells[0]).toHaveTextContent('Lena');
    expect(cells[1]).toHaveTextContent('● Complete');
    expect(cells[3]).toHaveTextContent('Lena listed SQL.');
    expect(within(rows[1]).getAllByRole('cell')[1]).toHaveTextContent('◐ In progress');
    expect(within(rows[1]).getAllByRole('cell')[2]).toHaveTextContent('No evidence yet');
    expect(section('Final').getByRole('link', { name: 'Task' })).toHaveAttribute('href', '#/projects/1/tasks/t3');
  });

  test('each table wrapper is a keyboard-focusable group named by its milestone title (WCAG 2.1.1)', async () => {
    stubApi();
    renderPage();
    await loaded();
    const groups = screen.getAllByRole('group');
    expect(groups).toHaveLength(2);
    for (const [g, name] of [[groups[0], 'Draft'], [groups[1], 'Final']]) {
      expect(g).toHaveAttribute('tabindex', '0');
      expect(g).toHaveAccessibleName(name);
      expect(within(g).getByRole('table')).toBeInTheDocument();
    }
  });

  test('the status symbol is hidden from assistive technology; the text is not', async () => {
    stubApi();
    renderPage();
    await loaded();
    for (const sym of ['●', '◐', '○']) {
      expect(screen.getByText(sym, { exact: false })).toHaveAttribute('aria-hidden', 'true');
    }
    expect(screen.getByText('Complete')).not.toHaveAttribute('aria-hidden');
  });

  test('link evidence opens in a new tab safely, with hidden context text', async () => {
    stubApi();
    renderPage();
    await loaded();
    const link = screen.getByRole('link', { name: `${LINK} (opens in a new tab)` });
    expect(link).toHaveAttribute('href', LINK);
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(within(link).getByText('(opens in a new tab)', { exact: false })).toHaveClass('sr-only');
  });

  test('file evidence is a button that downloads through the API with the token', async () => {
    const fetchMock = stubApi();
    URL.createObjectURL = vi.fn(() => 'blob:x'); // not provided by jsdom
    URL.revokeObjectURL = vi.fn();
    const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    renderPage();
    await loaded();
    const btn = screen.getByRole('button', { name: 'schema.txt (download)' });
    expect(within(btn).getByText('(download)', { exact: false })).toHaveClass('sr-only');
    fireEvent.click(btn);
    await waitFor(() => expect(click).toHaveBeenCalled());
    const dl = fetchMock.mock.calls.find(([u]) => u.endsWith('/file'));
    expect(dl[0]).toBe(`${API}/t1/evidence/e2/file`);
    expect(dl[1].headers.Authorization).toBe('Bearer tok123');
    expect(click.mock.contexts[0].download).toBe('schema.txt');
    click.mockRestore();
  });

  test('a failed download is announced in the status region; a 401 download signs out', async () => {
    stubApi(DATA, { fileStatus: 500 });
    renderPage();
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'schema.txt (download)' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Could not download the file.'));
    cleanup();

    stubApi(DATA, { fileStatus: 401 });
    const onSignOut = vi.fn();
    renderPage(LEAD, onSignOut);
    await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'schema.txt (download)' }));
    await waitFor(() => expect(onSignOut).toHaveBeenCalled());
  });

  test('no accepted tasks shows the empty state and no tables', async () => {
    stubApi({ accepted: false, milestones: [] });
    renderPage();
    const h1 = await loaded();
    await waitFor(() => expect(h1).toHaveFocus());
    expect(screen.getByText('No tasks yet. Tasks appear here once the team lead accepts the allocation.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  test('a load error shows an alert and still focuses the heading; a 401 signs out', async () => {
    stubApi({}, { status: 500 });
    renderPage();
    const h1 = await loaded();
    expect(screen.getByRole('alert')).toHaveTextContent('Error: Could not load team progress.');
    await waitFor(() => expect(h1).toHaveFocus());
    cleanup();

    stubApi({}, { status: 401 });
    const onSignOut = vi.fn();
    renderPage(LEAD, onSignOut);
    await waitFor(() => expect(onSignOut).toHaveBeenCalled());
  });
});
