import { useEffect, useRef, useState } from 'react';
import Refused from './Refused.jsx';

export const MAX_TEXT = 300; // matches the Objective model
export const MAX_ITEMS = 50;

let nextKey = 0;
const row = (o) => ({ key: `k${(nextKey += 1)}`, id: o.id, text: o.text });

// Frame A7 (US-10, RC-04). The team lead corrects, adds and removes the extracted objectives, then accepts the
// list. Only accepted objectives are used for allocation. Lead-only: members see the D6 refusal; the server
// refuses their changes too (RC-02).
export default function LearningObjectives({ token, project, onSignOut }) {
  const [rows, setRows] = useState(null);
  const [isDraft, setIsDraft] = useState(false); // unreviewed extraction, or edits not yet accepted
  const [hasAccepted, setHasAccepted] = useState(false);
  const [newText, setNewText] = useState('');
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [invalid, setInvalid] = useState(''); // key of an empty row the lead tried to accept
  const headingRef = useRef(null);
  const newRef = useRef(null);
  const url = `/api/projects/${project.id}/objectives`;
  const isLead = project.role === 'lead';

  const loaded = Boolean(rows || error);
  useEffect(() => {
    if (loaded) headingRef.current.focus();
  }, [loaded]);

  useEffect(() => {
    if (!isLead) return;
    fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (res) => {
        if (res.status === 401) return onSignOut();
        if (!res.ok) throw new Error('Could not load the learning objectives.');
        const { objectives } = await res.json();
        const drafts = objectives.filter((o) => o.status === 'draft');
        const accepted = objectives.filter((o) => o.status === 'accepted');
        // A new extraction is reviewed in place of the accepted list, which stays in use until it is replaced.
        setRows((drafts.length ? drafts : accepted).map(row));
        setIsDraft(drafts.length > 0);
        setHasAccepted(accepted.length > 0);
      })
      .catch((err) => setError(err.message));
  }, [url, token, onSignOut, isLead]);

  // Alternating a trailing no-break space changes the text, so a repeated message is announced again.
  const announce = (msg) => setStatus((prev) => (prev === msg ? `${msg} ` : msg));

  function edit(next) {
    setRows(next);
    setInvalid('');
    setIsDraft(true);
  }

  function add(e) {
    e.preventDefault();
    const text = newText.trim();
    if (!text) {
      newRef.current.focus();
      return announce('Type a learning objective to add.');
    }
    if (rows.length >= MAX_ITEMS) return announce(`A project can have at most ${MAX_ITEMS} learning objectives.`);
    edit([...rows, row({ text })]);
    setNewText('');
    announce(`Objective ${rows.length + 1} added. Accept the list to save it.`);
  }

  function remove(i) {
    edit(rows.filter((_, j) => j !== i));
    announce(`Objective ${i + 1} deleted. Accept the list to save it.`);
    newRef.current.focus(); // the deleted row's button is gone; keep focus in the list's form
  }

  async function accept() {
    if (busy) return;
    const list = rows.map((r) => ({ ...r, text: r.text.trim() }));
    const empty = list.findIndex((r) => !r.text);
    if (empty >= 0) {
      setInvalid(rows[empty].key);
      document.getElementById(`objective-${rows[empty].key}`).focus();
      return announce(`Objective ${empty + 1} is empty. Type it or delete it.`);
    }
    if (!list.length) return announce('Add at least one learning objective before accepting.');
    setBusy(true);
    announce('Saving the learning objectives…');
    try {
      const res = await fetch(url, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ objectives: list.map(({ id, text }) => (id ? { id, text } : { text })) }),
      });
      if (res.status === 401) return onSignOut();
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save the learning objectives.');
      setRows(data.objectives.map(row));
      setIsDraft(false);
      setHasAccepted(true);
      const n = data.objectives.length;
      announce(`${n} learning objective${n === 1 ? '' : 's'} accepted.`);
      headingRef.current.focus(); // the Accept button is gone; the heading reads the new state with it
    } catch (err) {
      announce(`Not accepted: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  if (!isLead) return <Refused title="Review learning objectives" project={project} />;
  if (!loaded) {
    return (
      <main className="page">
        <p role="status">Loading the learning objectives…</p>
      </main>
    );
  }

  const n = rows ? rows.length : 0;
  // POLICY "Learning objectives" (DD-02): the list starts from an extraction, never from a blank form.
  const extracted = isDraft || hasAccepted;

  return (
    <main className="page">
      <div className="eyebrow">Project setup · Step 2</div>
      <h1 ref={headingRef} tabIndex={-1} aria-describedby={rows ? 'objectives-state' : undefined}>
        Review learning objectives
      </h1>
      {error && (
        <p role="alert" className="error">
          Error: {error}
        </p>
      )}
      {rows && (
        <>
          {/* RC-04, RC-09: the state is given by symbol and text (and a dashed border for drafts), not colour. */}
          {isDraft ? (
            <div className="card objectives-state draft" id="objectives-state">
              <span className="state-tag">
                <span aria-hidden="true">◌ </span>Unreviewed draft · not accepted
              </span>
              <span>
                Correct, add or delete items, then accept the list. Nothing in this draft is used to allocate tasks until
                you accept it.
                {hasAccepted && ' Until then, the previously accepted list stays in use.'}
              </span>
            </div>
          ) : hasAccepted ? (
            <div className="card objectives-state accepted" id="objectives-state">
              <span className="state-tag">
                <span aria-hidden="true">● </span>Accepted
              </span>
              <span>This is the list used to allocate tasks. Any change must be accepted again.</span>
            </div>
          ) : (
            <div className="card objectives-state" id="objectives-state">
              <span>
                No learning objectives yet. <a href={`#/projects/${project.id}/documents`}>Upload the course documents</a>{' '}
                to extract them, then review them here.
              </span>
            </div>
          )}

          {extracted && (
            <section className="card objectives" aria-labelledby="objectives-heading">
              <h2 id="objectives-heading" className="sr-only">
                Learning objectives ({n})
              </h2>
              {n > 0 && (
                <ol className="objective-list" role="list">
                  {rows.map((r, i) => (
                    <li key={r.key}>
                      <label htmlFor={`objective-${r.key}`} className="objective-n">
                        Objective {i + 1}
                      </label>
                      <input
                        id={`objective-${r.key}`}
                        value={r.text}
                        maxLength={MAX_TEXT}
                        aria-invalid={invalid === r.key || undefined}
                        aria-describedby={invalid === r.key ? 'objectives-status' : undefined}
                        onChange={(e) => edit(rows.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
                      />
                      <button type="button" className="secondary" aria-label={`Delete objective ${i + 1}`} onClick={() => remove(i)}>
                        Delete
                      </button>
                    </li>
                  ))}
                </ol>
              )}
              <form className="add-strip" onSubmit={add}>
                <label>
                  New learning objective
                  <input
                    ref={newRef}
                    value={newText}
                    maxLength={MAX_TEXT}
                    placeholder="Add a learning objective the extraction missed…"
                    onChange={(e) => setNewText(e.target.value)}
                  />
                </label>
                <button type="submit" className="secondary">
                  <span aria-hidden="true">+ </span>Add objective
                </button>
              </form>
            </section>
          )}

          {isDraft && (
            <div className="actions">
              <button type="button" aria-disabled={busy || undefined} aria-describedby="accept-hint" onClick={accept}>
                Accept {n} learning objective{n === 1 ? '' : 's'}
              </button>
              <span className="hint" id="accept-hint">
                Only the accepted list is used to allocate tasks.
              </span>
            </div>
          )}
        </>
      )}
      <p role="status" className="note" id="objectives-status">
        {status}
      </p>
    </main>
  );
}
