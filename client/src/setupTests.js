import '@testing-library/jest-dom/vitest';
import { afterEach } from 'vitest';
import { cleanup } from '@testing-library/react';
import { expectAccessible } from './a11yAudit.js';

// Issue #32 (RC-09): every test ends with an accessibility check of what it left on screen, so every screen is
// checked in each state the tests reach (loaded, empty, error, after an action). Runs before each file's cleanup()
// because vite.config.js sets sequence.hooks to 'list'; it cleans up itself, since a failed hook skips the later ones
// and the next test would render on top of this one.
afterEach(() => {
  try {
    expectAccessible();
  } finally {
    cleanup();
  }
});
