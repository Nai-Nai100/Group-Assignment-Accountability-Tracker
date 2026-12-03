import { useEffect, useRef, useState } from 'react';

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// '2026-12-14' → 'Mon 14 Dec 2026 · in 12 days' (frame A8), read as a local calendar date.
function dateText(iso, today = new Date()) {
  const [y, m, d] = iso.split('-').map(Number);
  const date = new Date(y, m - 1, d);
  const n = Math.round((date - new Date(today.getFullYear(), today.getMonth(), today.getDate())) / 86400000);
  const rel = n < 0 ? `${-n} day${n === -1 ? '' : 's'} ago` : n === 0 ? 'today' : n === 1 ? 'tomorrow' : `in ${n} days`;
  return `${DAYS[date.getDay()]} ${d} ${MONTHS[m - 1]} ${y} · ${rel}`;
}

const byDate = (a, b) => a.dueDate.localeCompare(b.dueDate) || a.title.localeCompare(b.title);

// Frame A8 (US-12). Every member can see the project's milestones; only the team lead gets the add form,
// and the server refuses a member's add anyway (RC-02).
export default function Milestones({ token, project, onSignOut }) {
  const [milestones, setMilestones] = useState(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [title, setTitle] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [busy, setBusy] = useState(false);
  const headingRef = useRef(null);
  const titleRef = useRef(null);
  const dateRef = useRef(null);
  const url = `/api/projects/${project.id}/milestones`;
  const isLead = project.role === 'lead';

  const loaded = Boolean(milestones || error);
  useEffect(() => {
    if (loaded) headingRef.current.focus();
  }, [loaded]);

  useEffect(() => {
    fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (res) => {
        if (res.status === 401) return onSignOut();
        if (!res.ok) throw new Error('Could not load the milestones.');
        setMilestones((await res.json()).milestones);
      })
      .catch((err) => setError(err.message));
  }, [url, token, onSignOut]);

  // Alternating a trailing no-break space changes the text, so a repeated message is announced again.
  const announce = (msg) => setStatus((prev) => (prev === msg ? `${msg} ` : msg));

  async function addMilestone(e) {
    e.preventDefault();
    if (busy) return; // the button is never disabled, so keyboard focus stays on it (WCAG 2.4.3)
    if (!title.trim() || !dueDate) {
      (title.trim() ? dateRef : titleRef).current.focus();
      return announce('Give the milestone a name and a date.');
    }
    setBusy(true);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, dueDate }),
      });
      if (res.status === 401) return onSignOut();
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not add the milestone.');
      setMilestones((list) => [...list, data.milestone].sort(byDate));
      setTitle('');
      setDueDate('');
      titleRef.current.focus();
      announce(`Milestone added: ${data.milestone.title}.`);
    } catch (err) {
      announce(`Not added: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) {
    return (
      <main className="page">
        <p role="status">Loading the milestones…</p>
      </main>
    );
  }

  return (
    <main className="page">
      <div className="eyebrow">{isLead ? 'Project setup · team lead' : 'Project milestones'}</div>
      <h1 ref={headingRef} tabIndex={-1}>
        Milestones
      </h1>
      <p className="note">
        {isLead ? 'Break the project into several dated milestones. ' : ''}Every task belongs to one milestone.
      </p>
      {error && (
        <p role="alert" className="error">
          Error: {error}
        </p>
      )}
      {milestones && (
        <section className="card milestones" aria-labelledby="milestones-heading">
          <h2 id="milestones-heading" className="sr-only">
            Milestones in date order
          </h2>
          {milestones.length ? (
            <ol className="milestone-list">
              {milestones.map((m, i) => (
                <li key={m.id}>
                  <span className="milestone-n">Milestone {i + 1}</span>
                  <span className="milestone-title">{m.title}</span>
                  <span className="milestone-date">{dateText(m.dueDate)}</span>
                </li>
              ))}
            </ol>
          ) : (
            <p className="milestone-empty">No milestones yet.</p>
          )}
          {isLead && (
            <form className="add-strip" onSubmit={addMilestone}>
              <label>
                New milestone name
                <input ref={titleRef} value={title} maxLength={100} onChange={(e) => setTitle(e.target.value)} />
              </label>
              <label>
                New milestone date
                <input ref={dateRef} type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} />
              </label>
              <button type="submit" className="secondary" aria-disabled={busy || undefined}>
                <span aria-hidden="true">+ </span>Add milestone
              </button>
            </form>
          )}
        </section>
      )}
      <p role="status" className="note">
        {status}
      </p>
    </main>
  );
}
