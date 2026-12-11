import { useEffect, useRef, useState } from 'react';
import { dateText } from './Allocation.jsx';

// Frames C1/C2 (Issue #28): the top-bar Notifications button with its unread count, and a panel of deadline
// reminders. Each reminder is a link to its task; opening it marks it read. In-app only (OQ-04).
export default function Notifications({ token, onSignOut }) {
  const [items, setItems] = useState([]);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');
  const buttonRef = useRef(null);
  const auth = { Authorization: `Bearer ${token}` };

  async function load() {
    try {
      const res = await fetch('/api/notifications', { headers: auth });
      if (res.status === 401) return onSignOut();
      if (!res.ok) throw new Error();
      setItems((await res.json()).notifications ?? []);
      setError('');
    } catch {
      setError('Notifications could not be loaded.');
    }
  }

  useEffect(() => {
    load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [token]);

  // The panel closes on Escape from inside it (focus back on the button), when focus leaves it, and when a
  // reminder's link changes the page.
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => {
      if (e.key !== 'Escape' || !e.target.closest?.('.notifications')) return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    const onNav = () => setOpen(false);
    document.addEventListener('keydown', onKey);
    window.addEventListener('hashchange', onNav);
    return () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('hashchange', onNav);
    };
  }, [open]);

  function toggle() {
    if (!open) load();
    setOpen(!open);
  }

  function markRead(n) {
    if (n.read) return;
    setItems((list) => list.map((x) => (x.id === n.id ? { ...x, read: true } : x)));
    fetch(`/api/notifications/${n.id}/read`, { method: 'PATCH', headers: auth }).catch(() => {});
  }

  const unread = items.filter((n) => !n.read).length;

  return (
    <div
      className="notifications"
      onBlur={(e) => {
        if (open && e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={buttonRef}
        type="button"
        className="secondary"
        aria-expanded={open}
        aria-controls="notifications-panel"
        onClick={toggle}
      >
        Notifications{' '}
        {unread > 0 && <span className="notif-count">{unread} new</span>}
      </button>
      {open && (
        <div id="notifications-panel" className="notif-panel" role="region" aria-labelledby="notifications-title">
          <h2 id="notifications-title" className="eyebrow">
            Notifications
          </h2>
          {error && (
            <p className="error" role="alert">
              {error}
            </p>
          )}
          {items.length ? (
            <ul role="list">
              {items.map((n) => (
                <li key={n.id}>
                  <a
                    className={n.read ? 'notif' : 'notif unread'}
                    href={`#/projects/${n.projectId}/tasks/${n.taskId}`}
                    onClick={() => markRead(n)}
                  >
                    <span className="notif-tag">{n.read ? 'Deadline reminder' : 'New · Deadline reminder'}</span>{' '}
                    <span className="notif-title">
                      “{n.milestone.title}” is due {dateText(n.milestone.dueDate)}
                    </span>{' '}
                    <span className="notif-body">Your task: {n.task || 'Untitled task'}.</span>{' '}
                    <span className="notif-open">
                      Open task <span aria-hidden="true">→</span>
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          ) : (
            !error && <p className="hint">No notifications. Deadline reminders arrive three days before each milestone.</p>
          )}
        </div>
      )}
    </div>
  );
}
