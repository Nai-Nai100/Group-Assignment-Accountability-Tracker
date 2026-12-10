import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import MyTasks from './MyTasks.jsx';

// Issue #23 (TMP-15), frames B6 and D5.
const json = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
const PROJECT = { id: '1', name: 'Transit study', role: 'member' };
const TASK = {
  id: 't1',
  status: 'active',
  objective: 'Design a relational schema',
  reason: 'Covers the objective "Design a relational schema". Assigned to Lena as a learning opportunity.',
  milestone: { title: 'Draft', dueDate: '2027-01-05T00:00:00.000Z' },
};
const D5 = 'No tasks yet. Your team lead is setting up the allocation — tasks appear here once it has been accepted.';

const stub = (status, body) => {
  const fetchMock = vi.fn(() => json(status, body));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
};
const renderPage = (onSignOut = () => {}) =>
  render(<MyTasks token="tok123" project={PROJECT} userName="Lena" onSignOut={onSignOut} />);
const loaded = () => screen.findByRole('heading', { level: 1, name: 'My tasks' });

function reset() {
  cleanup();
  vi.unstubAllGlobals();
}
beforeEach(reset);
afterEach(reset);

describe('My Tasks (B6, D5)', () => {
  test('AC1: each task shows objective, milestone, due date and allocation reason; fetches own tasks with the token', async () => {
    const fetchMock = stub(200, { accepted: true, tasks: [TASK] });
    renderPage();
    await loaded();
    const [[url, opts]] = fetchMock.mock.calls;
    expect(url).toBe('/api/projects/1/tasks/mine');
    expect(opts.headers.Authorization).toBe('Bearer tok123');
    const card = screen.getByRole('listitem');
    expect(within(card).getByRole('heading', { level: 2, name: 'Design a relational schema' })).toBeInTheDocument();
    expect(card).toHaveTextContent('Milestone: Draft');
    expect(card).toHaveTextContent('Due: 5 Jan 2027');
    expect(card).toHaveTextContent(`Allocation reason: ${TASK.reason}`);
  });

  test('AC2: before acceptance the D5 empty state shows', async () => {
    stub(200, { accepted: false, tasks: [] });
    renderPage();
    await loaded();
    expect(screen.getByText(D5)).toBeVisible();
    expect(screen.queryByRole('listitem')).toBeNull();
  });

  test('accepted with no tasks for me shows the no-tasks message, not D5', async () => {
    stub(200, { accepted: true, tasks: [] });
    renderPage();
    await loaded();
    expect(screen.getByText('You have no tasks in this allocation.')).toBeVisible();
    expect(screen.queryByText(D5)).toBeNull();
  });

  test('AC4: status uses symbol and text; the symbol is hidden from assistive technology; reason is plain text', async () => {
    stub(200, { accepted: true, tasks: [TASK] });
    renderPage();
    await loaded();
    const symbol = screen.getByText('○', { exact: false });
    expect(symbol).toHaveAttribute('aria-hidden', 'true');
    expect(symbol.parentElement).toHaveTextContent('○ Not started');
    expect(screen.getByText('Not started', { exact: false })).toBeVisible();
    expect(screen.getByText(TASK.reason, { exact: false })).toBeVisible();
  });

  test('#24: each task shows its progress chip and an "Open task" link to the task detail', async () => {
    stub(200, { accepted: true, tasks: [{ ...TASK, progress: 'complete' }] });
    renderPage();
    await loaded();
    const card = screen.getByRole('listitem');
    expect(card).toHaveTextContent('● Complete');
    expect(within(card).getByText('●', { exact: false })).toHaveAttribute('aria-hidden', 'true');
    const open = within(card).getByRole('link', { name: 'Open task: Design a relational schema' });
    expect(open).toHaveAttribute('href', '#/projects/1/tasks/t1');
    expect(open).toHaveTextContent('Open task');
  });

  test('the heading receives focus once loaded', async () => {
    stub(200, { accepted: true, tasks: [TASK] });
    renderPage();
    const h1 = await loaded();
    await waitFor(() => expect(h1).toHaveFocus());
  });

  test('401 calls onSignOut', async () => {
    stub(401, { error: 'Sign in required.' });
    const onSignOut = vi.fn();
    renderPage(onSignOut);
    await waitFor(() => expect(onSignOut).toHaveBeenCalled());
  });

  test('another error (e.g. 404 for a project you are not on) shows an alert and no tasks', async () => {
    stub(404, { error: 'Not found.' });
    renderPage();
    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your tasks.');
    expect(screen.queryByRole('listitem')).toBeNull();
  });
});
