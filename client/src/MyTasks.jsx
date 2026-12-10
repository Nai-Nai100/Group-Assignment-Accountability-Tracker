import { useEffect, useRef, useState } from 'react';
import { dateText } from './Allocation.jsx';
import { ProgressChip } from './TaskDetail.jsx';

// Frames B6 and D5 (US-03, RC-05, RC-06). The signed-in member's own tasks on this project, each with its
// milestone, due date and allocation reason. The server returns tasks only once the lead has accepted the
// allocation, so before that the D5 message shows.
export default function MyTasks({ token, project, userName, onSignOut }) {
  const [data, setData] = useState(null); // { accepted, tasks }
  const [error, setError] = useState('');
  const headingRef = useRef(null);
  const loaded = Boolean(data || error);

  useEffect(() => {
    if (loaded) headingRef.current.focus();
  }, [loaded]);

  useEffect(() => {
    fetch(`/api/projects/${project.id}/tasks/mine`, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (res) => {
        if (res.status === 401) return onSignOut();
        if (!res.ok) throw new Error('Could not load your tasks.');
        setData(await res.json());
      })
      .catch((err) => setError(err.message));
  }, [project.id, token, onSignOut]);

  if (!loaded) {
    return (
      <main className="page">
        <p role="status">Loading your tasks…</p>
      </main>
    );
  }

  return (
    <main className="page">
      <div className="eyebrow">{project.name} · {userName}</div>
      <h1 ref={headingRef} tabIndex={-1}>
        My tasks
      </h1>
      {error && (
        <p role="alert" className="error">
          Error: {error}
        </p>
      )}
      {data && !data.tasks.length && (
        <div className="card">
          <p>
            {data.accepted
              ? 'You have no tasks in this allocation.'
              : 'No tasks yet. Your team lead is setting up the allocation — tasks appear here once it has been accepted.'}
          </p>
        </div>
      )}
      {data?.tasks.length > 0 && (
        <ul className="my-tasks" role="list">
          {data.tasks.map((t) => (
            <li key={t.id} className="card my-task">
              <div className="my-task-head">
                <h2>{t.objective || 'Task'}</h2>
                {/* RC-09: status by symbol and text, not colour. */}
                <ProgressChip progress={t.progress} />
              </div>
              <p className="task-due">
                <span>
                  <strong>Milestone:</strong> {t.milestone.title}
                </span>
                <span>
                  <strong>Due:</strong> {dateText(t.milestone.dueDate)}
                </span>
              </p>
              <p className="reason">
                <strong>Allocation reason:</strong> {t.reason}
              </p>
              <p>
                <a href={`#/projects/${project.id}/tasks/${t.id}`} aria-label={`Open task: ${t.objective || 'Task'}`}>
                  Open task
                </a>
              </p>
            </li>
          ))}
        </ul>
      )}
    </main>
  );
}
