import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Allocation from './Allocation.jsx';

// Issue #22 (TMP-14), frames A9, A10, A11.
const json = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
const URL = '/api/projects/1/allocation';
const LEAD = { id: '1', name: 'Transit study', role: 'lead', lead: { name: 'Priya' } };
const MEMBERS = [
  { id: 'u1', name: 'Priya' },
  { id: 'u2', name: 'Lena' },
  { id: 'u3', name: 'Omar' },
];
const MILESTONE = { title: 'Draft', dueDate: '2026-12-20T00:00:00.000Z' };
const task = (id, objective, assigneeId, reason) => ({
  id, objective, assigneeId, reason, basis: 'learning', status: 'proposed', reassigned: false, milestone: MILESTONE,
});
const TASKS = [
  task('t1', 'Design a relational schema', 'u3', 'Covers the objective "Design a relational schema". Assigned to Omar as a strength.'),
  task('t2', 'Present a live demo', 'u1', 'Covers the objective "Present a live demo". Assigned to Priya as a learning opportunity.'),
];
const PROPOSED = { status: 'proposed', members: MEMBERS, tasks: TASKS };

// `routes` maps "METHOD path" (path after the allocation URL) to a reply function.
function stubApi(routes) {
  const fetchMock = vi.fn((url, opts = {}) => routes[`${opts.method || 'GET'} ${url.slice(URL.length)}`](opts));
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const renderPage = () => render(<Allocation token="tok123" project={LEAD} onSignOut={() => {}} />);
const loaded = () => screen.findByRole('heading', { level: 1, name: 'Proposed allocation' });
const calls = (fetchMock, method) => fetchMock.mock.calls.filter(([, o]) => o?.method === method);
const pick = (n, memberId) => fireEvent.change(screen.getByLabelText(`Assigned member for task ${n}`), { target: { value: memberId } });
const clickReassign = (n) => fireEvent.click(screen.getByRole('button', { name: `Reassign task ${n}` }));

function reset() {
  cleanup();
  vi.unstubAllGlobals();
}
beforeEach(reset);
afterEach(reset);

describe('Proposed allocation (A9-A11)', () => {
  // Issue #75. Keep this test first: later in the file React runs the render's effects straight away, and the gap
  // it needs never opens. A pick made after the tasks appear but before React runs that render's effects (the
  // heading focus) must not be lost. React then runs the state updater after it has put the select back to its old
  // value. Under a busy full suite, AC2 sometimes picked in that gap; here the pick is made in it every time.
  test('a member picked straight after the tasks appear is kept, and Reassign sends it', async () => {
    const fetchMock = stubApi({
      'GET ': () => json(200, PROPOSED),
      'PATCH /tasks/t1': () => json(200, { task: { ...TASKS[0], assigneeId: 'u2', reassigned: true } }),
    });
    let effectsPending;
    const actEnvironment = globalThis.IS_REACT_ACT_ENVIRONMENT;
    globalThis.IS_REACT_ACT_ENVIRONMENT = false; // as inside findBy*, which is where AC2's tasks appear
    try {
      renderPage();
      await new Promise((resolve) => {
        const observer = new MutationObserver(() => {
          const select = document.querySelector('select');
          if (!select) return;
          observer.disconnect();
          effectsPending = document.activeElement === document.body; // the heading isn't focused yet
          select.value = 'u2';
          select.dispatchEvent(new Event('change', { bubbles: true }));
          screen.getByRole('button', { name: 'Reassign task 1' }).click();
          resolve();
        });
        observer.observe(document.body, { childList: true, subtree: true });
      });
    } finally {
      globalThis.IS_REACT_ACT_ENVIRONMENT = actEnvironment;
    }
    expect(effectsPending).toBe(true); // otherwise this test no longer reaches the case it guards
    await waitFor(() => expect(calls(fetchMock, 'PATCH')).toHaveLength(1));
    expect(JSON.parse(calls(fetchMock, 'PATCH')[0][1].body)).toEqual({ assigneeId: 'u2' });
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Reassigned to Lena.'));
  });

  test('AC1: each task shows its objective, assignee, milestone and reason as visible text; state and workload are text', async () => {
    stubApi({ 'GET ': () => json(200, PROPOSED) });
    renderPage();
    const h1 = await loaded();
    expect(h1).toHaveAccessibleDescription(/Proposal · not yet assigned/);
    expect(screen.getByLabelText('Assigned member for task 1')).toHaveValue('u3');
    expect(screen.getByLabelText('Assigned member for task 2')).toHaveValue('u1');
    expect(screen.getByText(TASKS[0].reason)).toBeVisible();
    expect(screen.getByText(TASKS[1].reason)).toBeVisible();
    expect(screen.getByText('Design a relational schema')).toBeInTheDocument();
    expect(screen.getAllByText('Draft · due 20 Dec 2026')).toHaveLength(2);
    for (const chip of ['Priya: 1 task', 'Lena: 0 tasks', 'Omar: 1 task']) expect(screen.getByText(chip)).toBeInTheDocument();
    expect(screen.queryByText('Reassigned by you')).toBeNull();
  });

  test('AC2: choosing a member sends nothing; "Reassign task 1" sends PATCH, shows the new reason and the chip', async () => {
    const newReason = 'Covers the objective "Design a relational schema". Reassigned by the team lead to Lena as a learning opportunity: Lena has not listed a matching skill.';
    const fetchMock = stubApi({
      'GET ': () => json(200, PROPOSED),
      'PATCH /tasks/t1': () => json(200, { task: { ...TASKS[0], assigneeId: 'u2', reason: newReason, reassigned: true } }),
    });
    renderPage();
    await loaded();
    pick(1, 'u2');
    expect(calls(fetchMock, 'PATCH')).toHaveLength(0);
    clickReassign(1);
    await screen.findByText(newReason);
    const [[url, opts]] = calls(fetchMock, 'PATCH');
    expect(url).toBe(`${URL}/tasks/t1`);
    expect(opts.headers.Authorization).toBe('Bearer tok123');
    expect(JSON.parse(opts.body)).toEqual({ assigneeId: 'u2' });
    expect(screen.getByLabelText('Assigned member for task 1')).toHaveValue('u2');
    expect(screen.getByText('Reassigned by you')).toBeInTheDocument();
    expect(screen.getByText('Lena: 1 task')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Reassigned to Lena. Not final until you accept.');
    expect(calls(fetchMock, 'POST')).toHaveLength(0); // not accepted
  });

  test('"Reassign task 1" with no change announces a hint and sends nothing', async () => {
    const fetchMock = stubApi({ 'GET ': () => json(200, PROPOSED) });
    renderPage();
    await loaded();
    clickReassign(1);
    expect(screen.getByRole('status')).toHaveTextContent('Choose another member for task 1 first.');
    pick(1, 'u3'); // the current assignee
    clickReassign(1);
    expect(screen.getByRole('status')).toHaveTextContent('Choose another member for task 1 first.');
    expect(calls(fetchMock, 'PATCH')).toHaveLength(0);
  });

  test('a failed reassign is announced with the server message and the task is unchanged', async () => {
    stubApi({
      'GET ': () => json(200, PROPOSED),
      'PATCH /tasks/t1': () => json(409, { error: 'This allocation has already been accepted.' }),
    });
    renderPage();
    await loaded();
    pick(1, 'u2');
    clickReassign(1);
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Not reassigned. This allocation has already been accepted.'),
    );
    expect(screen.getByText(TASKS[0].reason)).toBeInTheDocument();
    expect(screen.queryByText('Reassigned by you')).toBeNull();
  });

  test('AC3: only "Accept allocation" accepts; then "Allocation accepted", "Assigned to" text, focus on the heading', async () => {
    const fetchMock = stubApi({
      'GET ': () => json(200, PROPOSED),
      'POST /accept': () => json(200, { accepted: 2 }),
    });
    renderPage();
    const h1 = await loaded();
    fireEvent.click(screen.getByRole('button', { name: 'Accept allocation' }));
    await screen.findByText('Allocation accepted');
    expect(calls(fetchMock, 'POST')[0][0]).toBe(`${URL}/accept`);
    expect(screen.getByText('Assigned to Omar')).toBeInTheDocument();
    expect(screen.getByText('Assigned to Priya')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull(); // no Accept or Reassign buttons
    expect(screen.getByRole('status')).toHaveTextContent('Allocation accepted. Tasks are now assigned.');
    await waitFor(() => expect(h1).toHaveFocus());
    expect(h1).toHaveAccessibleDescription(/Allocation accepted/);
  });

  test('an accepted allocation loads as text, with no selects or buttons', async () => {
    const tasks = TASKS.map((t) => ({ ...t, status: 'active' }));
    stubApi({ 'GET ': () => json(200, { status: 'accepted', members: MEMBERS, tasks }) });
    renderPage();
    const h1 = await loaded();
    expect(h1).toHaveAccessibleDescription(/Allocation accepted/);
    expect(screen.getByText('Assigned to Omar')).toBeInTheDocument();
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('with no proposal, "Propose allocation" POSTs, reloads the proposal and refocuses the heading', async () => {
    let state = { status: 'none', members: MEMBERS, tasks: [] };
    const fetchMock = stubApi({
      'GET ': () => json(200, state),
      'POST ': () => {
        state = PROPOSED;
        return json(201, { tasks: TASKS });
      },
    });
    renderPage();
    const h1 = await loaded();
    expect(screen.queryByRole('combobox')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Propose allocation' }));
    await screen.findByLabelText('Assigned member for task 1');
    expect(calls(fetchMock, 'POST')).toHaveLength(1);
    expect(screen.getByRole('status')).toHaveTextContent('Allocation proposed. Review each task, then accept.');
    await waitFor(() => expect(h1).toHaveFocus());
    expect(h1).toHaveAccessibleDescription(/Proposal · not yet assigned/);
  });

  test('AC4: a member opening the screen gets the D6 refusal', async () => {
    stubApi({ 'GET ': () => json(403, { error: 'Only the team lead can do this.' }) });
    renderPage();
    const h1 = await loaded();
    expect(h1).toHaveAccessibleDescription(/Only the team lead can open this page\. Priya is the team lead/);
    expect(screen.getByRole('link', { name: 'Back to the team dashboard' })).toHaveAttribute('href', '#/projects/1');
    expect(screen.queryByRole('combobox')).toBeNull();
    expect(screen.queryByRole('button')).toBeNull();
  });

  test('AC5: selects are labelled and described by the objective; reassign and accept are real buttons; symbol hidden', async () => {
    stubApi({ 'GET ': () => json(200, PROPOSED) });
    renderPage();
    await loaded();
    const selects = screen.getAllByRole('combobox');
    expect(selects).toHaveLength(2);
    for (const s of selects) {
      expect(s.tagName).toBe('SELECT');
      expect(within(s).getAllByRole('option').map((o) => o.textContent)).toEqual(['Priya', 'Lena', 'Omar']);
    }
    expect(screen.getByLabelText('Assigned member for task 1')).toHaveAccessibleDescription('Design a relational schema');
    expect(screen.getByLabelText('Assigned member for task 2')).toHaveAccessibleDescription('Present a live demo');
    for (const n of [1, 2]) expect(screen.getByRole('button', { name: `Reassign task ${n}` }).tagName).toBe('BUTTON');
    const acceptBtn = screen.getByRole('button', { name: 'Accept allocation' });
    expect(acceptBtn.tagName).toBe('BUTTON');
    expect(acceptBtn).toHaveAccessibleDescription(/Assigns 2 tasks across 3 team members/);
    expect(within(document.getElementById('allocation-state')).getByText('◌', { exact: false })).toHaveAttribute('aria-hidden', 'true');
  });
});
