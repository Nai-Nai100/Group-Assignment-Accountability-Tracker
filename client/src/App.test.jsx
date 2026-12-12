import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import App from './App.jsx';

const json = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });

const PROJECTS = { projects: [{ id: '1', name: 'Transit study', role: 'lead' }, { id: '2', name: 'Bridge report', role: 'member' }] };
// The signed-in top bar also loads /api/notifications (Issue #28).
const signedInApi = (url) => (url === '/api/notifications' ? json(200, { notifications: [] }) : json(200, PROJECTS));

function fillAndSubmit() {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: 'priya@university.edu' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'secret-pass' } });
  fireEvent.click(screen.getByRole('button', { name: 'Sign in' }));
}

// The A2 card's text: course, role chip and project name.
const cardText = (name) => screen.getByRole('article', { name }).textContent;

beforeEach(() => {
  sessionStorage.clear();
  window.location.hash = '';
});
afterEach(() => {
  cleanup();
  window.location.hash = '';
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

describe('sign-in screen', () => {
  test('has labeled Email and Password inputs and a Sign in button', () => {
    render(<App />);
    expect(screen.getByLabelText('Email')).toHaveAttribute('type', 'email');
    expect(screen.getByLabelText('Password')).toHaveAttribute('type', 'password');
    expect(screen.getByRole('button', { name: 'Sign in' })).toBeInTheDocument();
  });

  test('successful sign-in stores the token and shows projects with role labels', async () => {
    const fetchMock = vi.fn((url) => (url === '/api/auth/signin' ? json(200, { token: 'tok123', user: {} }) : signedInApi(url)));
    vi.stubGlobal('fetch', fetchMock);
    render(<App />);
    fillAndSubmit();

    expect(await screen.findByRole('heading', { name: 'Your projects' })).toBeInTheDocument();
    await screen.findByRole('link', { name: 'Open project: Transit study' });
    expect(cardText('Transit study')).toContain('Team lead');
    expect(cardText('Bridge report')).toContain('Team member');
    expect(sessionStorage.getItem('token')).toBe('tok123');

    const [url, opts] = fetchMock.mock.calls[0];
    expect(url).toBe('/api/auth/signin');
    expect(opts.method).toBe('POST');
    expect(JSON.parse(opts.body)).toEqual({ email: 'priya@university.edu', password: 'secret-pass' });
    const list = fetchMock.mock.calls.find(([u]) => u === '/api/projects');
    expect(list[1].headers.Authorization).toBe('Bearer tok123');
  });

  test('401 shows the server error in an alert', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json(401, { error: 'Email or password is incorrect.' })));
    render(<App />);
    fillAndSubmit();
    expect(await screen.findByRole('alert')).toHaveTextContent('Email or password is incorrect.');
    expect(sessionStorage.getItem('token')).toBeNull();
  });

  test('network failure shows an error alert', async () => {
    vi.stubGlobal('fetch', vi.fn(() => Promise.reject(new TypeError('Failed to fetch'))));
    render(<App />);
    fillAndSubmit();
    expect(await screen.findByRole('alert')).toHaveTextContent(/could not reach the server/i);
  });

  test('shows no sign-up link or button', () => {
    render(<App />);
    expect(screen.queryByRole('link', { name: /sign.?up|register|create account/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /sign.?up|register|create account/i })).toBeNull();
    // The only other way in is joining with a code from a team lead (RC-01, frame D7).
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Sign in', 'Have a join code? Join your team →']);
  });
});

describe('signed in', () => {
  test('projects request returning 401 returns to sign-in and clears the token', async () => {
    sessionStorage.setItem('token', 'expired');
    vi.stubGlobal('fetch', vi.fn(() => json(401, { error: 'Sign in required.' })));
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(sessionStorage.getItem('token')).toBeNull();
  });

  test('Sign out returns to the sign-in screen', async () => {
    sessionStorage.setItem('token', 'tok123');
    vi.stubGlobal('fetch', vi.fn(signedInApi));
    render(<App />);
    await screen.findByRole('link', { name: 'Open project: Transit study' });
    fireEvent.click(screen.getByRole('button', { name: 'Sign out' }));
    expect(await screen.findByRole('button', { name: 'Sign in' })).toBeInTheDocument();
    expect(sessionStorage.getItem('token')).toBeNull();
  });
});

// Issue #32: #/projects/:id/tasks/:taskId must open task detail (B7), not My tasks, so "Open task" links work.
describe('task detail address', () => {
  const TASK = { id: 't1', objective: 'Design a relational schema', reason: 'Assigned to Lena.', progress: 'not_started', milestone: { title: 'Draft', dueDate: '2027-01-05T00:00:00.000Z' }, assignee: { id: 'u-lena', name: 'Lena' }, canEdit: false, updates: [] };
  const routes = {
    '/api/notifications': { notifications: [] },
    '/api/projects': PROJECTS,
    '/api/projects/2': { project: { id: '2', name: 'Bridge report', role: 'member' } },
    '/api/projects/2/tasks/mine': { accepted: true, tasks: [TASK] },
    '/api/projects/2/tasks/t1': { task: TASK },
  };
  const taskHeading = () => screen.findByRole('heading', { level: 1, name: 'Design a relational schema' });

  beforeEach(() => {
    sessionStorage.setItem('token', 'tok123');
    vi.stubGlobal('fetch', vi.fn((url) => (routes[url] ? json(200, routes[url]) : json(404, { error: 'Not found.' }))));
  });

  test('opening #/projects/:id/tasks/:taskId shows the task detail, not My tasks', async () => {
    window.location.hash = '#/projects/2/tasks/t1';
    render(<App />);
    expect(await taskHeading()).toBeInTheDocument();
    expect(screen.queryByRole('heading', { level: 1, name: 'My tasks' })).toBeNull();
  });

  test('following "Open task" from My tasks lands on the task detail', async () => {
    window.location.hash = '#/projects/2/tasks';
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: 'My tasks' });
    const link = screen.getByRole('link', { name: 'Open task: Design a relational schema' });
    window.location.hash = link.getAttribute('href'); // jsdom does not navigate on click; this is what the click does
    expect(await taskHeading()).toBeInTheDocument();
  });
});
