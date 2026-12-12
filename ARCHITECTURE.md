# ARCHITECTURE.md — Group Project Accountability Tracker

> **Purpose of this file:** the long-lived technical shape of the system and the architectural rules every implementation agent must preserve, across every Issue.
> Business rules, roles and privacy policy live in [POLICY.md](POLICY.md). Phases live in [ROADMAP.md](ROADMAP.md). Detailed tasks live in the GitHub Project.
>
> **Sources:** `docs/SDD.md` (v0.2) Sections 4–5, `docs/IMPLEMENTATION_PLAN.md`. If this file and the SDD disagree, the SDD wins and the conflict is raised as an Issue.

---

## 1. System at a glance

A responsive web app (no native mobile) built as a conventional three-tier system with one external service (the language-model API).

```
 Browser (React SPA, light + dark theme)
        │  HTTPS + JSON, JWT in Authorization header
        ▼
 Application server (Node.js + Express REST API)
   ├─ auth & per-project authorization middleware
   ├─ objective extraction orchestration
   ├─ allocation engine
   └─ daily notification job (scheduler)
        │                                       │
        ▼                                       ▼
 MongoDB Atlas                              Language-model API
 (all records, file metadata, and file      (objective extraction,
  bytes in GridFS: syllabi, prompts,          server-side only)
  progress evidence; OQ-05)
```

**The one rule behind the diagram:** the browser talks **only** to the API. It never calls MongoDB, file storage or the AI service directly (SDD Figure 1).

## 2. Components and responsibilities

| Component | Owns | Must not |
|---|---|---|
| **Client** (`/client`, React) | Screens for both roles from one codebase; shows lead-only screens based on the role returned by the API for the open project; light and dark themes | Hold secrets; make authorization decisions; talk to the DB, storage or AI service |
| **API** (`/server`, Express) | Authentication, all authorization, validation, allocation, extraction orchestration, file upload/download brokering, the notification job | Trust role or project IDs sent by the client without checking membership |
| **Database** (MongoDB Atlas) | Users, projects, memberships, objectives, milestones, tasks, progress updates, posts, file metadata | Store plaintext passwords or API keys |
| **File storage** (GridFS in the same MongoDB, OQ-05) | Uploaded course documents and evidence files | Be publicly readable; downloads go through the API |
| **Language-model API** | Turning uploaded document text (plus the lead's optional professor notes) into a *draft* objective list | Be called from the client; receive anything other than that project's course document text and professor notes |

Suggested repo layout (agents may refine, not replace): `/client`, `/server/src/{routes,middleware,models,services,jobs}`, `/docs`, root `.env.example`.

## 3. Core data model

Role is stored on **Membership**, not on User (DD-05). One user can be lead on one project and member on another.

| Collection | Key fields | Notes |
|---|---|---|
| `users` | name, email, passwordHash | No role field. |
| `projects` | name, joinCode, createdBy | Join code is per project (DD-08). |
| `memberships` | userId, projectId, role (`lead`/`member`) | One per user per project. The source of truth for access. |
| `profiles` | userId, projectId, strengths[], wantToPractice[] | Lead has one too. |
| `courseDocuments` | projectId, kind (`assignment`/`syllabus`), fileId (the GridFS file: the storage reference), name, contentType, size, uploadedBy, uploadedAt | Metadata only; bytes in the `courseDocuments` GridFS bucket. One of each kind per project. |
| `projects.profNote` | text, updatedBy, updatedAt | Optional professor notes for extraction. Same privacy as course documents (RC-08). |
| `objectives` | projectId, text, status (`draft`/`accepted`) | Allocation reads `accepted` only (RC-04). |
| `milestones` | projectId, title, dueDate | ≥ 2 per project allowed. |
| `allocations` | projectId, status (`proposed`/`accepted`), acceptedBy, acceptedAt | Only one accepted allocation is active. |
| `tasks` | projectId, milestoneId, assigneeId, objectiveIds[], basis (`strength`/`learning`), reason, status | Exactly one milestone per task. `reason` is required (RC-05). |
| `progressUpdates` | taskId, authorId, status, evidence (file ref or link), note, createdAt (server) | Append-only for others (RC-07). |
| `posts` | projectId, authorId, parentId (nullable), title (top-level posts only, frame D2), body, createdAt | One level of threaded reply minimum. |
| `files` | projectId, milestoneId, storageRef, uploadedBy, uploadedAt | Shared file space. |
| `notifications` | userId, projectId, taskId, milestoneId, createdAt, readAt | In-app only (OQ-04). Unique on (userId, taskId, milestoneId). |

## 4. Key flows

1. **Document intake & extraction:** lead uploads (and optionally adds professor notes) → API stores file in storage → API sends document text + professor notes to the language-model API → candidate objectives saved as `draft` → lead edits and accepts → status becomes `accepted`.
2. **Allocation:** API reads accepted objectives + every member's profile + milestones → proposes tasks with assignee, basis and reason → stored as `proposed` → lead reassigns and accepts → tasks become active. Nothing is assigned before acceptance (RC-06).
3. **Progress:** member updates own task status with evidence → API stamps author and server time → visible to whole team.
4. **Notification:** server scheduler runs daily → finds milestones exactly 3 days ahead → notifies members with incomplete tasks on them. Never triggered by client activity (RC-11).

## 5. Architectural rules agents must preserve

These are not optional and apply to every Issue.

1. **API-only access.** The client never contacts the database, file storage or AI service. (SDD Fig. 1)
2. **Authorize on the server, every request.** Every project-scoped route runs the membership middleware: authenticated → member of `:projectId` → role allowed for this action. Hiding a button is never the control. (RC-02)
3. **Scope every query by project.** Any query returning project data filters by a project the caller is a member of. Cross-project access is a defect. (RC-03)
4. **Role comes from Membership, looked up server-side,** never from a client field or a global user role. (DD-05)
5. **Server-generated timestamps** for progress, posts and files; never trust client time. (RC-07)
6. **Evidence is author-owned.** Only the author can create or update their own progress records; nobody can edit or delete another member's evidence. (RC-07)
7. **Draft objectives never reach allocation.** The allocation service reads only `status: accepted`. (RC-04)
8. **Every task stores a reason** naming its objective and basis; a task without one fails validation. (RC-05)
9. **Secrets in server environment only.** DB URI, JWT secret, storage keys and AI key come from env vars; `.env` is git-ignored; `.env.example` has placeholders only. (RC-12)
10. **Passwords:** bcrypt hash only; never logged or returned. (RC-01)
11. **Scheduled jobs run on the server** on a schedule, never from client calls. (RC-11)
12. **Accessibility is part of done:** WCAG 2.1 AA in both themes, labeled controls, keyboard operable, status shown by symbol + text. (RC-09)

## 6. Technology boundaries

| Use | Chosen | Do not introduce without a human decision |
|---|---|---|
| Client | React SPA, responsive (desktop + tablet) | Native mobile, React Native, server-side rendering frameworks |
| Server | Node.js + Express REST | GraphQL, microservices, a second backend language |
| Data | MongoDB Atlas | A second database |
| Auth | JWT + bcrypt | Third-party OAuth/SSO, public sign-up |
| Browsers | Current Chrome, Firefox, Safari, Edge | Legacy browser support |

## 7. Open architectural decisions (do not decide in code)

| ID | Question | Affects |
|---|---|---|
| OQ-01 | ~~Language-model API vs rules-based objective extraction~~ **Decided 2026-11, see Section 8** | Extraction service; RC-08 disclosure text |
| OQ-02 | ~~Allocation weighting rule~~ **Decided 2026-12, see Section 8** | Allocation engine |
| OQ-03 | ~~Tie-break for contested objectives~~ **Decided 2026-12, see Section 8** | Allocation engine |
| OQ-04 | ~~In-app only vs email notifications~~ **Decided 2026-12, see Section 8** | Notification job; adds mail dependency if email |
| OQ-05 | ~~Object storage vs storing files in MongoDB~~ **Decided 2026-11, see Section 8** | Upload, evidence and file-space Issues |

When an Issue hits one of these, stop and leave a comment for the human owner. Record each decision here as it is made.

## 8. Decision log

| Date | Decision | Ref |
|---|---|---|
| 2026-10 | Three-tier React / Express / MongoDB web app | SDD 5.1 |
| 2026-10 | Role stored per project on Membership | DD-05 |
| 2026-10 | Join code instead of emailed invite link | DD-08 |
| 2026-11 | Joining by code creates the user's account (email + bcrypt password) if they don't have one | Human review of Issue #14 |
| 2026-11 | Optional professor-notes text box on the upload screen; notes go to extraction with the documents and are covered by the RC-08 disclosure | Human UI review (frame A6/A6b) |
| 2026-11 | OQ-01: objective extraction uses a language-model API, the Gemini API, called server-side only. Key in `GEMINI_API_KEY` | Human decision, Issue #9 |
| 2026-11 | OQ-05: uploaded files are stored in MongoDB using GridFS (no separate object storage, so no storage keys) | Human decision, Issue #9 |
| 2026-11 | Mongoose is the MongoDB ODM; server tests use `mongodb-memory-server` (dev only) and never touch Atlas. Stored role values are `lead` / `member`; the UI shows the friendly labels. Membership has a unique index on (userId, projectId) | Human decision, Issue #10 |
| 2026-11 | JWT sessions expire after 8 hours with no refresh token; the client keeps the token in `sessionStorage`. The token carries only the user ID, never a role | Human decision, Issue #11 |
| 2026-12 | OQ-05 confirmed: file bytes in MongoDB GridFS, SDD updated to match. Course documents are PDF or plain text, at most 20 MB each. Uploads use Express's built-in `express.raw()` streamed into GridFS; no `multer` or other upload dependency | Human decision, Issue #17 |
| 2026-12 | OQ-01 confirmed, SDD updated to match. The server reads PDF text with `pdf-parse` and sends only document text and professor notes to Gemini. The model name is fixed in code, no env variable. Automated tests use a synthetic syllabus and a mocked Gemini; quality against the CSCI 5520 syllabus is checked by hand in the running app | Human decision, Issue #18 |
| 2026-12 | Within that decision, chosen by the implementing agent: `pdf-parse` exact version 2.4.5 (1.x bundles a pdf.js older than 4.2.67, open to CVE-2024-4367; 2.4.5 also installs the native `@napi-rs/canvas` binary); Gemini called over its REST API with Node's `fetch` (no SDK); server `npm test` runs Jest with `--experimental-vm-modules` because pdf.js loads its worker with a dynamic import | Agent choice, PR for Issue #18 (human may revise) |
| 2026-12 | Extraction model is `gemini-3.5-flash-lite` (replacing the agent's first choice, `gemini-2.5-flash`). Owner checked extraction quality by hand on a real assignment through the running app: the drafts capture the assignment's main objectives | Human decision, Issue #18 |
| 2026-12 | OQ-02: one proposed task per accepted objective. A profile skill matches an objective by keyword. Learner first: a member who wants to practice a matching skill (basis `learning`), else a member with a matching strength (`strength`), else anyone (`learning`). Tasks are shared equally between all members, the lead included, with any remainder spread one each. Every proposed task goes to the earliest milestone~~, and the lead moves tasks between milestones in review~~ (corrected below, Issue #29) | Human decision, Issue #21 |
| 2026-12 | OQ-03: among equally suitable members, the one with fewer tasks gets the task; if still tied, members take turns as objectives are processed | Human decision, Issue #21 |
| 2026-12 | Within those decisions, chosen by the implementing agent:<br>- Keyword match is case-insensitive, whole skill phrase, on word boundaries.<br>- Shares are ⌊T/N⌋ or ⌈T/N⌉, with exactly T mod N members getting ⌈T/N⌉.<br>- Objectives are taken in accepted order and members in join order. For objective k, the turn starts at member k mod N.<br>- "Earliest milestone" means the earliest one due today or later (by title if two share a date); with none, allocation is refused.<br>- Re-running replaces the earlier proposal. It is refused once an allocation has been accepted. | Agent choice, Issue #21 (human may revise) |
| 2026-12 | OQ-02 corrected: in allocation review the lead reassigns a task to another member; tasks are not moved between milestones. Every task stays on the earliest upcoming milestone it was proposed for. Moving tasks between milestones is future work, not MVP scope (ROADMAP.md, After the MVP) | Human decision, Issue #29 |
| 2026-12 | Evidence files (within OQ-05): any file type, at most 20 MB, stored in a separate GridFS bucket `evidence` and only ever downloaded as `application/octet-stream` attachments with `nosniff`. Evidence is never deleted, not even by its author. Only the author may edit the note on their evidence; the edit time is stored and shown to the whole team | Human decision, Issue #24 |
| 2026-12 | Within that decision, chosen by the implementing agent: evidence links must be http(s), at most 2000 characters; notes are at most 280 characters (as in the prototype); progress records live in `progressUpdates` | Agent choice, Issue #24 (human may revise) |
| 2026-12 | OQ-05 covers the shared file space. Shared files: any file type, at most 20 MB, in a separate GridFS bucket `sharedFiles`, downloaded only as attachments; every member and the lead can upload and download; each file is filed under one milestone of its project; shared files are never deleted, by anyone | Human decision, Issue #27 |
| 2026-12 | OQ-04: notifications are in-app only, no email. The daily job runs on a built-in Node timer in the server process, with no scheduler dependency, and never creates the same notification twice | Human decision, Issue #28 |
| 2026-12 | Notification details: the job runs once at startup and then daily at 06:00 UTC; "three days ahead" is counted in UTC because milestone dates are stored as UTC calendar dates; one notification per (member, task, milestone), enforced by a unique index; `projectId` stored so reminders from projects the user has left are hidden | Agent choice, Issue #28 (human may revise) |
| 2026-12 | RC-08 disclosure wording: the key is on Gemini's free tier, so the disclosure names Google's Gemini API, says the text of the documents and the professor's notes is sent, and that on the free tier Google may use it to improve its services. It stays above the Extract button | Human decision, Issue #33 |
