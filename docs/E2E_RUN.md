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
- **Deadline notification:** the job runs when the API starts and then daily at 06:00 UTC. In step 8, give one
  milestone a due date **3 days from today (UTC)**, and restart the API after step 12 to run the job.

### Steps

Mark each step Pass or Fail. On a fail, note what you saw, then file an Issue (see "Defects" below).

| # | Who | Do this | Pass if (US check) | US |
|---|---|---|---|---|
| 1 | Lead | Sign in as Maya with a wrong password, then the right one. | The wrong password is refused with an error; the right one opens Your projects. | US-01 |
| 2 | Lead | **+ New project**: name and course, **Create project**. Open it, then **Invite Team Members**. | Maya is lead on the new project; a 6-digit join code is shown and **Copy code** copies it. | US-08 |
| 3 | Member | Signed out, on the sign-in screen choose **Join your team**. Enter a wrong code first, then the right code with a new name, email and password. **Join team**. | The wrong code is refused with an error. The right code creates the account and opens the project as a member, and only that project. | US-15, US-08 |
| 4 | Member | Sign out, sign in again with the new account. Also sign in as Priya and confirm she can't see the new project. | The new member reaches their dashboard. Priya's project list doesn't include it, and opening its address shows "Project not found. It may not exist, or you may not be on its team." | US-01, US-08 |
| 5 | Lead | **Your projects**. | Maya sees the new project as lead and "Energy report" as member; opening each shows only that project's data. | US-14 |
| 6 | Both | **Skill Profile**: add two strengths and one skill to practise. Sign out and back in. | Both profiles are still there. | US-02 |
| 7 | Lead | **Upload Course Documents**: read the disclosure above the extract button, upload the syllabus and the assignment, add professor's notes, **Save notes**, then extract. | The disclosure names Google's Gemini API, the documents and the notes, before anything is uploaded. Both files are listed. A list of draft objectives appears for review. | US-09, RC-08 |
| 8 | Member | Open the address of **Upload Course Documents** (or **Proposed Allocation**) for the project. | The member sees the refusal screen (D6): "Only the team lead can open this page.", naming Maya as the lead, and no controls. **This is the negative check.** | D6 |
| 9 | Lead | **Learning Objectives**: edit one, add one, delete one, accept. | The saved list matches the edits. | US-10 |
| 10 | Lead | **Milestones**: add two milestones with different due dates, one of them 3 days from today (UTC). | Both are listed in date order. | US-12 |
| 11 | Lead | **Proposed Allocation**: **Propose allocation**. Check the member's **My Tasks**. Reassign one task, then **Accept allocation**. | Each task shows its assignee and a reason. Before accepting, the member has no tasks. The reassignment shows "Reassigned by you". After accepting, every task is under exactly one milestone. | US-11, US-12 |
| 12 | Member | **My Tasks**, then **Open task** on one task. Set a status, attach a link, then attach a file and mark it complete. | Each task shows milestone, due date and allocation reason. Task detail opens. Each update shows the member's name and time, and the lead sees the same on that task. | US-03, US-04 |
| 13 | Lead | **Team Progress**. | Every member is listed with open and completed tasks per milestone, with links to their evidence. | US-13 |
| 14 | Both | **Discussion Board**: member publishes a post, lead replies. | Both see the post and the reply, each with author and time. | US-06 |
| 15 | Both | **Shared Files**: lead uploads a file under one milestone; member downloads it. | The file is under that milestone with uploader and time, and the member's download opens the same file. | US-07 |
| 16 | Member | Restart the API (runs the deadline job). Reload, open the notifications button in the top bar, follow the reminder. | A reminder names the incomplete task and the milestone date, and opens that task. A member with no incomplete task on that milestone gets none. | US-05 |

### RC-10: browsers and widths

Run the steps above (or at least steps 1, 2, 3, 7, 11, 12 and 16, the primary flows) in each browser at desktop width
(1280 px or wider) and tablet width (about 768 px; use the browser's responsive mode or resize the window).

| Browser (version) | Desktop result | Tablet result | Notes |
|---|---|---|---|
| Chrome ( ) | | | |
| Firefox ( ) | | | |
| Safari ( ) | | | |
| Edge ( ) | | | |

## Defects

Any step that fails is filed as its own Issue with the step number, the browser and width, what was expected (the US
check) and what happened. No new scope is added in #31 (plan Section 3.5).

## Results

### Scripted run

Filled in when the run is committed.

### Manual run

Pending the owner.
