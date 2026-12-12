import { useCallback, useEffect, useRef, useState } from 'react';
import Refused from './Refused.jsx';

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
export const dateText = (iso) => {
  const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
  return `${d} ${MONTHS[m - 1]} ${y}`;
};

// Frames A9, A10, A11 (US-11, RC-05, RC-06, DD-03). The team lead reviews the proposed tasks with their reasons,
// reassigns any of them, then accepts. Nothing is assigned until then. Lead-only: the server answers a member
// with 403, which shows the D6 refusal (RC-02).
export default function Allocation({ token, project, onSignOut }) {
  const [data, setData] = useState(null); // { status: 'none' | 'proposed' | 'accepted', members, tasks }
  const [refused, setRefused] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const headingRef = useRef(null);
  const url = `/api/projects/${project.id}/allocation`;

  const [choice, setChoice] = useState({}); // task id → member picked in its select, sent only by its button

  // Focus the heading on load and whenever the state changes: Propose and Accept remove the focused button
  // (WCAG 2.4.3). The heading is described by the state card, so the new state is read out.
  const loaded = Boolean(data || error);
  const state = data?.status;
  useEffect(() => {
    if (loaded) headingRef.current.focus();
  }, [loaded, state]);

  const load = useCallback(
    () =>
      fetch(url, { headers: { Authorization: `Bearer ${token}` } }).then(async (res) => {
        if (res.status === 401) return onSignOut();
        if (res.status === 403) return setRefused(true);
        if (!res.ok) throw new Error('Could not load the proposed allocation.');
        setData(await res.json());
      }),
    [url, token, onSignOut],
  );

  useEffect(() => {
    load().catch((err) => setError(err.message));
  }, [load]);

  // Alternating a trailing no-break space changes the text, so a repeated message is announced again.
  const announce = (msg) => setStatus((prev) => (prev === msg ? `${msg} ` : msg));

  // Sends one request; on success runs `then` with the reply. The buttons are never disabled, so focus stays.
  async function send(method, path, body, then, failMsg) {
    if (busy) return;
    setBusy(true);
    try {
      const res = await fetch(`${url}${path}`, {
        method,
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: body && JSON.stringify(body),
      });
      if (res.status === 401) return onSignOut();
      if (res.status === 403) return setRefused(true);
      const reply = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(reply.error || failMsg);
      await then(reply);
    } catch (err) {
      announce(`${failMsg} ${err.message === failMsg ? '' : err.message}`.trim());
    } finally {
      setBusy(false);
    }
  }

  const nameOf = (id) => data.members.find((m) => m.id === id)?.name || 'a member';

  const propose = () =>
    send('POST', '', undefined, async () => {
      await load();
      announce('Allocation proposed. Review each task, then accept.');
    }, 'Could not propose an allocation.');

  // Arrow keys on a closed select fire `change` per option in some browsers, so picking a member only updates
  // the select; its Reassign button sends the change (WCAG 2.1.1, 3.2.2).
  const reassign = (task, assigneeId) =>
    send('PATCH', `/tasks/${task.id}`, { assigneeId }, ({ task: updated }) => {
      setData((d) => ({ ...d, tasks: d.tasks.map((t) => (t.id === updated.id ? { ...t, ...updated } : t)) }));
      setChoice(({ [task.id]: _, ...rest }) => rest);
      announce(`Reassigned to ${nameOf(assigneeId)}. Not final until you accept.`);
    }, 'Not reassigned.');

  const accept = () =>
    send('POST', '/accept', undefined, () => {
      setData((d) => ({ ...d, status: 'accepted', tasks: d.tasks.map((t) => ({ ...t, status: 'active' })) }));
      announce('Allocation accepted. Tasks are now assigned.');
    }, 'Not accepted.');

  if (refused) return <Refused title="Proposed allocation" project={project} />;
  if (!loaded) {
    return (
      <main className="page">
        <p role="status">Loading the proposed allocation…</p>
      </main>
    );
  }

  const accepted = data?.status === 'accepted';
  const tasks = data?.tasks || [];
  const workload = data ? data.members.map((m) => ({ ...m, n: tasks.filter((t) => t.assigneeId === m.id).length })) : [];

  return (
    <main className="page">
      <div className="eyebrow">Project setup · Step 4</div>
      <h1 ref={headingRef} tabIndex={-1} aria-describedby={data ? 'allocation-state' : undefined}>
        Proposed allocation
      </h1>
      {error && (
        <p role="alert" className="error">
          Error: {error}
        </p>
      )}
      {data && (
        <>
          {/* RC-06, RC-09: the state is given by symbol and text (and a dashed border for a proposal), not colour. */}
          {data.status === 'none' ? (
            <div className="card objectives-state" id="allocation-state">
              <span>
                No allocation has been proposed yet. It uses the accepted{' '}
                <a href={`#/projects/${project.id}/objectives`}>learning objectives</a>, every member's skill profile and
                the next <a href={`#/projects/${project.id}/milestones`}>milestone</a>.
              </span>
              <div className="actions">
                <button type="button" aria-disabled={busy || undefined} onClick={propose}>
                  Propose allocation
                </button>
              </div>
            </div>
          ) : accepted ? (
            <div className="card objectives-state accepted" id="allocation-state">
              <span className="state-tag">
                <span aria-hidden="true">● </span>Allocation accepted
              </span>
              <span>These tasks are now assigned to team members. They can't be reassigned here.</span>
            </div>
          ) : (
            <div className="card objectives-state draft" id="allocation-state">
              <span className="state-tag">
                <span aria-hidden="true">◌ </span>Proposal · not yet assigned
              </span>
              <span>
                Each task balances a member's strengths against the skills they want to practice. Reassign any task,
                then accept. Until you accept, nothing here is a real assignment and team members see no tasks.
              </span>
            </div>
          )}

          {tasks.length > 0 && (
            <>
              <p className="workload">
                <span>Tasks per member:</span>
                {workload.map((m) => (
                  <span key={m.id} className="chip">
                    {m.name}: {m.n} task{m.n === 1 ? '' : 's'}
                  </span>
                ))}
              </p>
              <section className="card objectives" aria-labelledby="allocation-heading">
                <h2 id="allocation-heading" className="sr-only">
                  {accepted ? 'Accepted' : 'Proposed'} tasks ({tasks.length})
                </h2>
                <ol className="allocation-list" role="list">
                  {tasks.map((t, i) => (
                    <li key={t.id} className={t.reassigned ? 'reassigned' : undefined}>
                      <div className="allocation-task">
                        <span className="objective-n">Task {i + 1}</span>
                        <span className="task-objective" id={`objective-${t.id}`}>
                          {t.objective}
                        </span>
                        <span className="task-due">
                          {t.milestone.title} · due {dateText(t.milestone.dueDate)}
                        </span>
                      </div>
                      <div className="allocation-assignee">
                        {accepted ? (
                          <span>Assigned to {nameOf(t.assigneeId)}</span>
                        ) : (
                          <>
                            <label htmlFor={`assignee-${t.id}`}>Assigned member for task {i + 1}</label>
                            <select
                              id={`assignee-${t.id}`}
                              aria-describedby={`objective-${t.id}`}
                              value={choice[t.id] ?? t.assigneeId}
                              onChange={(e) => {
                                // Read the value now: React may run the updater later, after it has put the
                                // select back to its old value, and the pick would be lost (Issue #75).
                                const picked = e.target.value;
                                setChoice((c) => ({ ...c, [t.id]: picked }));
                              }}
                            >
                              {data.members.map((m) => (
                                <option key={m.id} value={m.id}>
                                  {m.name}
                                </option>
                              ))}
                            </select>
                            <button
                              type="button"
                              className="secondary"
                              aria-disabled={busy || undefined}
                              onClick={() => {
                                const picked = choice[t.id];
                                if (!picked || picked === t.assigneeId) return announce(`Choose another member for task ${i + 1} first.`);
                                reassign(t, picked);
                              }}
                            >
                              Reassign task {i + 1}
                            </button>
                          </>
                        )}
                        {t.reassigned && (
                          <span className="chip">
                            <span aria-hidden="true">↻ </span>Reassigned by you
                          </span>
                        )}
                      </div>
                      <p className="reason">
                        <strong>Reason:</strong> {t.reason}
                      </p>
                    </li>
                  ))}
                </ol>
              </section>
              {!accepted && (
                <div className="actions">
                  <button type="button" aria-disabled={busy || undefined} aria-describedby="accept-hint" onClick={accept}>
                    Accept allocation
                  </button>
                  <span className="hint" id="accept-hint">
                    Assigns {tasks.length} task{tasks.length === 1 ? '' : 's'} across {data.members.length} team member
                    {data.members.length === 1 ? '' : 's'}. You can't reassign after accepting.
                  </span>
                </div>
              )}
            </>
          )}
        </>
      )}
      <p role="status" className="note">
        {status}
      </p>
    </main>
  );
}
