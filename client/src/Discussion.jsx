import { useCallback, useEffect, useRef, useState } from 'react';

export const MAX_TITLE = 120;
export const MAX_BODY = 4000;
const timeText = (iso) =>
  new Date(iso).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

// Frame D2 (US-06, RC-03, RC-09). A post-based board for the project team, not real-time chat (SDD 2.3). Posts
// have one level of replies. Every team member can read and write; the server enforces membership.
export default function Discussion({ token, project, onSignOut }) {
  const [posts, setPosts] = useState(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const [title, setTitle] = useState('');
  const [body, setBody] = useState('');
  const [postError, setPostError] = useState('');
  const [errorField, setErrorField] = useState(''); // 'title' | 'body' | 'both': only that field is marked invalid
  const [replyTo, setReplyTo] = useState(null); // id of the post whose reply form is open
  const [reply, setReply] = useState('');
  const [replyError, setReplyError] = useState('');
  const headingRef = useRef(null);
  const replyRef = useRef(null);
  const replyButtons = useRef({});
  const base = `/api/projects/${project.id}/posts`;

  const loaded = Boolean(posts || error);
  useEffect(() => {
    if (loaded) headingRef.current.focus();
  }, [loaded]);

  // The reply box takes focus when its form opens.
  useEffect(() => {
    if (replyTo) replyRef.current?.focus();
  }, [replyTo]);

  const load = useCallback(
    () =>
      fetch(base, { headers: { Authorization: `Bearer ${token}` } }).then(async (res) => {
        if (res.status === 401) return onSignOut();
        if (!res.ok) throw new Error('Could not load the discussion board.');
        setPosts((await res.json()).posts);
      }),
    [base, token, onSignOut],
  );

  useEffect(() => {
    load().catch((err) => setError(err.message));
  }, [load]);

  // A repeated message gets a trailing no-break space, so it is announced again (WCAG 4.1.3).
  const again = (prev, msg) => (prev === msg ? `${msg} ` : msg);
  const announce = (msg) => setStatus((prev) => again(prev, msg));

  // Sends one post or reply and reloads the board. Resolves true on success, throws the server's message.
  async function send(path, payload) {
    const res = await fetch(`${base}${path}`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (res.status === 401) {
      onSignOut();
      return false;
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || 'Could not save.');
    await load();
    return true;
  }

  async function publish(e) {
    e.preventDefault();
    if (busy) return;
    const fail = (msg, field) => {
      setErrorField(field);
      setPostError((prev) => again(prev, msg));
    };
    if (!title.trim()) return fail('Give the post a title.', 'title');
    if (!body.trim()) return fail('Write something in the post.', 'body');
    setBusy(true);
    try {
      if (!(await send('', { title, body }))) return;
      setTitle('');
      setBody('');
      setPostError('');
      setErrorField('');
      announce('Post published.');
    } catch (err) {
      fail(`Not published: ${err.message}`, 'both');
    } finally {
      setBusy(false);
    }
  }

  // Closing the reply form removes the focused control, so focus goes back to that post's Reply button.
  function closeReply(postId) {
    setReplyTo(null);
    setReply('');
    setReplyError('');
    setTimeout(() => replyButtons.current[postId]?.focus());
  }

  async function submitReply(e, post) {
    e.preventDefault();
    if (busy) return;
    const fail = (msg) => setReplyError((prev) => again(prev, msg));
    if (!reply.trim()) return fail('Write a reply first.');
    setBusy(true);
    try {
      if (!(await send(`/${post.id}/replies`, { body: reply }))) return;
      closeReply(post.id);
      announce(`Reply posted to “${post.title}”.`);
    } catch (err) {
      fail(`Not posted: ${err.message}`);
    } finally {
      setBusy(false);
    }
  }

  if (!loaded) {
    return (
      <main className="page">
        <p role="status">Loading the discussion board…</p>
      </main>
    );
  }

  return (
    <main className="page discussion">
      <div className="eyebrow">Team</div>
      <h1 ref={headingRef} tabIndex={-1}>
        Discussion board
      </h1>
      <p className="note">Start a post or reply in a thread. Posts stay here for the whole project.</p>
      {error && (
        <p role="alert" className="error">
          Error: {error}
        </p>
      )}
      {posts && (
        <>
          <form className="card section post-form" onSubmit={publish} noValidate aria-labelledby="new-post-heading">
            <h2 id="new-post-heading">New post</h2>
            <label htmlFor="post-title">
              Title
              <input
                id="post-title"
                maxLength={MAX_TITLE}
                value={title}
                aria-invalid={postError && errorField !== 'body' ? true : undefined}
                aria-describedby={postError && errorField !== 'body' ? 'post-error' : undefined}
                onChange={(e) => setTitle(e.target.value)}
              />
            </label>
            <label htmlFor="post-body">
              Post
              <textarea
                id="post-body"
                rows={3}
                maxLength={MAX_BODY}
                placeholder="Write your post…"
                value={body}
                aria-invalid={postError && errorField !== 'title' ? true : undefined}
                aria-describedby={postError && errorField !== 'title' ? 'post-error' : undefined}
                onChange={(e) => setBody(e.target.value)}
              />
            </label>
            {postError && (
              <p role="alert" className="error" id="post-error">
                {postError}
              </p>
            )}
            <div>
              <button type="submit" aria-disabled={busy || undefined}>
                Publish post
              </button>
            </div>
          </form>

          <p role="status" className="note">
            {status}
          </p>

          {posts.length === 0 ? (
            <div className="card">
              <p>No posts yet. Start the first one above.</p>
            </div>
          ) : (
            <ul className="post-list" role="list" aria-label="Posts">
              {posts.map((p) => (
                <li key={p.id}>
                  <article className="card post" aria-labelledby={`post-${p.id}`}>
                    <h2 id={`post-${p.id}`}>{p.title}</h2>
                    <p className="hint">
                      {p.author.name} · {timeText(p.createdAt)} · {p.replies.length} repl{p.replies.length === 1 ? 'y' : 'ies'}
                    </p>
                    <p className="post-body">{p.body}</p>
                    {p.replies.length > 0 && (
                      <ul className="reply-list" role="list" aria-label={`Replies to ${p.title}`}>
                        {p.replies.map((r) => (
                          <li key={r.id}>
                            <p className="hint">
                              <strong>{r.author.name}</strong> · {timeText(r.createdAt)}
                            </p>
                            <p className="post-body">{r.body}</p>
                          </li>
                        ))}
                      </ul>
                    )}
                    {replyTo === p.id ? (
                      <form className="reply-form" onSubmit={(e) => submitReply(e, p)} noValidate>
                        <label htmlFor={`reply-${p.id}`}>
                          Reply to {p.title}
                          <textarea
                            id={`reply-${p.id}`}
                            ref={replyRef}
                            rows={2}
                            maxLength={MAX_BODY}
                            placeholder="Write a reply…"
                            value={reply}
                            aria-invalid={replyError ? true : undefined}
                            aria-describedby={replyError ? `reply-error-${p.id}` : undefined}
                            onChange={(e) => setReply(e.target.value)}
                          />
                        </label>
                        {replyError && (
                          <p role="alert" className="error" id={`reply-error-${p.id}`}>
                            {replyError}
                          </p>
                        )}
                        <div className="actions">
                          <button type="submit" aria-disabled={busy || undefined}>
                            Post reply
                          </button>
                          <button type="button" className="secondary" onClick={() => closeReply(p.id)}>
                            Cancel
                          </button>
                        </div>
                      </form>
                    ) : (
                      <div>
                        <button
                          type="button"
                          className="secondary"
                          ref={(el) => {
                            replyButtons.current[p.id] = el;
                          }}
                          aria-label={`Reply to ${p.title}`}
                          onClick={() => {
                            if (busy) return; // a send in progress would close this new form and lose the draft
                            setReplyTo(p.id);
                            setReply('');
                            setReplyError('');
                          }}
                        >
                          Reply
                        </button>
                      </div>
                    )}
                  </article>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </main>
  );
}
