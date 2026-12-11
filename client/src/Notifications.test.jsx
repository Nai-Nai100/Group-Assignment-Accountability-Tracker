import { afterEach, describe, expect, test, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import Shell from './Shell.jsx';

// Issue #28 (TMP-20), frames C1/C2: top-bar deadline notifications, in-app only (OQ-04).
const json = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });

const NEW = {
  id: 'n1',
  projectId: 'p1',
  taskId: 't1',
  task: 'Design a relational schema',
  milestone: { title: 'Draft report', dueDate: '2027-01-05' },
  createdAt: '2027-01-02T06:00:00.000Z',
  read: false,
};
const OLD = { ...NEW, id: 'n2', taskId: 't2', task: 'Present a live demo', read: true };

function setup(response = () => json(200, { notifications: [NEW, OLD] })) {
  const fetchMock = vi.fn((url, opts = {}) => (opts.method === 'PATCH' ? Promise.resolve({ ok: true, status: 204 }) : response()));
  vi.stubGlobal('fetch', fetchMock);
  const onSignOut = vi.fn();
  render(
    <Shell token="tok123" title="Your projects" onSignOut={onSignOut}>
      <p>Body</p>
    </Shell>,
  );
  return { fetchMock, onSignOut };
}

const gets = (fetchMock) => fetchMock.mock.calls.filter(([u, o]) => u === '/api/notifications' && !o?.method);
const button = () => screen.getByRole('button', { name: /^Notifications/ });
const panel = () => screen.getByRole('region', { name: 'Notifications' });

// Link clicks change the hash; let jsdom's async hashchange fire after unmount so it can't leak into the next test.
afterEach(async () => {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = '';
  await new Promise((r) => setTimeout(r, 0));
});

describe('C1: the top-bar button', () => {
  test('loads on mount with the token and shows the unread count', async () => {
    const { fetchMock } = setup();
    expect(await screen.findByText('1 new')).toBeInTheDocument();
    expect(button()).toHaveTextContent(/^Notifications\s*1 new$/);
    expect(gets(fetchMock)).toHaveLength(1);
    expect(gets(fetchMock)[0][1].headers.Authorization).toBe('Bearer tok123');
  });

  test('has aria-expanded and aria-controls, and opening it reloads', async () => {
    const { fetchMock } = setup();
    await screen.findByText('1 new');
    expect(button()).toHaveAttribute('aria-expanded', 'false');
    expect(button()).toHaveAttribute('aria-controls', 'notifications-panel');
    fireEvent.click(button());
    expect(button()).toHaveAttribute('aria-expanded', 'true');
    expect(panel()).toHaveAttribute('id', 'notifications-panel');
    await waitFor(() => expect(gets(fetchMock)).toHaveLength(2));
  });

  test('no count when everything is read', async () => {
    const { fetchMock } = setup(() => json(200, { notifications: [OLD] }));
    await waitFor(() => expect(gets(fetchMock)).toHaveLength(1));
    expect(button()).toHaveTextContent(/^Notifications$/);
  });

  test('is not rendered without a token', () => {
    vi.stubGlobal('fetch', vi.fn());
    render(<Shell title="x" onSignOut={() => {}} />);
    expect(screen.queryByRole('button', { name: /^Notifications/ })).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('C1: the panel', () => {
  test('lists each reminder naming the task and milestone date, linking to the task (C2)', async () => {
    setup();
    await screen.findByText('1 new');
    fireEvent.click(button());
    const links = within(panel()).getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAttribute('href', '#/projects/p1/tasks/t1');
    expect(links[0]).toHaveTextContent('New · Deadline reminder');
    expect(links[0]).toHaveTextContent('“Draft report” is due 5 Jan 2027');
    expect(links[0]).toHaveTextContent('Your task: Design a relational schema.');
    expect(links[0]).toHaveTextContent('Open task →');
    expect(links[1]).toHaveAttribute('href', '#/projects/p1/tasks/t2');
    expect(links[1]).toHaveTextContent(/^Deadline reminder/);
    expect(links[1]).not.toHaveTextContent('New ·');
  });

  test('clicking an unread reminder PATCHes it read and updates locally', async () => {
    const { fetchMock } = setup();
    await screen.findByText('1 new');
    fireEvent.click(button());
    fireEvent.click(within(panel()).getAllByRole('link')[0]);
    const patches = fetchMock.mock.calls.filter(([, o]) => o?.method === 'PATCH');
    expect(patches).toHaveLength(1);
    expect(patches[0][0]).toBe('/api/notifications/n1/read');
    expect(patches[0][1].headers.Authorization).toBe('Bearer tok123');
    expect(screen.queryByText('1 new')).toBeNull();
  });

  test('clicking an already-read reminder sends no PATCH', async () => {
    const { fetchMock } = setup();
    await screen.findByText('1 new');
    fireEvent.click(button());
    fireEvent.click(within(panel()).getAllByRole('link')[1]);
    expect(fetchMock.mock.calls.filter(([, o]) => o?.method === 'PATCH')).toHaveLength(0);
  });

  test('Escape closes the panel and returns focus to the button', async () => {
    setup();
    await screen.findByText('1 new');
    fireEvent.click(button());
    fireEvent.keyDown(within(panel()).getAllByRole('link')[0], { key: 'Escape' });
    expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull();
    expect(button()).toHaveFocus();
    expect(button()).toHaveAttribute('aria-expanded', 'false');
  });

  test('Escape outside the notifications area leaves the panel open', async () => {
    setup();
    await screen.findByText('1 new');
    fireEvent.click(button());
    fireEvent.keyDown(screen.getByText('Body'), { key: 'Escape' });
    expect(panel()).toBeInTheDocument();
  });

  test('focus moving outside the notifications area closes the panel', async () => {
    setup();
    await screen.findByText('1 new');
    fireEvent.click(button());
    const link = within(panel()).getAllByRole('link')[0];
    fireEvent.blur(button(), { relatedTarget: link }); // still inside: stays open
    expect(panel()).toBeInTheDocument();
    fireEvent.blur(link, { relatedTarget: screen.getByRole('button', { name: 'Sign out' }) });
    expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull();
  });

  test('a hashchange closes the panel', async () => {
    setup();
    await screen.findByText('1 new');
    fireEvent.click(button());
    act(() => {
      window.location.hash = '#/projects/p1/tasks/t1';
      window.dispatchEvent(new HashChangeEvent('hashchange'));
    });
    expect(screen.queryByRole('region', { name: 'Notifications' })).toBeNull();
  });

  test('empty state', async () => {
    setup(() => json(200, { notifications: [] }));
    fireEvent.click(button());
    expect(
      await within(panel()).findByText('No notifications. Deadline reminders arrive three days before each milestone.'),
    ).toBeInTheDocument();
  });

  test('a load error shows an alert', async () => {
    setup(() => json(500, { error: 'Something went wrong.' }));
    fireEvent.click(button());
    expect(await within(panel()).findByRole('alert')).toHaveTextContent('Notifications could not be loaded.');
    expect(within(panel()).queryByText(/No notifications\./)).toBeNull();
  });

  test('a 401 calls onSignOut', async () => {
    const { onSignOut } = setup(() => json(401, { error: 'Sign in required.' }));
    await waitFor(() => expect(onSignOut).toHaveBeenCalled());
  });
});
