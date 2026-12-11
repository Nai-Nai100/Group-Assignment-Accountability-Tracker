import { useCallback, useEffect, useRef, useState } from 'react';
import { dateText } from './Allocation.jsx';
import { downloadEvidence as downloadFile } from './TaskDetail.jsx';

const MAX_BYTES = 20 * 1024 * 1024; // owner decision, Issue #27
const timeText = (iso) =>
  new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });
const sizeText = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

// Frame D3 (US-07, RC-03, RC-09). Every team member uploads project files under a milestone and downloads any of
// them. Files go to the API only; the browser never talks to storage (SDD Figure 1). Files can't be deleted
// (owner decision, Issue #27).
export default function SharedFiles({ token, project, onSignOut }) {
  const [data, setData] = useState(null); // { milestones: [{ id, title, dueDate, files }] }
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [milestoneId, setMilestoneId] = useState('');
  const headingRef = useRef(null);
  const base = `/api/projects/${project.id}/files`;

  const loaded = Boolean(data || error);
  useEffect(() => {
    if (loaded) headingRef.current.focus();
  }, [loaded]);

  const load = useCallback(
    () =>
      fetch(base, { headers: { Authorization: `Bearer ${token}` } }).then(async (res) => {
        if (res.status === 401) return onSignOut();
        if (!res.ok) throw new Error('Could not load the shared files.');
        const next = await res.json();
        setData(next);
        setMilestoneId((id) => id || next.milestones[0]?.id || '');
      }),
    [base, token, onSignOut],
  );

  useEffect(() => {
    load().catch((err) => setError(err.message));
  }, [load]);

  // A repeated message gets a trailing no-break space, so it is announced again (WCAG 4.1.3).
  const announce = (msg) => setStatus((prev) => (prev === msg ? `${msg} ` : msg));

  async function upload(input) {
    const file = input.files[0];
    input.value = ''; // so choosing the same file again still fires a change
    if (!file) return;
    if (busy) return announce('Wait for the current upload to finish, then try again.');
    if (file.size > MAX_BYTES) return announce(`${file.name} not uploaded: the file is larger than 20 MB.`);
    if (!file.size) return announce(`${file.name} not uploaded: the file is empty.`);
    const milestone = data.milestones.find((m) => m.id === milestoneId);
    setBusy(true);
    announce(`Uploading ${file.name}…`);
    try {
      const res = await fetch(base, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/octet-stream',
          'X-File-Name': encodeURIComponent(file.name),
          'X-Milestone-Id': milestoneId,
        },
        body: file,
      });
      if (res.status === 401) return onSignOut();
      const reply = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(reply.error || 'Could not upload the file.');
      await load();
      announce(`${file.name} uploaded to ${milestone?.title || 'the milestone'}.`);
    } catch (err) {
      announce(`${file.name} not uploaded: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  async function download(f) {
    try {
      if (!(await downloadFile(`${base}/${f.id}/download`, token, f.name))) onSignOut();
    } catch (err) {
      announce(`${f.name}: ${err.message}`);
    }
  }

  if (!loaded) {
    return (
      <main className="page">
        <p role="status">Loading the shared files…</p>
      </main>
    );
  }

  const milestones = data?.milestones || [];

  return (
    <main className="page">
      <div className="eyebrow">Team</div>
      <h1 ref={headingRef} tabIndex={-1}>
        Shared files
      </h1>
      <p className="note">Files for the whole team, by milestone. Any file type, up to 20 MB. Files can&apos;t be deleted.</p>
      {error && (
        <p role="alert" className="error">
          Error: {error}
        </p>
      )}
      {data && !milestones.length && (
        <div className="card">
          <p>
            There are no milestones yet. Files are filed under a milestone, so the team lead adds{' '}
            <a href={`#/projects/${project.id}/milestones`}>milestones</a> first.
          </p>
        </div>
      )}
      {milestones.length > 0 && (
        <>
          <div className="card section file-upload">
            <label htmlFor="file-milestone">
              Milestone
              <select id="file-milestone" value={milestoneId} onChange={(e) => setMilestoneId(e.target.value)}>
                {milestones.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.title}
                  </option>
                ))}
              </select>
            </label>
            <label htmlFor="file-input">
              Upload file
              <input
                id="file-input"
                type="file"
                aria-describedby="file-upload-hint"
                onChange={(e) => upload(e.target)}
              />
            </label>
            <p className="hint" id="file-upload-hint">
              Choosing a file uploads it straight away to the milestone you picked.
            </p>
          </div>
          <p role="status" className="note">
            {status}
          </p>
          {milestones.map((m) => (
            <section key={m.id} className="card file-group" aria-labelledby={`files-${m.id}`}>
              <h2 id={`files-${m.id}`}>{m.title}</h2>
              <p className="hint">
                Due {dateText(m.dueDate)} · {m.files.length} file{m.files.length === 1 ? '' : 's'}
              </p>
              {m.files.length ? (
                <ul className="file-list" role="list">
                  {m.files.map((f) => (
                    <li key={f.id}>
                      <button type="button" className="file-link" onClick={() => download(f)}>
                        {f.name}
                        <span className="sr-only"> (download)</span>
                      </button>{' '}
                      <span className="hint">({sizeText(f.size)})</span>
                      <span className="hint file-meta">
                        Uploaded by {f.uploader.name} · {timeText(f.uploadedAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>No files for this milestone yet.</p>
              )}
            </section>
          ))}
        </>
      )}
    </main>
  );
}
