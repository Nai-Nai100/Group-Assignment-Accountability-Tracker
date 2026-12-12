import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import App from './App.jsx';

// Issue #32 (WCAG 2.4.3): while a form is sending, its submit button stays enabled and focused, says so with
// aria-disabled, and a second submit sends nothing.
const json = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
const PROJECTS = { projects: [{ id: '1', name: 'Transit study', role: 'lead', memberCount: 1 }] };

// GETs answer at once; the form's POST never answers, so the form stays busy.
function stubApi() {
  const fetchMock = vi.fn((url, opts = {}) => {
    if (opts.method === 'POST') return new Promise(() => {});
    return json(200, url === '/api/notifications' ? { notifications: [] } : PROJECTS);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const posts = (fetchMock) => fetchMock.mock.calls.filter(([, o]) => o?.method === 'POST');
const fill = (label, value) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

async function expectBusyButton(fetchMock, name, busyName) {
  const button = screen.getByRole('button', { name });
  button.focus();
  fireEvent.click(button);
  await screen.findByRole('button', { name: busyName });
  expect(button).toBeEnabled();
  expect(button).toHaveAttribute('aria-disabled', 'true');
  expect(document.activeElement).toBe(button);
  fireEvent.click(button);
  fireEvent.submit(button.closest('form'));
  expect(posts(fetchMock)).toHaveLength(1);
}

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

describe('busy submit buttons keep focus and send once', () => {
  test('Sign in', async () => {
    const fetchMock = stubApi();
    render(<App />);
    fill('Email', 'priya@university.edu');
    fill('Password', 'secret-pass');
    await expectBusyButton(fetchMock, 'Sign in', 'Signing in…');
  });

  test('Join team (D7)', async () => {
    const fetchMock = stubApi();
    window.location.hash = '#/join';
    render(<App />);
    await screen.findByRole('heading', { name: 'Join your team' });
    fill('Join code', '482913');
    fill('Full name', 'Lena Park');
    fill(/^University email/, 'lena@university.edu');
    fill(/^Password/, 'New-Password-1');
    await expectBusyButton(fetchMock, 'Join team', 'Joining…');
  });

  test('Create project (A3)', async () => {
    const fetchMock = stubApi();
    sessionStorage.setItem('token', 'tok123');
    window.location.hash = '#/new';
    render(<App />);
    await screen.findByRole('heading', { name: 'Create a project' });
    fill('Project name', 'Policy brief');
    await expectBusyButton(fetchMock, 'Create project', 'Creating…');
  });

  test('Join with a code from the project list (B2)', async () => {
    const fetchMock = stubApi();
    sessionStorage.setItem('token', 'tok123');
    render(<App />);
    await screen.findByRole('link', { name: 'Open project: Transit study' });
    fill('Join a project with a code', '482913');
    await expectBusyButton(fetchMock, 'Join', 'Joining…');
  });
});
