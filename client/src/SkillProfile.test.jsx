import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App.jsx';
import SkillProfile from './SkillProfile.jsx';

const json = (status, body) => Promise.resolve({ ok: status >= 200 && status < 300, status, json: async () => body });
const URL = '/api/projects/1/profiles/me';
const PROJECT = { id: '1', name: 'Transit study', role: 'member' };

// GET returns `start`; PUT echoes the body back, or returns `putError` if given.
function stubApi(start, putError) {
  const fetchMock = vi.fn((url, opts = {}) => {
    if (opts.method === 'PUT') {
      return putError ? json(400, { error: putError }) : json(200, { profile: JSON.parse(opts.body) });
    }
    return json(200, { profile: start });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const renderProfile = () =>
  render(<SkillProfile token="tok123" project={PROJECT} userName="Lena" onSignOut={() => {}} />);
const lastPut = (fetchMock) => {
  const call = fetchMock.mock.calls.filter(([, o]) => o?.method === 'PUT').at(-1);
  return { url: call[0], body: JSON.parse(call[1].body), auth: call[1].headers.Authorization };
};
const list = (name) => screen.getByRole('list', { name });

function reset() {
  cleanup();
  vi.unstubAllGlobals();
  window.location.hash = '';
  sessionStorage.clear();
}
beforeEach(reset);
afterEach(reset);

describe('Skill profile (D1)', () => {
  test('renders both lists with labeled inputs and Add buttons', async () => {
    stubApi({ strengths: [], wantToPractice: [] });
    renderProfile();
    await screen.findByRole('heading', { level: 1, name: 'Your skills' });
    expect(screen.getByRole('heading', { name: "I'm strong at" })).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'I want to practice' })).toBeInTheDocument();
    expect(screen.getByLabelText('Other strength')).toBeInTheDocument();
    expect(screen.getByLabelText('Other skill to practice')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add other strength' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add Testing to strengths' })).toBeInTheDocument();
  });

  test('adding a suggestion PUTs both lists and announces Saved.', async () => {
    const fetchMock = stubApi({ strengths: [], wantToPractice: ['Front-end'] });
    renderProfile();
    fireEvent.click(await screen.findByRole('button', { name: 'Add Testing to strengths' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved.'));
    expect(lastPut(fetchMock)).toEqual({
      url: URL,
      auth: 'Bearer tok123',
      body: { strengths: ['Testing'], wantToPractice: ['Front-end'] },
    });
    expect(within(list("I'm strong at")).getByText(/Testing/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Add Testing/ })).toBeNull();
  });

  test('typing an other skill adds it to that list', async () => {
    const fetchMock = stubApi({ strengths: [], wantToPractice: [] });
    renderProfile();
    fireEvent.change(await screen.findByLabelText('Other skill to practice'), { target: { value: '  Statistics ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add other skill to practice' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved.'));
    expect(lastPut(fetchMock).body).toEqual({ strengths: [], wantToPractice: ['Statistics'] });
  });

  test('the remove button removes the skill and saves', async () => {
    const fetchMock = stubApi({ strengths: ['Testing', 'Back-end'], wantToPractice: [] });
    renderProfile();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Testing from strengths' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved.'));
    expect(lastPut(fetchMock).body).toEqual({ strengths: ['Back-end'], wantToPractice: [] });
    expect(screen.queryByRole('button', { name: 'Remove Testing from strengths' })).toBeNull();
  });

  test('focus stays in the list after removing a skill or adding a suggestion (WCAG 2.4.3)', async () => {
    stubApi({ strengths: ['Testing'], wantToPractice: [] });
    renderProfile();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Testing from strengths' }));
    expect(screen.getByLabelText('Other strength')).toHaveFocus();
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Saved.'));
    fireEvent.click(screen.getByRole('button', { name: 'Add Front-end to skills to practice' }));
    expect(screen.getByLabelText('Other skill to practice')).toHaveFocus();
  });

  test('a failed save reverts the change and announces the error', async () => {
    stubApi({ strengths: ['Testing'], wantToPractice: [] }, 'Server says no.');
    renderProfile();
    fireEvent.click(await screen.findByRole('button', { name: 'Remove Testing from strengths' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Not saved: Server says no.'));
    expect(screen.getByRole('button', { name: 'Remove Testing from strengths' })).toBeInTheDocument();
  });

  test('a skill already in the other list shows a duplicate message and is not sent', async () => {
    const fetchMock = stubApi({ strengths: ['Testing'], wantToPractice: [] });
    renderProfile();
    fireEvent.change(await screen.findByLabelText('Other skill to practice'), { target: { value: 'testing' } });
    fireEvent.click(screen.getByRole('button', { name: 'Add other skill to practice' }));
    expect(screen.getByRole('status')).toHaveTextContent(
      'testing is already in "I\'m strong at". A skill can sit in only one list.',
    );
    expect(fetchMock.mock.calls.some(([, o]) => o?.method === 'PUT')).toBe(false);
  });
});

describe('sidebar', () => {
  test('Skill Profile is a link to the profile screen, current when open', async () => {
    sessionStorage.setItem('token', 'tok123');
    sessionStorage.setItem('userName', 'Lena');
    window.location.hash = '#/projects/1/profile';
    const routes = {
      '/api/projects': () => json(200, { projects: [PROJECT] }),
      '/api/projects/1': () =>
        json(200, { project: { ...PROJECT, lead: { name: 'Priya' }, members: [{ id: 'u1', name: 'Priya', role: 'lead' }] } }),
      [URL]: () => json(200, { profile: { strengths: [], wantToPractice: [] } }),
    };
    vi.stubGlobal('fetch', vi.fn((url) => routes[url]()));
    render(<App />);
    await screen.findByRole('heading', { level: 1, name: 'Your skills' });
    const link = within(screen.getByRole('navigation', { name: 'Project' })).getByRole('link', { name: 'Skill Profile' });
    expect(link).toHaveAttribute('href', '#/projects/1/profile');
    expect(link).toHaveAttribute('aria-current', 'page');
  });
});
