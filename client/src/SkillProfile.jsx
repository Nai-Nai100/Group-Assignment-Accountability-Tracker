import { useEffect, useRef, useState } from 'react';

// Suggested skills from frame D1. Anything else can be typed in.
const SKILLS = ['Slide design', 'Technical writing', 'Front-end', 'Back-end', 'Testing', 'Data analysis', 'User research'];

const LISTS = {
  strengths: {
    tag: 'List 1 · Strengths',
    title: "I'm strong at",
    hint: 'Skills you can contribute confidently today.',
    add: 'Add a strength',
    other: 'Other strength',
    removeFrom: 'strengths',
    mark: '✓',
  },
  wantToPractice: {
    tag: 'List 2 · Growth',
    title: 'I want to practice',
    hint: 'Skills you want this project to help you build.',
    add: 'Add a skill to practice',
    other: 'Other skill to practice',
    removeFrom: 'skills to practice',
    mark: '↗',
  },
};

// Frame D1 (US-02). Every member, the team lead included, keeps one profile per project. Each change is
// saved straight away; the server only lets the caller change their own profile (RC-03).
export default function SkillProfile({ token, project, userName, onSignOut }) {
  const [profile, setProfile] = useState(null);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [typed, setTyped] = useState({ strengths: '', wantToPractice: '' });
  const headingRef = useRef(null);
  const url = `/api/projects/${project.id}/profiles/me`;

  const loaded = Boolean(profile || error);
  useEffect(() => {
    if (loaded) headingRef.current.focus();
  }, [loaded]);

  useEffect(() => {
    fetch(url, { headers: { Authorization: `Bearer ${token}` } })
      .then(async (res) => {
        if (res.status === 401) return onSignOut();
        if (!res.ok) throw new Error('Could not load your skill profile.');
        setProfile((await res.json()).profile);
      })
      .catch((err) => setError(err.message));
  }, [url, token, onSignOut]);

  // Alternating a trailing no-break space changes the text, so a repeated message is announced again.
  const announce = (msg) => setStatus((prev) => (prev === msg ? `${msg} ` : msg));

  // Adding a suggestion or removing a skill deletes the pressed button, so keep focus in that list's
  // "Other" field instead of letting it fall to the page (WCAG 2.4.3).
  const keepFocus = (list) => document.getElementById(`${list}-other`).focus();

  async function save(next) {
    const previous = profile;
    setProfile(next);
    try {
      const res = await fetch(url, {
        method: 'PUT',
        headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
        body: JSON.stringify(next),
      });
      if (res.status === 401) return onSignOut();
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || 'Could not save your skill profile.');
      setProfile(data.profile);
      announce('Saved.');
    } catch (err) {
      setProfile(previous);
      announce(`Not saved: ${err.message}`);
    }
  }

  function add(list, raw) {
    const name = raw.trim();
    if (!name) return;
    const other = list === 'strengths' ? 'wantToPractice' : 'strengths';
    const has = (key) => profile[key].some((s) => s.toLowerCase() === name.toLowerCase());
    if (has(list) || has(other)) {
      const where = has(list) ? list : other;
      return announce(`${name} is already in "${LISTS[where].title}". A skill can sit in only one list.`);
    }
    save({ ...profile, [list]: [...profile[list], name] });
  }

  const remove = (list, name) => save({ ...profile, [list]: profile[list].filter((s) => s !== name) });

  if (!loaded) {
    return (
      <main className="page">
        <p role="status">Loading your skill profile…</p>
      </main>
    );
  }

  const used = profile ? [...profile.strengths, ...profile.wantToPractice].map((s) => s.toLowerCase()) : [];
  const available = SKILLS.filter((s) => !used.includes(s.toLowerCase()));

  return (
    <main className="page">
      <div className="eyebrow">Skill profile{userName && ` · ${userName}`}</div>
      <h1 ref={headingRef} tabIndex={-1}>
        Your skills
      </h1>
      <p className="note">
        Fill in two separate lists. Proposed allocations balance what you&apos;re already strong at against the skills
        you want to practice. A skill can sit in only one list.
      </p>
      {error && (
        <p role="alert" className="error">
          Error: {error}
        </p>
      )}
      {profile && (
        <div className="skill-lists">
          {Object.entries(LISTS).map(([key, text]) => (
            <section key={key} className={`card skill-list ${key}`} aria-labelledby={`${key}-heading`}>
              <div>
                <div className="eyebrow">{text.tag}</div>
                <h2 id={`${key}-heading`}>{text.title}</h2>
                <p className="hint">{text.hint}</p>
              </div>
              {profile[key].length ? (
                <ul className="skills" aria-label={text.title}>
                  {profile[key].map((name) => (
                    <li key={name} className="skill">
                      <span aria-hidden="true">{text.mark}</span> {name}
                      <button type="button" aria-label={`Remove ${name} from ${text.removeFrom}`} onClick={() => {
                          keepFocus(key);
                          remove(key, name);
                        }}
                      >
                        ×
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="hint">Nothing listed yet.</p>
              )}
              <div className="skill-add">
                <h3>{text.add}</h3>
                {available.length > 0 && (
                  <ul className="suggestions">
                    {available.map((name) => (
                      <li key={name}>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => {
                            keepFocus(key);
                            add(key, name);
                          }}
                        >
                          <span aria-hidden="true">+ </span>
                          <span className="sr-only">Add </span>
                          {name}
                          <span className="sr-only"> to {text.removeFrom}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
                <label className="hint" htmlFor={`${key}-other`}>
                  {text.other}
                </label>
                <form
                  className="skill-form"
                  onSubmit={(e) => {
                    e.preventDefault();
                    add(key, typed[key]);
                    setTyped((t) => ({ ...t, [key]: '' }));
                  }}
                >
                  <input
                    id={`${key}-other`}
                    placeholder="Other skill…"
                    maxLength={50}
                    value={typed[key]}
                    onChange={(e) => setTyped((t) => ({ ...t, [key]: e.target.value }))}
                  />
                  <button type="submit" className="secondary">
                    Add<span className="sr-only"> {text.other.toLowerCase()}</span>
                  </button>
                </form>
              </div>
            </section>
          ))}
        </div>
      )}
      <p className="note">Changes save automatically.</p>
      <p role="status" className="note">
        {status}
      </p>
    </main>
  );
}
