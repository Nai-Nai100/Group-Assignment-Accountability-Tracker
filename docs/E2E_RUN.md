# End-to-end run: lead setup to member completion (Issue #31, TMP-23)

The whole flow is checked in two ways:

1. **Scripted run (API)**: `server/tests/e2e-flow.test.js` goes through every step below in order, as a lead and a
   member, against the real Express app and an in-memory database. Each step uses the real output of the one before
   (project id, join code, task ids). Gemini and the clock are stubbed, as in the other server tests. Each step is named
   with its user story and asserts that story's pass/fail check from `docs/VALIDATION_CHECKLIST.md`.
2. **Manual run (browser)**: the same steps in the app, by a person, in each browser and width that RC-10 lists. It
   checks what the script can't: real screens, real Gemini extraction, real file downloads, and the browsers.

## Scripted run

```sh
cd server && npm test -- tests/e2e-flow.test.js
```

No `.env` is needed: the test starts its own database and stubs Gemini. Results are in the table below.

## Manual run

### Before you start

- Set up `.env` and seed the accounts as in `README.md` (`cd server && npm run seed`). This creates
  `maya@example.edu` and `priya@example.edu`, both with your `SEED_PASSWORD`. Maya is the lead in the run.
- Start the API and client (`npm run dev` in `server` and in `client`) and open http://localhost:5173.
- Have ready: a syllabus and an assignment brief (PDF or plain text, up to 20 MB), and any small file for evidence.
- Use two browser profiles (or one normal and one private window) so the lead and the member are signed in at once.
- **Deadline notification:** the job runs when the API starts and then daily at 06:00 UTC. In step 10, the **earlier**
  milestone must be due **3 days from today (UTC)**: proposing puts every task on the earliest milestone not yet due.
  Step 16 restarts the API to run the job. For step 16 to show both outcomes, the member keeps their task incomplete
  (step 12) and the lead completes all of theirs (step 13).

### Steps

Mark each step Pass or Fail. On a fail, note what you saw, then file an Issue (see "Defects" below).

| # | Who | Do this | Pass if (US check) | US |
|---|---|---|---|---|
| 1 | Lead | Sign in as Maya with a wrong password, then the right one. | The wrong password is refused with an error; the right one opens Your projects. | US-01 |
| 2 | Lead | **+ Create a new project**: name and course, **Create project**. Open it, then **Invite Team Members**. | Maya is lead on the new project; a 6-digit join code is shown and **Copy code** copies it. | US-08 |
| 3 | Member | Signed out, on the sign-in screen choose **Join your team**. Enter a wrong code first, then the right code with a new name, email and password. **Join team**. | The wrong code is refused with an error. The right code creates the account and shows Your projects with "You've joined <project> as a team member.", listing only that project. | US-15, US-08 |
| 4 | Member | Sign out, sign in again with the new account. Also sign in as Priya and confirm she can't see the new project. | The new member reaches their dashboard. Priya's project list doesn't include it, and opening its address shows "Project not found. It may not exist, or you may not be on its team." | US-01, US-08 |
| 5 | Lead | **Your projects**. | Maya sees the new project and "Transit study" as lead, and "Energy report" as member; opening each shows only that project's data. | US-14 |
| 6 | Both | **Skill Profile**: add two strengths and one skill to practise. Sign out and back in. | Both profiles are still there. | US-02 |
| 7 | Lead | **Upload Course Documents**: read the disclosure above the extract button, upload the syllabus and the assignment, add professor's notes, **Save notes**, then extract. | The disclosure names Google's Gemini API, the documents and the notes, before anything is uploaded. Both files are listed. A list of draft objectives appears for review. | US-09, RC-08 |
| 8 | Member | Open the address of **Upload Course Documents** (or **Proposed Allocation**) for the project. | The member sees the refusal screen (D6): "Only the team lead can open this page.", naming Maya as the lead, and no controls. **This is the negative check.** | D6 |
| 9 | Lead | **Learning Objectives**: edit one, add one, delete one, accept. | The saved list matches the edits. | US-10 |
| 10 | Lead | **Milestones**: add two milestones: the first due 3 days from today (UTC), the second a few weeks later. | Both are listed in date order. | US-12 |
| 11 | Lead | **Proposed Allocation**: **Propose allocation**. Check the member's **My Tasks**. Reassign one task, then **Accept allocation**. | Each task shows its assignee and a reason. Before accepting, the member has no tasks. The reassignment shows "Reassigned by you". After accepting, every task is under exactly one milestone. | US-11, US-12 |
| 12 | Member | **My Tasks**, then **Open task** on one task. Set it to In progress, attach a link, then attach a file with **Attach evidence**, not "Attach and mark complete" (it must stay incomplete for step 16). | Each task shows milestone, due date and allocation reason. Task detail opens. Each update shows the member's name and time, and the lead sees the same on that task. | US-03, US-04 |
| 13 | Lead | Mark each of Maya's own tasks complete (**My Tasks** → **Open task**), then open **Team Progress**. | Every member is listed with open and completed tasks per milestone, with links to their evidence. | US-13 |
| 14 | Both | **Discussion Board**: member publishes a post, lead replies. | Both see the post and the reply, each with author and time. | US-06 |
| 15 | Both | **Shared Files**: lead uploads a file under one milestone; member downloads it. | The file is under that milestone with uploader and time, and the member's download opens the same file. | US-07 |
| 16 | Member | Restart the API (runs the deadline job). Reload, open the notifications button in the top bar, follow the reminder. | The member's reminder names the incomplete task and the milestone date, and opens that task. Maya, whose tasks on that milestone are all complete, gets no reminder for this project. | US-05 |

### RC-10: browsers and widths

Run the steps above (or at least steps 1, 2, 3, 7, 11, 12 and 16, the primary flows) in each browser at desktop width
(1280 px or wider) and tablet width (about 768 px; use the browser's responsive mode or resize the window).

| Browser (version) | Desktop result | Tablet result | Notes |
|---|---|---|---|
| Chrome (latest) | Pass | Pass | Primary browser for the run. Tablet width checked in responsive mode at 768 px. |
| Firefox (latest) | Pass | Pass | Installed for this check. No layout or behaviour differences found. |
| Safari | Not tested | Not tested | Safari is not available on Windows. The iPad could not reach the dev server on this network (Windows Firewall blocks the port), so Safari could not be checked. Tablet width was verified in Chrome's responsive mode instead. |
| Edge (latest) | Pass | Pass | No differences from Chrome, as expected on the same engine. |

## Defects

Any step that fails is filed as its own Issue with the step number, the browser and width, what was expected (the US
check) and what happened. No new scope is added in #31 (plan Section 3.5).

## Results

### Scripted run

**15/15 steps pass, no defects found.** The script's steps are numbered differently from the manual steps; match them by the US column. Full server suite: 582/582 (25 suites).

| Step | US | Checked |
|---|---|---|
| 1 | US-01 | Wrong password and unknown email refused alike (401); valid sign-in returns token, project list loads; no token is 401. |
| 2 | US-08 | Lead creates the project and is lead; join code is 6 digits; no token is 401. |
| 3 | US-15, US-08 | Wrong code refused (400), no account made; right code creates the member, only on that project; repeat join 409; outsider gets 404 with no project data. |
| 4 | US-14 | Lead also joins a second project by code: listed as lead on A, member on B; each project shows only its own team; cross-project calls refused. |
| 5 | US-02 | Both profiles saved and still there after signing in again; editing someone else's is 403. |
| 6 | US-09, D6 | Member refused upload, notes and extract (403), outsider 404, Gemini never called for them. Lead uploads both documents and notes; extraction returns drafts and the Gemini prompt contains the notes, assignment and syllabus. |
| 7 | US-10 | Lead edits, adds, drops and accepts; the saved list is exactly what is returned; member refused. |
| 8 | US-12 | Two milestones with distinct dates, listed in date order; member refused. |
| 9 | US-11 | Proposal shows assignee and reason per task; nothing assigned before acceptance; reassign marked; member refused propose, reassign and accept (403, the negative check); after accept every task has exactly one milestone. |
| 10 | US-03 | Member's task shows objective, milestone, due date and reason. |
| 11 | US-04 | Member sets status and attaches a link and a file; author and server time saved (a client time is ignored); lead sees them and downloads the same bytes; lead can't change the member's status. |
| 12 | US-13 | Team view lists every member's open and completed tasks per milestone with evidence links that download. |
| 13 | US-06 | Post and one-level reply, each with author and server time, visible to both. |
| 14 | US-07 | File under its milestone with uploader and time; member downloads the same bytes; outsider 404. |
| 15 | US-05 | Deadline job reminds only the member with an incomplete task on the milestone 3 days ahead, naming task and date; mark-read works only for its owner. |

Notes: in the script the lead is "Priya", the member "Mia", and an outsider "Omar" (only the lead and outsider accounts are written straight to the database, as seeding would). Milestone dates are in 2099 because proposing uses the real clock. The disclosure (RC-08) is on the client and is checked in the manual run and in `CourseDocuments.test.jsx`.

**The run can fail:** with the lead check removed from accepting the allocation, 5 steps failed; with the deadline job also reminding about completed tasks, step 15 failed. Both changes were reverted.

### Manual run

Completed by the owner (14 December 2026). All 16 steps pass, no defects found.

- Step 8 (the member opening a lead-only page by its address) returns the D6 refusal screen naming the lead, with no controls.
- Step 16 fires the deadline reminder for the member with the unfinished task and not for the lead, whose tasks on that milestone are complete.
- RC-10: Chrome, Firefox and Edge pass at both widths. Safari is untested and is recorded as a known limitation above.
