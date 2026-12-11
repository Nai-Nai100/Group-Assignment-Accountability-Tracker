import { useEffect, useState } from 'react';
import { currentTheme, savedTheme, saveTheme } from './theme.js';
import Notifications from './Notifications.jsx';

function ThemeToggle() {
  const [theme, setTheme] = useState(currentTheme);
  // Until the user picks a theme, keep the label in step with the system setting.
  useEffect(() => {
    const media = window.matchMedia?.('(prefers-color-scheme: dark)');
    if (!media?.addEventListener) return undefined;
    const onChange = () => {
      if (!savedTheme()) setTheme(currentTheme());
    };
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);
  const next = theme === 'dark' ? 'light' : 'dark';
  return (
    <button
      type="button"
      className="secondary"
      onClick={() => {
        saveTheme(next);
        setTheme(next);
      }}
    >
      <span aria-hidden="true">{next === 'dark' ? '☾ ' : '☀ '}</span>
      <span className="sr-only">Switch to </span>
      {next === 'dark' ? 'Dark mode' : 'Light mode'}
    </button>
  );
}

// The signed-in app frame (prototype top bar): app name and current title, All projects, Notifications (C1), theme toggle,
// the user's name (with their role on the current project), Sign out. `sidebar` is shown inside a project.
export default function Shell({ token, title, userName, roleLabel, projectCount, onSignOut, sidebar, children }) {
  return (
    <>
      <header className="topbar">
        <div className="topbar-title">
          <span className="eyebrow">Group Project Accountability Tracker</span>
          <span className="title">{title}</span>
        </div>
        <div className="topbar-actions">
          <a className="button secondary" href="#/">
            All projects{projectCount != null && ` · ${projectCount}`}
          </a>
          {token && <Notifications token={token} onSignOut={onSignOut} />}
          <ThemeToggle />
          <div className="topbar-user">
            {userName && (
              <div className="who">
                <span className="name">{userName}</span>
                {roleLabel && <span className="role">{roleLabel}</span>}
              </div>
            )}
            <button type="button" className="secondary" onClick={onSignOut}>
              Sign out
            </button>
          </div>
        </div>
      </header>
      <div className="app-body">
        {sidebar}
        {children}
      </div>
    </>
  );
}
