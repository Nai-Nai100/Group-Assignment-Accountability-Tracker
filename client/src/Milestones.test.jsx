import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App.jsx';
import Milestones from './Milestones.jsx';

const json = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
const URL = '/api/projects/1/milestones';
const LEAD = { id: '1', name: 'Transit study', role: 'lead' };
const MEMBER = { ...LEAD, role: 'member' };
const START = [
  { id: 'm1', title: 'Survey design', dueDate: '2026-12-14' },
  { id: 'm3', title: 'Final report', dueDate: '2027-01-20' },
];

// GET returns `start`; POST echoes the body back with an id, or returns `postError` if given.
function stubApi(start, postError) {
  const fetchMock = vi.fn((url, opts = {}) => {
    if (opts.method === 'POST') {
      return postError ? json(400, { error: postError }) : json(201, { milestone: { id: 'new', ...JSON.parse(opts.body) } });
    }
    return json(200, { milestones: start });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const renderMilestones = (project) =>
  render(<Milestones token="tok123" project={project} onSignOut={() => {}} />);
const posts = (fetchMock) => fetchMock.mock.calls.filter(([, o]) => o?.method === 'POST');
const items = () => within(screen.getByRole('list')).getAllByRole('listitem').map((li) => li.textContent);
const fill = (title, date) => {
  fireEvent.change(screen.getByLabelText('New milestone name'), { target: { value: title } });
  fireEvent.change(screen.getByLabelText('New milestone date'), { target: { value: date } });
  fireEvent.click(screen.getByRole('button', { name: 'Add milestone' }));
};

function reset() {
  cleanup();
  vi.unstubAllGlobals();
  vi.useRealTimers();
  window.location.hash = '';
  sessionStorage.clear();
}
beforeEach(() => {
  reset();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date(2026, 11, 2, 9, 0)); // Wed 2 Dec 2026, local time
});
afterEach(reset);

describe('Milestones (A8)', () => {
  test('lists milestones numbered, with the date and days until it', async () => {
    stubApi(START);
    renderMilestones(MEMBER);
    await screen.findByRole('heading', { level: 1, name: 'Milestones' });
    expect(items()).toEqual([
      'Milestone 1Survey designMon 14 Dec 2026 · in 12 days',
      'Milestone 2Final reportWed 20 Jan 2027 · in 49 days',
    ]);
  });

  test('the lead sees a labeled add form', async () => {
    stubApi([]);
    renderMilestones(LEAD);
    await screen.findByRole('heading', { level: 1, name: 'Milestones' });
    expect(screen.getByLabelText('New milestone name')).toBeInTheDocument();
    expect(screen.getByLabelText('New milestone date')).toHaveAttribute('type', 'date');
    expect(screen.getByRole('button', { name: 'Add milestone' })).toBeInTheDocument();
  });

  test('a member sees the list but no add form', async () => {
    stubApi(START);
    renderMilestones(MEMBER);
    await screen.findByRole('heading', { level: 1, name: 'Milestones' });
    expect(screen.getByText('Survey design')).toBeInTheDocument();
    expect(screen.queryByLabelText('New milestone name')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Add milestone' })).toBeNull();
  });

  test('adding POSTs the milestone, inserts it in date order and announces it', async () => {
    const fetchMock = stubApi(START);
    renderMilestones(LEAD);
    await screen.findByRole('heading', { level: 1, name: 'Milestones' });
    fill('Data collection', '2026-12-30');
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Milestone added: Data collection.'));
    const [url, opts] = posts(fetchMock)[0];
    expect(url).toBe(URL);
    expect(opts.headers.Authorization).toBe('Bearer tok123');
    expect(JSON.parse(opts.body)).toEqual({ title: 'Data collection', dueDate: '2026-12-30' });
    expect(items().map((t) => t.match(/Milestone \d(.*?)[A-Z][a-z]{2} \d/)[1])).toEqual([
      'Survey design',
      'Data collection',
      'Final report',
    ]);
    expect(screen.getByLabelText('New milestone name')).toHaveValue('');
  });

  test('empty fields announce a message and nothing is POSTed', async () => {
    const fetchMock = stubApi([]);
    renderMilestones(LEAD);
    await screen.findByRole('heading', { level: 1, name: 'Milestones' });
    fill('  ', '');
    expect(screen.getByRole('status')).toHaveTextContent('Give the milestone a name and a date.');
    fill('Survey', '');
    expect(screen.getByRole('status')).toHaveTextContent('Give the milestone a name and a date.');
    expect(posts(fetchMock)).toHaveLength(0);
  });

  test('a failed add announces the server error and does not add the milestone', async () => {
    stubApi(START, 'Give the milestone a name of up to 100 characters and a valid date.');
    renderMilestones(LEAD);
    await screen.findByRole('heading', { level: 1, name: 'Milestones' });
    fill('Data collection', '2026-12-30');
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'Not added: Give the milestone a name of up to 100 characters and a valid date.',
      ),
    );
    expect(items()).toHaveLength(2);
  });

  test('a filled name with an empty date focuses the date input', async () => {
    stubApi([]);
    renderMilestones(LEAD);
    await screen.findByRole('heading', { level: 1, name: 'Milestones' });
    fill('Survey', '');
    expect(screen.getByLabelText('New milestone date')).toHaveFocus();
    fill('', '');
    expect(screen.getByLabelText('New milestone name')).toHaveFocus();
  });

  test('a failed add leaves focus inside the form, not on the page body', async () => {
    stubApi(START, 'Server says no.');
    renderMilestones(LEAD);
    await screen.findByRole('heading', { level: 1, name: 'Milestones' });
    const button = screen.getByRole('button', { name: 'Add milestone' });
    fireEvent.change(screen.getByLabelText('New milestone name'), { target: { value: 'Data collection' } });
    fireEvent.change(screen.getByLabelText('New milestone date'), { target: { value: '2026-12-30' } });
    button.focus(); // a keyboard user presses Enter on the button
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Not added: Server says no.'));
    expect(document.activeElement).not.toBe(document.body);
    expect(button.closest('form')).toContainElement(document.activeElement);
  });

  test('while saving the button stays enabled but a second submit sends nothing', async () => {
    const fetchMock = stubApi(START);
    renderMilestones(LEAD);
    await screen.findByRole('heading', { level: 1, name: 'Milestones' });
    fill('Data collection', '2026-12-30');
    const button = screen.getByRole('button', { name: 'Add milestone' });
    expect(button).not.toBeDisabled();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Milestone added: Data collection.'));
    expect(posts(fetchMock)).toHaveLength(1);
    expect(button).not.toHaveAttribute('aria-disabled');
  });
});

describe('navigation', () => {
  function openApp(role, hash) {
    sessionStorage.setItem('token', 'tok123');
    sessionStorage.setItem('userName', 'Priya');
    window.location.hash = hash;
    const project = { ...LEAD, role };
    const routes = {
      '/api/projects': () => json(200, { projects: [project] }),
      '/api/projects/1': () =>
        json(200, { project: { ...project, lead: { name: 'Priya' }, members: [{ id: 'u1', name: 'Priya', role: 'lead' }] } }),
      [URL]: () => json(200, { milestones: START }),
    };
    vi.stubGlobal('fetch', vi.fn((url) => routes[url]()));
    render(<App />);
  }

  test('the lead sidebar has a Milestones link, current when open', async () => {
    openApp('lead', '#/projects/1/milestones');
    await screen.findByRole('heading', { level: 1, name: 'Milestones' });
    const link = within(screen.getByRole('navigation', { name: 'Project' })).getByRole('link', { name: 'Milestones' });
    expect(link).toHaveAttribute('href', '#/projects/1/milestones');
    expect(link).toHaveAttribute('aria-current', 'page');
  });

  test('a member sidebar has no Milestones link', async () => {
    openApp('member', '#/projects/1/milestones');
    await screen.findByRole('heading', { level: 1, name: 'Milestones' });
    const nav = screen.getByRole('navigation', { name: 'Project' });
    expect(within(nav).queryByRole('link', { name: 'Milestones' })).toBeNull();
    expect(screen.queryByLabelText('New milestone name')).toBeNull();
  });

  test('the lead dashboard setup list links to Milestones', async () => {
    openApp('lead', '#/projects/1');
    const setup = await screen.findByRole('region', { name: 'Project setup' });
    expect(within(setup).getByRole('link', { name: 'Milestones' })).toHaveAttribute('href', '#/projects/1/milestones');
  });
});
