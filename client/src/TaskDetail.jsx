import { useCallback, useEffect, useRef, useState } from 'react';
import { dateText } from './Allocation.jsx';

// Task progress (US-04, RC-09): always a symbol and text, never colour alone. The symbols are hidden from
// assistive technology, which reads the text.
export const PROGRESS = {
  not_started: { sym: '○', label: 'Not started' },
  in_progress: { sym: '◐', label: 'In progress' },
  complete: { sym: '●', label: 'Complete' },
};

export function ProgressChip({ progress }) {
  const p = PROGRESS[progress] || PROGRESS.not_started;
  return (
    <span className={`chip progress-${progress}`}>
      <span aria-hidden="true">{p.sym} </span>
      {p.label}
    </span>
  );
}

const MAX_BYTES = 20 * 1024 * 1024;
const MAX_NOTE = 280;
const timeText = (iso) =>
  new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
// Downloads an evidence file through the API with the session token (RC-03); the browser never reads storage.
// Resolves false on 401 (the caller signs out) and throws on any other failure. Also used by Team progress (B9).
export async function downloadEvidence(fileUrl, token, name) {
  const res = await fetch(fileUrl, { headers: { Authorization: `Bearer ${token}` } });
  if (res.status === 401) return false;
  if (!res.ok) throw new Error('Could not download the file.');
  const href = URL.createObjectURL(await res.blob());
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(href), 1000); // some browsers start the download after click returns
  return true;
}

const evidenceLabel = (e) => (e.kind === 'link' ? e.url : e.name);

// Frames B7 Task detail and B8 Complete with evidence (US-04, RC-07). Every team member can open a task and see
// its evidence and activity; only the assigned member gets the status and evidence controls. The server enforces
// both (RC-02, RC-07): the controls are only presentation.
export default function TaskDetail({ token, project, taskId, onSignOut }) {
  const [task, setTask] = useState(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [kind, setKind] = useState('link');
  const [link, setLink] = useState('');
  const [file, setFile] = useState(null);
  const [note, setNote] = useState('');
  const [formError, setFormError] = useState('');
  const headingRef = useRef(null);
  const fileRef = useRef(null);
  const submitRef = useRef(null);
  const url = `/api/projects/${project.id}/tasks/${encodeURIComponent(taskId)}`;
  const auth = { Authorization: `Bearer ${token}` };

  const loaded = Boolean(task || error);
  useEffect(() => {
    if (loaded) headingRef.current.focus();
  }, [loaded]);

  const load = useCallback(
    () =>
      fetch(url, { headers: { Authorization: `Bearer ${token}` } }).then(async (res) => {
        if (res.status === 401) return onSignOut();
        if (res.status === 404) throw new Error('Task not found. It may not exist, or it may not be assigned yet.');
        if (!res.ok) throw new Error('Could not load the task.');
        setTask((await res.json()).task);
      }),
    [url, token, onSignOut],
  );

  useEffect(() => {
    load().catch((err) => setError(err.message));
  }, [load]);

  // Alternating a trailing no-break space changes the text, so a repeated message is announced again.
  const announce = (msg) => setStatus((prev) => (prev === msg ? `${msg}\u00a0` : msg));

  // Sends one request and reloads the task. Returns true on success. Buttons are never disabled, so focus stays.
  async function send(path, init, failMsg) {
    const res = await fetch(`${url}${path}`, { ...init, headers: { ...auth, ...init.headers } });
    if (res.status === 401) {
      onSignOut();
      return false;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || failMsg);
    await load();
    return true;
  }

  async function changeStatus(progress) {
    if (busy) return;
    if (progress === task.progress) return announce(`Status is already ${PROGRESS[progress].label}.`);
    setBusy(true);
    try {
      const ok = await send(
        '/status',
        { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ progress }) },
        'Could not change the status.',
      );
      if (ok) announce(`Status changed to ${PROGRESS[progress].label}.`);
    } catch (err) {
      announce(`Status not changed: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  // B8: attach a link or a file with a short note, and optionally mark the task complete in the same step.
  // A repeated error gets a trailing no-break space, so the alert is announced again (WCAG 4.1.3).
  const showError = (msg) => setFormError((prev) => (prev === msg ? `${msg}\u00a0` : msg));

  async function attach(complete) {
    if (busy) return;
    let init;
    if (kind === 'link') {
      const value = link.trim();
      if (!value) return showError('Enter a link to attach.');
      if (!/^https?:\/\/\S+$/i.test(value)) return showError('Enter a full link starting with https://');
      init = { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ link: value, note }) };
    } else {
      if (!file) return showError('Choose a file to attach.');
      if (file.size > MAX_BYTES) return showError('The file is larger than 20 MB.');
      if (!file.size) return showError('The file is empty.');
      init = {
        method: 'POST',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name),
          'X-Note': encodeURIComponent(note),
        },
        body: file,
      };
    }
    setBusy(true);
    try {
      if (!(await send('/evidence', init, 'Could not attach the evidence.'))) return;
      setFormError('');
      setLink('');
      setFile(null);
      setNote('');
      if (fileRef.current) fileRef.current.value = '';
      if (complete && task.progress !== 'complete') {
        const ok = await send(
          '/status',
          { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ progress: 'complete' }) },
          'Could not mark the task complete.',
        );
        if (ok) {
          // Attach and mark complete is gone now, so focus moves to Attach evidence (WCAG 2.4.3).
          setTimeout(() => submitRef.current?.focus());
          return announce('Evidence attached and task marked complete.');
        }
      }
      announce('Evidence attached.');
    } catch (err) {
      showError(`Not attached: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  // Evidence files download through the API with the session token (RC-03); the browser never reads storage.
  async function download(e) {
    try {
      if (!(await downloadEvidence(`${url}/evidence/${e.id}/file`, token, e.name))) onSignOut();
    } catch (err) {
      announce(err.message);
    }
  }

  const back = (
    <p>
      <a href={`#/projects/${project.id}/tasks`}>
        <span aria-hidden="true">← </span>My tasks
      </a>
    </p>
  );

  if (!loaded) {
    return (
      <main className="page">
        <p role="status">Loading the task…</p>
      </main>
    );
  }
  if (error) {
    return (
      <main className="page">
        {back}
        <h1 ref={headingRef} tabIndex={-1}>
          Task unavailable
        </h1>
        <p role="alert" className="error">
          Error: {error}
        </p>
      </main>
    );
  }

  const evidence = task.updates.filter((u) => u.evidence);
  const activity = [...task.updates].reverse();

  return (
    <main className="page task-detail">
      {back}
      <div className="my-task-head">
        <div>
          <div className="eyebrow">Task</div>
          <h1 ref={headingRef} tabIndex={-1} aria-describedby="task-progress">
            {task.objective || 'Task'}
          </h1>
        </div>
        <span id="task-progress">
          <ProgressChip progress={task.progress} />
        </span>
      </div>

      <section className="card" aria-label="Task details">
        <dl className="task-facts">
          <div>
            <dt>Assigned to</dt>
            <dd>{task.assignee.name}</dd>
          </div>
          <div>
            <dt>Milestone</dt>
            <dd>{task.milestone.title}</dd>
          </div>
          <div>
            <dt>Due</dt>
            <dd>{dateText(task.milestone.dueDate)}</dd>
          </div>
        </dl>
        <p className="reason">
          <strong>Allocation reason:</strong> {task.reason}
        </p>
      </section>

      {task.canEdit ? (
        <section className="card section" aria-labelledby="status-heading">
          <h2 id="status-heading">Status</h2>
          <div role="group" aria-labelledby="status-heading" className="status-buttons">
            {Object.entries(PROGRESS).map(([key, p]) => (
              <button
                key={key}
                type="button"
                className="secondary"
                aria-pressed={task.progress === key}
                aria-disabled={busy || undefined}
                onClick={() => changeStatus(key)}
              >
                <span aria-hidden="true">{p.sym} </span>
                {p.label}
              </button>
            ))}
          </div>
        </section>
      ) : (
        <p className="note">Only {task.assignee.name} can update this task&apos;s status and evidence.</p>
      )}

      <section className="card section" aria-labelledby="evidence-heading">
        <h2 id="evidence-heading">Evidence</h2>
        {evidence.length ? (
          <ul className="evidence-list" role="list">
            {evidence.map((e) => (
              <li key={e.id}>
                <span className="chip">{e.evidence.kind === 'link' ? 'Link' : 'File'}</span>{' '}
                {e.evidence.kind === 'link' ? (
                  <a href={e.evidence.url} target="_blank" rel="noopener noreferrer">
                    {e.evidence.url}
                    <span className="sr-only"> (opens in a new tab)</span>
                  </a>
                ) : (
                  <button type="button" className="file-link" onClick={() => download({ id: e.id, name: e.evidence.name })}>
                    {e.evidence.name}
                    <span className="sr-only"> (download)</span>
                  </button>
                )}
                {e.note && <p className="evidence-note">{e.note}</p>}
                <span className="hint">
                  {e.author.name} · {timeText(e.createdAt)}
                  {/* A changed note is never silent (owner decision, Issue #24). */}
                  {e.editedAt && ` · note edited ${timeText(e.editedAt)}`}
                </span>
              </li>
            ))}
          </ul>
        ) : (
          <p>No evidence attached yet.</p>
        )}

        {task.canEdit && (
          <form
            className="evidence-form"
            noValidate
            onSubmit={(e) => {
              e.preventDefault();
              attach(false);
            }}
          >
            <fieldset>
              <legend>Evidence type</legend>
              <div className="evidence-kind">
                {['link', 'file'].map((k) => (
                  <label key={k} className="radio">
                    <input
                      type="radio"
                      name="evidence-kind"
                      value={k}
                      checked={kind === k}
                      onChange={() => {
                        setKind(k);
                        setFormError('');
                      }}
                    />{' '}
                    {k === 'link' ? 'Link' : 'File'}
                  </label>
                ))}
              </div>
            </fieldset>
            {kind === 'link' ? (
              <label htmlFor="evidence-link">
                Link URL
                <input
                  id="evidence-link"
                  type="url"
                  placeholder="https://…"
                  value={link}
                  aria-invalid={formError ? true : undefined}
                  aria-describedby={formError ? 'evidence-error' : undefined}
                  onChange={(e) => setLink(e.target.value)}
                />
              </label>
            ) : (
              <label htmlFor="evidence-file">
                File, up to 20 MB
                <input
                  id="evidence-file"
                  ref={fileRef}
                  type="file"
                  aria-invalid={formError ? true : undefined}
                  aria-describedby={formError ? 'evidence-error' : undefined}
                  onChange={(e) => setFile(e.target.files[0] || null)}
                />
              </label>
            )}
            <label htmlFor="evidence-note">
              Short note (optional)
              <textarea
                id="evidence-note"
                rows={2}
                maxLength={MAX_NOTE}
                placeholder="What does this show?"
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            {formError && (
              <p role="alert" className="error" id="evidence-error">
                {formError}
              </p>
            )}
            <div className="actions">
              <button ref={submitRef} type="submit" aria-disabled={busy || undefined}>
                Attach evidence
              </button>
              {task.progress !== 'complete' && (
                <button type="button" className="secondary" aria-disabled={busy || undefined} onClick={() => attach(true)}>
                  Attach and mark complete
                </button>
              )}
            </div>
          </form>
        )}
      </section>

      <section className="card section" aria-labelledby="activity-heading">
        <h2 id="activity-heading">Activity</h2>
        {activity.length ? (
          <ol className="activity-list" role="list">
            {activity.map((u) => (
              <li key={u.id}>
                <span>
                  {u.evidence
                    ? `Attached evidence: ${evidenceLabel(u.evidence)}`
                    : `Status changed to ${PROGRESS[u.progress]?.label || u.progress}`}
                </span>
                <span className="hint">
                  {u.author.name} · {timeText(u.createdAt)}
                </span>
              </li>
            ))}
          </ol>
        ) : (
          <p>No activity yet.</p>
        )}
      </section>

      <p role="status" className="note">
        {status}
      </p>
    </main>
  );
}
