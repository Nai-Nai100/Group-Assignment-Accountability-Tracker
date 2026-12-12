import { afterEach, describe, expect, test } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { expectAccessible } from './a11yAudit.js';

// Issue #32 (RC-09): the screen check must fail on each kind of problem and pass on the patterns the app uses.
// setupTests.js runs expectAccessible() after every test, so a broken fixture is removed before the test ends.
function expectProblem(ui, message) {
  render(ui);
  try {
    expect(() => expectAccessible()).toThrow(message);
  } finally {
    cleanup();
  }
}

describe('expectAccessible fails on', () => {
  test('a control with no accessible name', () => {
    expectProblem(<button />, 'no accessible name');
  });

  test('aria-labelledby pointing at a missing id', () => {
    expectProblem(<button aria-labelledby="nope">Go</button>, 'aria-labelledby points at missing #nope');
  });

  test('aria-describedby pointing at a missing id', () => {
    expectProblem(<input aria-label="Name" aria-describedby="nope" />, 'aria-describedby points at missing #nope');
  });

  test('aria-controls pointing at a missing id on an expanded control', () => {
    expectProblem(<button aria-expanded="true" aria-controls="nope">More</button>, 'aria-controls points at missing #nope');
  });

  test('a label for a missing id', () => {
    expectProblem(<label htmlFor="nope">Name</label>, 'label for missing #nope');
  });

  test('a duplicate id', () => {
    expectProblem(<><p id="twice">One</p><p id="twice">Two</p></>, 'duplicate id #twice');
  });

  test('a positive tabindex', () => {
    expectProblem(<p tabIndex={2}>Heading</p>, 'positive tabindex');
  });

  test('an image without alt', () => {
    expectProblem(<img src="x.png" />, 'image without alt');
  });

  test('a hidden symbol with no visible text beside it', () => {
    expectProblem(<span><span aria-hidden="true">✓</span></span>, 'hidden symbol with no visible text beside it');
  });
});

describe('expectAccessible passes on', () => {
  test('a labelled input', () => {
    render(<><label htmlFor="name">Full name</label><input id="name" /></>);
    expectAccessible();
  });

  test('a hidden symbol beside text', () => {
    render(<span><span aria-hidden="true">✓</span> Complete</span>);
    expectAccessible();
  });

  test('a named icon button with a hidden icon', () => {
    render(<button aria-label="Remove"><span aria-hidden="true">×</span></button>);
    expectAccessible();
  });

  test('a collapsed control whose panel is not rendered yet', () => {
    render(<button aria-expanded="false" aria-controls="panel">More</button>);
    expectAccessible();
  });
});

// The global check in setupTests.js must run before this file's own cleanup, or it would only ever see an empty
// page. vite.config.js sets sequence.hooks to 'list' for that. This hook is registered after the global one, so
// with 'list' the global check has already run (and cleaned up) by the time this one sees the page.
const leftOnScreen = [];
afterEach(() => {
  leftOnScreen.push(document.body.innerHTML);
  cleanup();
});

describe('the global after-each check', () => {
  test('a test leaves something on screen', () => {
    render(<p>Left on screen</p>);
    expect(screen.getByText('Left on screen')).toBeInTheDocument();
  });

  test('runs before the file cleanup, so it saw that page', () => {
    expect(leftOnScreen.at(-1)).toBe('');
  });
});
