import { useEffect, useRef, useState } from 'react';
import { dateText } from './Allocation.jsx';
import { ProgressChip, downloadEvidence } from './TaskDetail.jsx';

// Frame B9 (US-13, RC-03, RC-05, RC-09). Every member's tasks on this project, one table per milestone, with
// each task's status, evidence and allocation reason. Every team member can read it; nothing here is editable
// and nothing scores or ranks members (SDD Section 2.3).
export default function TeamProgress({ token, project, onSignOut }) {
  const [data, setData] = useState(null); // { accepted, milestones: [{ id, title, dueDate, tasks }] }
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const headingRef = useRef(null);
  const loaded = Boolean(data || error);
  const base = `/api/projects/${project.id}/tasks`;

  useEffect(() => {
    if (loaded) headingRef.current.focus();
  }, [loaded]);

  useEffect(() => {
    fetch(base, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (res) => {
        if (res.status === 401) return onSignOut();
        if (!res.ok) throw new Error('Could not load team progress.');
        setData(await res.json());
      })
      .catch((err) => setError(err.message));
  }, [base, token, onSignOut]);

  // Alternating a trailing no-break space changes the text, so a repeated message is announced again.
  const announce = (msg) => setStatus((prev) => (prev === msg ? `${msg} ` : msg));

  async function download(task, e) {
    try {
      if (!(await downloadEvidence(`${base}/${task.id}/evidence/${e.id}/file`, token, e.name))) onSignOut();
    } catch (err) {
      announce(err.message);
    }
  }

  if (!loaded) {
    return (
      <main className="page">
        <p role="status">Loading team progress…</p>
      </main>
    );
  }

  return (
    <main className="page">
      <div className="eyebrow">{project.role === 'lead' ? 'Team lead view' : 'Read-only view'}</div>
      <h1 ref={headingRef} tabIndex={-1}>
        Team progress
      </h1>
      <p className="note">Every team member&apos;s tasks by milestone, with the evidence each submitted.</p>
      {error && (
        <p role="alert" className="error">
          Error: {error}
        </p>
      )}
      {data && !data.milestones.length && (
        <div className="card">
          <p>No tasks yet. Tasks appear here once the team lead accepts the allocation.</p>
        </div>
      )}
      {data?.milestones.map((m) => {
        const done = m.tasks.filter((t) => t.progress === 'complete').length;
        return (
          <section key={m.id} className="card progress-group">
            <h2 id={`ms-${m.id}`}>{m.title}</h2>
            <p className="hint">
              Due {dateText(m.dueDate)} · {done} of {m.tasks.length} complete
            </p>
            {/* Focusable so keyboard users can scroll a table wider than the screen (WCAG 2.1.1). */}
            <div className="table-scroll" tabIndex={0} role="group" aria-labelledby={`ms-${m.id}`}>
              <table className="progress-table">
                <caption className="sr-only">
                  Tasks for {m.title}, due {dateText(m.dueDate)}: {done} of {m.tasks.length} complete
                </caption>
                <thead>
                  <tr>
                    <th scope="col">Task</th>
                    <th scope="col">Member</th>
                    <th scope="col">Status</th>
                    <th scope="col">Evidence</th>
                    <th scope="col">Allocation reason</th>
                  </tr>
                </thead>
                <tbody>
                  {m.tasks.map((t) => (
                    <tr key={t.id}>
                      <th scope="row">
                        <a href={`#/projects/${project.id}/tasks/${t.id}`}>{t.objective || 'Task'}</a>
                      </th>
                      <td>{t.assignee.name}</td>
                      <td>
                        <ProgressChip progress={t.progress} />
                      </td>
                      <td>
                        {t.evidence.length ? (
                          <ul className="evidence-links" role="list">
                            {t.evidence.map((e) => (
                              <li key={e.id}>
                                {e.kind === 'link' ? (
                                  <a href={e.url} target="_blank" rel="noopener noreferrer">
                                    {e.url}
                                    <span className="sr-only"> (opens in a new tab)</span>
                                  </a>
                                ) : (
                                  <button type="button" className="file-link" onClick={() => download(t, e)}>
                                    {e.name}
                                    <span className="sr-only"> (download)</span>
                                  </button>
                                )}
                              </li>
                            ))}
                          </ul>
                        ) : (
                          'No evidence yet'
                        )}
                      </td>
                      <td>{t.reason}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        );
      })}
      <p role="status" className="note">
        {status}
      </p>
    </main>
  );
}
