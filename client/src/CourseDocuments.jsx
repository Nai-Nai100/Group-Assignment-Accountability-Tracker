import { useEffect, useRef, useState } from 'react';
import Refused from './Refused.jsx';

export const MAX_BYTES = 20 * 1024 * 1024; // OQ-05 decision, Issue #17
const MAX_NOTE = 2000;
const WAIT = 'Wait for the current upload or extraction to finish, then try again.';
const TYPES = { pdf: 'application/pdf', txt: 'text/plain' };

const SLOTS = [
  { kind: 'assignment', n: 1, title: 'Assignment prompt', desc: 'The brief for this project: deliverables, scope and due dates.' },
  { kind: 'syllabus', n: 2, title: 'Course syllabus', desc: "Used to extract the course's learning objectives." },
];

const sizeText = (bytes) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1048576).toFixed(1)} MB`);

// A browser may leave file.type empty, so fall back to the extension.
function fileType(file) {
  if (Object.values(TYPES).includes(file.type)) return file.type;
  return TYPES[file.name.split('.').pop().toLowerCase()] || '';
}

// Frame A6b (US-09, RC-08). Lead-only: members see the D6 refusal; the server refuses their uploads too (RC-02).
// Files go to the API only; the browser never talks to file storage (SDD Figure 1).
export default function CourseDocuments({ token, project, onSignOut }) {
  const [docs, setDocs] = useState(null);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState('');
  const [savedNote, setSavedNote] = useState('');
  const [drafts, setDrafts] = useState([]);
  const headingRef = useRef(null);
  const draftsRef = useRef(null);
  const extractRef = useRef(null);
  const base = `/api/projects/${project.id}/documents`;
  const objectivesUrl = `/api/projects/${project.id}/objectives`;
  const isLead = project.role === 'lead';

  const loaded = Boolean(docs || error);
  useEffect(() => {
    if (loaded) headingRef.current.focus();
  }, [loaded]);

  useEffect(() => {
    if (!isLead) return;
    const get = (url) =>
      fetch(url, { headers: { Authorization: `Bearer ${token}` } }).then(async (res) => {
        if (res.status === 401) return null;
        if (!res.ok) throw new Error('Could not load the course documents.');
        return res.json();
      });
    // A failed objectives load only hides earlier drafts; the upload screen still works.
    Promise.all([get(base), get(objectivesUrl).catch(() => ({ objectives: [] }))])
      .then(([data, objs]) => {
        if (!data || !objs) return onSignOut();
        setDocs(data.documents);
        setNote(data.profNote || '');
        setSavedNote(data.profNote || '');
        setDrafts(objs.objectives.filter((o) => o.status === 'draft'));
      })
      .catch((err) => setError(err.message));
  }, [base, objectivesUrl, token, onSignOut, isLead]);

  // Alternating a trailing no-break space changes the text, so a repeated message is announced again.
  const announce = (msg) => setStatus((prev) => (prev === msg ? `${msg} ` : msg));

  async function send(path, body, headers) {
    const res = await fetch(`${base}/${path}`, { method: 'PUT', headers: { Authorization: `Bearer ${token}`, ...headers }, body });
    if (res.status === 401) {
      onSignOut();
      return null;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not save.');
    return data;
  }

  async function upload(slot, input) {
    const file = input.files[0];
    input.value = ''; // so choosing the same file again still fires a change
    if (!file) return;
    if (busy) return announce(WAIT);
    const type = fileType(file);
    if (!type) return announce(`${slot.title} not uploaded: choose a PDF or plain text (.txt) file.`);
    if (file.size > MAX_BYTES) return announce(`${slot.title} not uploaded: the file is larger than 20 MB.`);
    if (!file.size) return announce(`${slot.title} not uploaded: the file is empty.`);
    setBusy(slot.kind);
    announce(`Uploading ${file.name}…`);
    try {
      const data = await send(slot.kind, file, { 'Content-Type': type, 'X-File-Name': encodeURIComponent(file.name) });
      if (!data) return;
      setDocs((list) => [...list.filter((d) => d.kind !== slot.kind), data.document]);
      announce(`${slot.title} uploaded: ${data.document.name}.`);
    } catch (err) {
      announce(`${slot.title} not uploaded: ${err.message}`);
    } finally {
      setBusy('');
    }
  }

  // Delete an uploaded document (lead only, Issue #69). Extracted objectives are left as they are.
  async function remove(slot, doc) {
    if (busy) return announce(WAIT);
    setBusy(slot.kind);
    try {
      const res = await fetch(`${base}/${slot.kind}`, { method: 'DELETE', headers: { Authorization: `Bearer ${token}` } });
      if (res.status === 401) return onSignOut();
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not remove the file.');
      setDocs((list) => list.filter((d) => d.kind !== slot.kind));
      announce(`${slot.title} removed: ${doc.name}.`);
      // The X button is gone, so focus moves to the slot's file picker (WCAG 2.4.3), after the re-render so its
      // label and description already say the file is gone.
      setTimeout(() => document.getElementById(`${slot.kind}-file`)?.focus());
    } catch (err) {
      announce(`${slot.title} not removed: ${err.message}`);
    } finally {
      setBusy('');
    }
  }

  async function saveNote(e) {
    e.preventDefault();
    if (busy) return announce(WAIT);
    setBusy('notes');
    try {
      const data = await send('notes', JSON.stringify({ text: note }), { 'Content-Type': 'application/json' });
      if (data) {
        setSavedNote(data.profNote);
        announce('Notes saved.');
      }
    } catch (err) {
      announce(`Notes not saved: ${err.message}`);
    } finally {
      setBusy('');
    }
  }

  // Extraction reads the saved notes on the server, so unsaved notes are saved first (US-09, RC-04).
  async function extract() {
    if (busy) return announce(WAIT);
    if (docs.length < 2) return announce(`Upload both documents to continue (${docs.length} of 2).`);
    setBusy('extract');
    try {
      if (note.trim() !== savedNote) {
        announce('Saving your notes first…');
        const saved = await send('notes', JSON.stringify({ text: note }), { 'Content-Type': 'application/json' });
        if (!saved) return;
        setSavedNote(saved.profNote);
      }
      announce('Extracting learning objectives. This can take up to a minute…');
      const res = await fetch(`${objectivesUrl}/extract`, { method: 'POST', headers: { Authorization: `Bearer ${token}` } });
      if (res.status === 401) return onSignOut();
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not extract learning objectives.');
      setDrafts(data.objectives);
      const n = data.objectives.length;
      announce(`${n} draft learning objective${n === 1 ? '' : 's'} extracted. Review them before they are used.`);
      // Only take focus if the user is still on the button: the wait can be long and they may have moved on.
      const stayed = [extractRef.current, document.body, null].includes(document.activeElement);
      if (stayed) setTimeout(() => draftsRef.current?.focus());
    } catch (err) {
      announce(`Not extracted: ${err.message}`);
    } finally {
      setBusy('');
    }
  }

  if (!isLead) return <Refused title="Upload course documents" project={project} />;
  if (!loaded) {
    return (
      <main className="page">
        <p role="status">Loading the course documents…</p>
      </main>
    );
  }

  const uploaded = docs ? docs.length : 0;

  return (
    <main className="page">
      <div className="eyebrow">Project setup · Step 1</div>
      <h1 ref={headingRef} tabIndex={-1}>
        Upload course documents
      </h1>
      <p className="note">
        Add the assignment prompt and the course syllabus. Learning objectives are extracted from the syllabus as a draft
        for you to review.
      </p>
      {error && (
        <p role="alert" className="error">
          Error: {error}
        </p>
      )}
      {docs && (
        <>
          <div className="doc-slots">
            {SLOTS.map((slot) => {
              const doc = docs.find((d) => d.kind === slot.kind);
              return (
                <section key={slot.kind} className="card doc-slot" aria-labelledby={`${slot.kind}-heading`}>
                  <div>
                    <div className="eyebrow">Document {slot.n} of 2</div>
                    <h2 id={`${slot.kind}-heading`}>{slot.title}</h2>
                    <p className="hint">{slot.desc}</p>
                  </div>
                  <div className="doc-row">
                    <p className="doc-state" id={`${slot.kind}-state`}>
                      {doc ? (
                        <>
                          <span aria-hidden="true">● </span>Uploaded: <strong>{doc.name}</strong> ({sizeText(doc.size)})
                        </>
                      ) : (
                        <>
                          <span aria-hidden="true">○ </span>No file uploaded · PDF or plain text, up to 20 MB
                        </>
                      )}
                    </p>
                    {/* Outside doc-state, which describes the file input, so its name isn't read twice. */}
                    {doc && (
                      <button
                        type="button"
                        className="secondary remove-doc"
                        aria-label={`Remove the ${slot.title.toLowerCase()}`}
                        title={`Remove the ${slot.title.toLowerCase()}`}
                        aria-disabled={Boolean(busy) || undefined}
                        onClick={() => remove(slot, doc)}
                      >
                        <span aria-hidden="true">✕</span>
                      </button>
                    )}
                  </div>
                  <div className="file-pick">
                    <label htmlFor={`${slot.kind}-file`}>{doc ? `Replace the ${slot.title.toLowerCase()}` : `Choose the ${slot.title.toLowerCase()} file`}</label>
                    <input
                      id={`${slot.kind}-file`}
                      type="file"
                      accept=".pdf,.txt,application/pdf,text/plain"
                      // The real state (the native control always says "no file chosen") and the RC-08 disclosure,
                      // so keyboard and screen-reader users hear it before they upload.
                      aria-describedby={`${slot.kind}-state ai-disclosure`}
                      onChange={(e) => upload(slot, e.target)}
                    />
                  </div>
                </section>
              );
            })}
          </div>
          <p role="status" className="note">
            {status}
          </p>

          <form className="card section prof-note" onSubmit={saveNote}>
            <label htmlFor="prof-note">
              <span className="eyebrow">Optional</span>
              <span className="prof-note-title">Notes from your professor</span>
            </label>
            <p className="hint" id="prof-note-hint">
              Anything special your instructor said that isn&apos;t in the documents. The AI reads this together with the
              documents when it extracts learning objectives.
            </p>
            <textarea
              id="prof-note"
              rows={4}
              maxLength={MAX_NOTE}
              aria-describedby="prof-note-hint"
              placeholder="e.g. Professor said every member must write at least one API route and present part of the demo."
              value={note}
              onChange={(e) => setNote(e.target.value)}
            />
            <div>
              <button type="submit" className="secondary">
                Save notes
              </button>
            </div>
          </form>

          {/* RC-08: shown before any upload, directly above the extract button (frame A6b). */}
          <p className="disclosure" id="ai-disclosure">
            The text of uploaded documents and your professor&apos;s notes is sent to Google&apos;s Gemini API to extract
            learning objectives. On the free tier, Google may use it to improve its services. This app shows it only to
            your team and uses it for nothing else.
          </p>
          <div className="actions extract">
            {/* aria-disabled, not disabled: it stays focusable so its disclosure and hint are announced; extract()
                ignores the press and says why while it is unavailable. */}
            <button
              ref={extractRef}
              type="button"
              aria-disabled={uploaded < 2 || Boolean(busy) || undefined}
              aria-describedby="ai-disclosure extract-hint"
              onClick={extract}
            >
              {busy === 'extract'
                ? 'Extracting learning objectives…'
                : drafts.length
                  ? 'Re-extract learning objectives'
                  : 'Extract learning objectives'}
            </button>
            <span className="hint" id="extract-hint">
              {uploaded < 2
                ? `Upload both documents to continue (${uploaded} of 2).`
                : drafts.length
                  ? 'Re-extracting replaces the current draft.'
                  : "You'll review the extracted list before anything is used."}
            </span>
          </div>

          {drafts.length > 0 && (
            <section className="card section drafts" aria-labelledby="drafts-heading">
              {/* When focus lands here after extraction, the count and the draft notice are read with it, since a
                  status message can be cut off by the focus move (WCAG 4.1.3). */}
              <h2 id="drafts-heading" ref={draftsRef} tabIndex={-1} aria-describedby="draft-tag">
                Draft learning objectives ({drafts.length})
              </h2>
              {/* RC-04: an unreviewed extraction is visibly distinct (symbol + text) and never used for allocation. */}
              <p className="draft-tag" id="draft-tag">
                <span aria-hidden="true">◌ </span>Draft · not reviewed. Nothing here is used to allocate tasks until you
                review and accept it.
              </p>
              <ol className="draft-list">
                {drafts.map((o) => (
                  <li key={o.id}>{o.text}</li>
                ))}
              </ol>
              <p>
                <a className="button" href={`#/projects/${project.id}/objectives`}>
                  Review and accept the objectives
                </a>
              </p>
            </section>
          )}
        </>
      )}
    </main>
  );
}
