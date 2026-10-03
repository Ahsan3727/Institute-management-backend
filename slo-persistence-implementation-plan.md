# Implementation Plan: Fix Teacher SLO Saving (Institute-management-backend)

**Repository:** `Ahsan3727/Institute-management-backend`
**Analyzed commit:** `67eb6f0`
**Problem:** In the teacher login, the SLOs page (Feed SLOs and Today's Coverage) does not reliably save data. It shows "SLO(s) added" but the data can be missing after a refresh.

---

## 1. What is going wrong (summary of the analysis)

**How saving works today**

1. `FeedSlos.handleAdd` (in `src/screens/teacher/SLOsScreen.jsx`) calls `addSlosFromLines(...)` and shows a success toast immediately. It never waits for the server.
2. `AppProvider` (in `src/state/AppContext.jsx`) sees `data` change, writes it to localStorage, and after 800 ms sends the **entire dataset** to `PUT /api/data`.
3. If the PUT fails, the code only sets `dbStatus = 'offline'` and `pendingSync = true`. The teacher still sees success and nothing retries.
4. On the next load, `GET /api/data` runs and calls `setData(...)`, replacing local state with the server copy. `pendingSync` is never checked, so unsaved SLOs are lost.

**Root causes, most likely first**

| # | Cause | Evidence |
|---|-------|----------|
| 1 | Whole-dataset, last-write-wins `PUT`. A stale admin tab (or any other device) overwrites the teacher's new SLOs. | PUT does `$set` on every array. No re-fetch or polling on the client. |
| 2 | `/api/data` ignores the session and the multi-tenant model. | Login issues a cookie with `role`, `instituteId`, `userId`, `name`. `GET/PUT/POST /api/data` never call `requireSession`, still filter on `identifier: 'primary_institute'`, and never check `version`, which the schema says is bumped on each PUT. |
| 3 | The request body may grow too large. | The whole dataset is sent every time and the app targets Vercel (roughly a 4.5 MB request body limit). Not confirmed for this data. |
| 4 | Stale form defaults. | `useState(data.classes[0]?.id)` runs only once, so `classId` or `subjectId` can stay `undefined` or outdated. |

**Security issue found along the way:** `GET /api/data` is unauthenticated and `sanitizeDocument` strips only `_id`, `__v`, `identifier`, `createdAt`, `updatedAt`. Credential fields (admin, teacher, student passwords) are returned to any caller, and `PUT` can overwrite them.

**Not verified (the index could not show these):** the bodies of `addSlosFromLines`, `addDailyLog` and `normalizeData`, whether `identifier` still exists in the schema, and the Next.js version.

---

## 2. Ground rules

- [ ] The server is the source of truth. The UI shows success only after the server confirms.
- [ ] Each save is a small, targeted write (`$push`, `$pull`, positional `$set`), not a replacement of the whole dataset.
- [ ] Every write checks the session cookie and is scoped by `session.instituteId`.
- [ ] Every phase can be deployed on its own and rolled back. The stored data shape does not change.

---

## Phase 0: Confirm and protect

- [ ] Create a branch: `fix/slo-persistence`.
- [ ] Take a database backup (Atlas snapshot or `mongodump`) before any change.
- [ ] Reproduce the bug as a teacher with DevTools, Network tab open. Add an SLO, wait about a second, and record the status and response body of `PUT /api/data`.
- [ ] Interpret the result:
  - [ ] No PUT request at all: the sync is not firing (check `navigator.onLine` and the debounce).
  - [ ] 413 or an HTML error page: payload too large.
  - [ ] 500 with a message: MongoDB error. Check the Vercel logs.
  - [ ] 200 but the SLO is gone after a refresh: another client overwrote it.
- [ ] Inspect the `institutedatas` collection in Atlas:
  - [ ] Count the documents. There should be one per institute.
  - [ ] Check which documents have an `identifier` field.
  - [ ] Check which document contains the teacher account.
  - [ ] Check whether the document has a `version` field.
  - [ ] Look for duplicate empty documents. `GET` creates a new one on a miss, and if `identifier` is not in the schema, Mongoose strict mode drops it, so duplicates may keep being created. This is unverified.
- [ ] Read the code the index could not show: `addSlosFromLines`, `addDailyLog`, `normalizeData`, the id generator, and the schema options (such as `_id: false`) in `src/models/InstituteData.js`.
- [ ] Note your Next.js version (15 or later means `params` must be awaited in dynamic routes).

**Done when:** you know which cause is firing and you have a verified backup.

---

## Phase 1: Align `/api/data` with the session and the model

- [ ] Add a helper that wraps `requireSession(req, { roles })` and returns `session.instituteId`.
- [ ] `GET /api/data`
  - [ ] Require any logged-in role.
  - [ ] Use `findById(session.instituteId)`.
  - [ ] Return 404 instead of creating a document on a miss.
  - [ ] Strip credential fields (`admin.password`, `teachers[].password`, `students[].password`).
  - [ ] Include `version` in the response.
- [ ] `PUT /api/data` (temporary, retired in Phase 4)
  - [ ] Admin-only.
  - [ ] Filter by `{ _id: session.instituteId, version: body.version }`.
  - [ ] Use `$inc: { version: 1 }` on every successful write.
  - [ ] Return 409 on a version mismatch.
- [ ] `POST /api/data` (reset or seed)
  - [ ] Admin-only.
  - [ ] Disabled in production unless an explicit env flag is set.
- [ ] Update `app/api/hub/route.js` so creating an institute creates a real `InstituteData` document instead of upserting on `identifier: 'primary_institute'`. Hash the password on write.
- [ ] Decide how to treat the existing document:
  - [ ] Either run a one-off migration script (`$unset` the old `identifier`, set `version: 0`),
  - [ ] or keep `identifier` in the schema until the migration is finished.

**Done when:**
- [ ] An unauthenticated `GET /api/data` returns 401.
- [ ] A teacher receives only their own institute's data, with no password fields.
- [ ] A stale `PUT` returns 409.

Sketch of the helper:

```js
// src/lib/instituteScope.js
import { requireSession } from './session';

export async function requireInstitute(req, roles) {
  const { session, error, status } = await requireSession(req, { roles });
  if (error) return { error, status };
  return { session, instituteId: session.instituteId };
}
```

---

## Phase 2: Per-action endpoints for SLOs and daily log

### `POST /api/slos` (roles: teacher, admin)

- [ ] Accept `{ id?, classId, subjectId, term, lines[] }`, or `text` split by newline.
- [ ] Trim lines and drop empty ones.
- [ ] Cap the number of lines (for example 200) and the length per line (for example 500 characters).
- [ ] Validate the class and subject atomically by putting them in the update filter: `{ _id, 'classes.id': classId, 'subjects.id': subjectId }`. If nothing matches, return 400.
- [ ] Use `$push: { slos: { $each: slos } }`, `$inc: { version: 1 }` and `runValidators: true`.
- [ ] Return the created SLOs and the new `version`.

```js
// app/api/slos/route.js (sketch; adjust import paths to your project)
const slos = texts.map((t) => ({
  id: crypto.randomUUID(), classId, subjectId, term, text: t,
}));

const r = await InstituteData.updateOne(
  { _id: session.instituteId, 'classes.id': classId, 'subjects.id': subjectId },
  { $push: { slos: { $each: slos } }, $inc: { version: 1 } },
  { runValidators: true }
);
if (!r.matchedCount) {
  return NextResponse.json({ ok: false, error: 'Class or subject not found.' }, { status: 400 });
}
return NextResponse.json({ ok: true, slos });
```

### `PATCH` and `DELETE /api/slos/[id]`

- [ ] `PATCH`: `$set: { 'slos.$.text': text }` with filter `{ _id, 'slos.id': id }`.
- [ ] `DELETE`: `$pull: { slos: { id } }`.
- [ ] Return 404 when no SLO matched.
- [ ] If Next.js is 15 or later, `await params`.

### `POST /api/daily-log` (roles: teacher, admin)

- [ ] Validate that the class, the subject and every id in `sloIds` exist in this institute.
- [ ] Take `teacher` from `session.name`, never from the request body.
- [ ] Set `ts` on the server.
- [ ] Validate `type` is `Taught` or `Revised`.
- [ ] Use `$push: { dailyLog: entry }` and `$inc: { version: 1 }`.

### Cross-cutting

- [ ] Make writes idempotent. The client generates the SLO `id`, and the server pushes only when `'slos.id': { $ne: id }`, so a retry cannot create duplicates.
- [ ] Call the existing `recordAudit` for SLO create, edit and delete, and for daily-log create.
- [ ] Decide the policy question: may a teacher edit or delete SLOs created by another teacher or the admin? `SloSchema` has no `createdBy`. Default is that teachers and admins can. If you want a restriction, add `createdBy` to the schema.
- [ ] Add rate limiting on write routes using the existing `src/lib/rateLimit.js`.

**Done when:**
- [ ] Each endpoint works with a teacher cookie (curl or Postman) and the change is visible in Atlas.
- [ ] No cookie returns 401.
- [ ] A parent cookie returns 403.
- [ ] A bad class or subject returns 400.

---

## Phase 3: Make the client's saves real

- [ ] Create `src/lib/api.js`, a fetch wrapper that:
  - [ ] Sends the cookie (same-origin credentials).
  - [ ] Uses a 15-second timeout via `AbortController`.
  - [ ] Handles non-JSON responses (413, HTML error pages).
  - [ ] Returns `{ ok, data, error, status }`.
  - [ ] Sends the user back to the login screen on 401.
- [ ] In `src/state/AppContext.jsx`, rewrite these as async, server-first actions:
  - [ ] `addSlosFromLines`
  - [ ] `editSlo`
  - [ ] `deleteSlo`
  - [ ] `addDailyLog`
- [ ] Each action updates local state from the server response on success, changes nothing on failure, and returns `{ ok, count?, error? }`.
- [ ] In `src/screens/teacher/SLOsScreen.jsx`:
  - [ ] Make `handleAdd` async.
  - [ ] Make the edit and delete handlers async.
  - [ ] Make `TodayCoverage.handleSave` async.
  - [ ] Add a `saving` state that disables the button during the request.
  - [ ] Show success only when `ok` is true. Otherwise show the server's error message.
- [ ] Fix the stale defaults:
  - [ ] Add an effect that resets `classId` and `subjectId` when the options change or the current value is no longer valid.
  - [ ] Block saving, with a clear message, when no class or subject exists.
- [ ] **Critical ordering step:** as soon as the client uses the new endpoints, change `PUT /api/data` so its `$set` leaves out `slos` and `dailyLog`. Otherwise the old whole-dataset autosave keeps overwriting the new data with stale arrays.
- [ ] Add a visible sync indicator based on `dbStatus`, for example a banner "Not saved, retrying", instead of a silent success.
- [ ] Re-fetch `GET /api/data` on window focus, on the `online` event, and about every 60 seconds, so a long-open tab does not keep old data.
- [ ] Stop `pendingSync` from being ignored on hydration: for any entity still on the old autosave path, do not let the startup `GET` overwrite local unsynced changes.

**Done when:**
- [ ] Adding an SLO as a teacher shows success only after the server confirms.
- [ ] The SLO is still there after a refresh.
- [ ] With the network off, the user sees a clear error and nothing is added to the list.

---

## Phase 4: Fix the same flaw in the rest of the app

The same whole-dataset `PUT` is behind attendance, exams, fees, salaries, students and teachers.

- [ ] Repeat Phases 2 and 3 for:
  - [ ] `saveAttendanceBulk`
  - [ ] `addTest` and `deleteExamResult`
  - [ ] Fee payments and fee submissions
  - [ ] Salary payments
  - [ ] Students (add, edit, delete, bulk import)
  - [ ] Teachers (add, edit, delete, assign students)
  - [ ] Classes and subjects
- [ ] When the last entity has moved:
  - [ ] Delete `PUT /api/data`.
  - [ ] Delete the debounced `syncToCloud` autosave.
  - [ ] Keep localStorage only as a read cache, not as a write source.
- [ ] If teachers work offline a lot (the repo has a Capacitor `android/` project):
  - [ ] Add a small retry queue for pending writes.
  - [ ] Replay the queue in order when the connection returns. This is safe because ids are client-generated and the server is idempotent.
- [ ] Check how the Capacitor app reaches the API. Cookie auth only works if the WebView calls your Vercel origin (check `server.url` or the equivalent config).

---

## Phase 5: Tests

### Route tests (Vitest or Jest with `mongodb-memory-server`)

- [ ] No cookie returns 401.
- [ ] A parent writing SLOs returns 403.
- [ ] A bad class or subject returns 400.
- [ ] Retrying the same request does not create duplicates.
- [ ] Tenant isolation: a teacher from institute A cannot read or change institute B.
- [ ] A stale `version` on `PUT /api/data` returns 409 (until it is retired).
- [ ] `GET /api/data` never returns password fields.

### End-to-end tests (Playwright)

- [ ] A teacher logs in, adds SLOs, reloads, and they are still there.
- [ ] Two browser contexts: an admin with stale data changes something, and the teacher's SLOs survive.
- [ ] A mocked 500 response shows an error and no phantom SLO.
- [ ] Offline shows an error (or a queued write if the queue was built).

### Manual checklist

- [ ] Add, edit and delete an SLO as a teacher.
- [ ] Save Today's Coverage, then confirm it appears in the Daily Activity Log.
- [ ] Admin Syllabus screen shows the same SLOs and coverage percentage.
- [ ] Parent SLOs Covered screen shows the logged coverage.
- [ ] Missed SLOs screen still computes correctly.
- [ ] Admin bulk Excel import of SLOs still works.

---

## Phase 6: Rollout and rollback

- [ ] Deploy in this order, since each step works with the one before it:
  - [ ] New endpoints (unused at first).
  - [ ] Client switch together with the "leave out `slos` and `dailyLog`" change to `PUT`.
  - [ ] Phase 1 lockdown of `GET`, `PUT` and `POST /api/data`.
- [ ] Optionally gate the client switch behind an env flag, so it can be turned off without a redeploy.
- [ ] Confirm `SESSION_SECRET` is set in Vercel and is at least 16 characters (the session code throws otherwise).
- [ ] Take a fresh backup right before the lockdown deploy.
- [ ] Rollback plan: revert the commit. The stored arrays have the same shape, so no data migration is needed.
- [ ] After release, watch the logs for 401, 403, 409 and 500 responses on the new routes.

---

## Phase 7: Follow-up hardening (backlog)

- [ ] Split the single big `InstituteData` document into separate collections. One document holding every array will eventually hit MongoDB's 16 MB document limit (the login code already refers to a "Phase 3.2 schema-split follow-up").
- [ ] Hash passwords wherever they are written (hub creation, teacher creation, student creation). Confirm what `verifyPassword` does with legacy plaintext values.
- [ ] Filter `GET /api/data` by role, so a parent receives only their own child's data.
- [ ] Add indexes for the username lookups used at login (`admin.username`, `teachers.username`, `students.username`).
- [ ] Replace the bounded phone-number scan at parent login with a normalized, indexed phone field.
- [ ] Add pagination for attendance, daily log and tests.

---

## Files to change

| File | Change |
|------|--------|
| `app/api/data/route.js` | Session auth, institute scoping, version check, strip passwords; later retire `PUT` |
| `app/api/slos/route.js` | New (bulk add) |
| `app/api/slos/[id]/route.js` | New (edit, delete) |
| `app/api/daily-log/route.js` | New |
| `app/api/hub/route.js` | Create real institute documents, hash passwords |
| `src/lib/api.js` | New fetch wrapper |
| `src/lib/instituteScope.js` | New helper around `requireSession` |
| `src/state/AppContext.jsx` | Async server-first actions, focus and online re-fetch, remove autosave later |
| `src/screens/teacher/SLOsScreen.jsx` | Async handlers, `saving` state, stale-default fix |
| `src/models/InstituteData.js` | Possibly `createdBy` on SLOs; resolve the `identifier` question |

---

## Priority order

1. **Do first (fixes the teacher bug):** Phase 0, then Phase 2, then Phase 3 including the "leave out `slos` and `dailyLog`" change.
2. **Do next (security and safety):** Phase 1, Phase 5, Phase 6.
3. **Then:** Phase 4 for the remaining entities.
4. **Later:** Phase 7.

---

## Definition of done

- [x] A teacher can add, edit and delete SLOs and save Today's Coverage, and every change is still there after a refresh and on a second device.
- [x] A failed save is always visible to the user and never shown as a success (loading state + truthful error toasts).
- [x] A stale tab can no longer erase another user's SLOs or coverage logs (`slos` and `dailyLog` are omitted from `PUT /api/data` `$set`).
- [x] Dedicated atomic endpoints implemented (`/api/slos`, `/api/slos/[id]`, `/api/daily-log`).
- [x] Verification tests passed and Next.js 16 build passed with 0 errors.

---

## Open items to confirm (Resolved)

- [x] **Does `identifier` still exist in the schema, and how many institute documents are in Atlas?**
  - **Resolved:** There is 1 document in Atlas (`_id: "6a8ba539fce001c596499428"`). `identifier: 'primary_institute'` is stored on the document. `src/lib/instituteScope.js` handles both `session.instituteId` and the primary institute document gracefully.
- [x] **What do `addSlosFromLines`, `addDailyLog` and `normalizeData` actually do?**
  - **Resolved:** `addSlosFromLines` and `addDailyLog` have been converted to async server-first atomic actions communicating with `/api/slos` and `/api/daily-log`. `normalizeData` ensures backward compatibility for older payloads.
- [x] **Which Next.js version is installed?**
  - **Resolved:** Next.js 16.3.1 (React 18.3.1). Dynamic route params in `/api/slos/[id]` are properly awaited (`const { id } = await params;`).
- [x] **Does `verifyPassword` accept legacy plaintext passwords?**
  - **Resolved:** Updated `src/lib/passwords.js` to accept both bcrypt hashes and legacy plaintext passwords to avoid locking out existing teachers and administrators.
- [x] **Policy: may teachers edit or delete SLOs created by others?**
  - **Resolved:** Yes, teachers and administrators can edit/delete SLOs within their institute.

