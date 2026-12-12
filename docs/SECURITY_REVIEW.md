# Secrets and Course-Document Privacy Review (Phase 5, TMP-25, Issue #33)

This review checks RC-12 (secrets stay out of the client and the repository) and RC-08 (course documents stay with their team and are used only for extraction). It was run on 2026-12-11 on branch `feature/33-secrets-privacy-review`, based on `dev` at `6e6f51f`.

## How to repeat it

Run these from the repo root. The scanner is `scripts/scan-secrets.js`: plain Node, with no dependencies.

```
node scripts/scan-secrets.js                              # every file in every commit on every branch, plus .env.example
cd client && npm run build && cd .. && node scripts/scan-secrets.js client/dist   # the production client build
cd server && npx jest tests/document-privacy.test.js tests/documents.test.js tests/authz-isolation.test.js
```

The scanner prints each match redacted (the first 4 characters and the length), and exits 1 if it finds anything.

It looks for:
- MongoDB URIs with a password
- Google API keys
- JSON web tokens
- private keys
- GitHub, AWS and Slack tokens
- `SECRET`/`PASSWORD`/`API_KEY`/`TOKEN` assignments with a literal value

For the client build it also reports anything only the server should know: a MongoDB address, GridFS, the Gemini endpoint, its key header, and the server's env variable names.

## Results

| Check | Result | Evidence |
|---|---|---|
| Repository history scan finds no secrets (RC-12) | **Pass** | 184 commits and 401 file versions scanned (after the review fixes): no secrets found. The first run flagged 27 matches. They were 9 distinct fake values in test files (made-up passwords such as `wrong-password`, and `test-secret`/`test-key` in the config test). They are listed in the scanner's `ALLOWED` table (10 entries including one `${…}` template), each with a reason, and are allowed **only in test files**; anywhere else they are still reported. `.env` is gitignored at every level and has never been committed (`git log --all -- .env` is empty). |
| Client bundle has no database, storage, JWT or AI credentials (RC-12) | **Pass** | A fresh `vite build` produced 3 files in `client/dist`: no secrets and no server-only markers. The client tests `RC-12: no client source mentions MongoDB, GridFS or storage credentials` and `RC-12: no client source contains an AI key, the Gemini endpoint or its key header` cover the source. |
| `.env.example` holds no real values (RC-12) | **Pass** | Every value is a `<placeholder>`, a `replace-with-…` string, or the port number. The scanner checks this on every history run. |
| Course documents are visible only to the uploading project's members (RC-08) | **Pass** | `documents.test.js › a member of another project gets 404 for list, download and upload, with no data leaked`, `› no token returns 401 on every route`. `authz-isolation.test.js` covers every documents route: no token gets 401, another project's user gets 404 on A's path, nothing is reachable through B's own path, and the database is unchanged after every refusal. |
| Course documents are used only for extraction (RC-08) | **Pass** | Code trace: only `documents.js` (upload, list, member download, delete) and `objectives.js` touch course documents, and the bytes are read as data only inside `POST /extract`. `document-privacy.test.js` pins both down, so a new reader fails until it is reviewed. `objectives.test.js › extraction uses only this project's documents (RC-08)` and `› POLICY 5: nothing personal or project-identifying is sent to Gemini` cover what is sent. |
| The RC-08 disclosure is on the upload screen and accurate for OQ-01 (Gemini API) | **Pass on position and wording; one fact open (note 4)** | `CourseDocuments.jsx` shows the disclosure above the extract button, before any upload: "Uploaded documents and your professor's notes are sent to a third-party AI service to extract learning objectives. They are visible only to your team and are not used for anything else." This meets POLICY Section 4: it says a third-party AI service is used and names both the documents and the notes. Client test: `RC-08: with no documents, the disclosure is directly above the extract button and names documents and notes`. |
| Negative: another project's member requests a course document by URL | **Pass** | Gets 404 (the tests above). |
| Negative: unauthenticated request for a course document | **Pass** | Gets 401 (the tests above). |

## Checking that the checks can fail

- **The scanner** was run on a folder of planted fake secrets, one per rule. All 11 were reported and redacted. An allowed test value placed outside a test file was still reported, and a non-placeholder in `.env.example` was reported.
- **Review fix (policy-reviewer F1):** a MongoDB URI with a `<user>` placeholder but a real password used to pass both the URI rule and the `.env.example` check. It's now reported in both, and a URI whose credentials are all `<placeholders>` still passes. Placeholder-looking values (`your…`, `example…`, `${…}anything`) are no longer skipped.
- **`document-privacy.test.js`** was run with a `readBytes` call added to the objectives save route (reverted right after). It failed.

## Notes for the owner (not defects)

1. **The disclosure doesn't name the provider.** It says "a third-party AI service", not Google's Gemini API. POLICY doesn't require naming the provider. Naming it would be a wording change for the owner to decide.
2. **"Uploaded documents … are sent" is slightly broad.** The server sends only the text it reads out of the documents (decision log, Issue #18), not the files themselves. This is accurate in substance and no change is made.
3. **The scanner is pattern-based**, not a full tool such as gitleaks. It catches the credential formats this stack uses (MongoDB, JWT, Gemini) and common token formats. A dedicated scanner would need a new tool, which is a human decision under CLAUDE.md.
4. **Open question for the owner: Gemini API tier (privacy, RC-08).** The disclosure says documents and notes "are not used for anything else". That is true of this app. Whether Google may keep or use the submitted text depends on the Gemini API terms for the tier of the key in `GEMINI_API_KEY`; on unpaid tiers, content may be used to improve Google's products. Course documents may be instructor-owned (POLICY Section 4). The owner should confirm the tier, or decide whether the disclosure needs a qualifier. No wording is changed here without that decision.
