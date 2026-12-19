# Local patch for dsh-task-reliability 0.4.17

This directory is the MIT-licensed `dsh-task-reliability@0.4.15` distribution
with the following local changes:

- `lib/verify.js`: completion-check feedback and its fallback now call
  `agent.steer(...)` instead of `agent.followup(...)`, so the verification
  notice is interleaved directly into the running agent instead of queued for
  a later turn.
- `lib/index.js`: release the root-scoped HTTP route during teardown and clear
  a stale `/task-reliability/api` prefix before re-registering, fixing plugin
  hot-reload failures.
- `lib/verdict.js`, `lib/verify.js`, `lib/events.js`, `lib/index.js` and
  `lib/util.js`: completion reports now distinguish `pass`, `blocking` and
  `advisory`. Optional polishing notes marked `advisory` close the task
  silently instead of steering the agent into another round. Blocking findings
  still use `agent.steer(...)`; the legacy `done` format remains supported.
  Set `verifyAdvisorySilent` to `false` to restore strict feedback for
  advisory notes. The setting defaults to `true`.
- `lib/client.js`: add the 「静默可选建议」 settings switch and its English
  counterpart.
- `lib/events.js` and `lib/store.js`: make goal auto-tracking idempotent.
  Auto tasks now record their `goalId`; tracking only registers an active,
  armed goal and never creates another task after a `done`, `failed`, or
  other terminal task for the same goal. Legacy tasks without `goalId` are
  scoped by creation time and active legacy tasks are linked on first sight.
  This prevents repeated continuation messages after a task has ended.
- `README.md` and comments: describe the `steer` behavior.

### 0.4.16 — native Goal binding for automatic wakeups

- `lib/goal-guard.js` and `lib/events.js`, `lib/verify.js`: automatic tasks are
  now fail-closed followers of one live native Goal. Before steering,
  verifying, resuming, waking from the stall watchdog, or handling task
  status, the companion checks that the Goal is still `active` and `armed`.
  Completed Goals close their task as `done`; paused, disarmed, replaced,
  missing, or unbound legacy auto tasks stop as `paused` without wakeups.
  Manual tasks and already-resident reviewer checks are not bound by this rule.
- `lib/verify.js`: startup/reload reconciliation also checks live agents for
  already-woken automatic tasks (`resumeAt != 0`) and retires stale ones,
  instead of leaving them `active` forever in the task ledger.
- Regression coverage: `test/task-reliability-goal-guard.test.mjs` and the
  full 41-test suite cover these stop conditions.

### 0.4.17 — yield to continuous mode ownership

- `lib/goal-guard.js`: publish/read the process-wide
  `dsh.continuous-mode.ownership.v1` registry and add
  `continuousModeOwnsSession()`. Auto-task gating now fails closed with
  `reason: 'continuous-mode'` while the session is owned by continuous mode;
  manual tasks remain independent.
- `lib/events.js`: an owned session retires a pre-existing automatic task once
  (`stopReason: 'continuous-mode'`) and never registers another duplicate task.
- `lib/verify.js`: every automatic verification/wakeup path preserves the
  `continuous-mode` stop reason instead of misreporting a missing Goal.
- `test/task-reliability-ownership.test.mjs`: covers root-service registration,
  stale-entry isolation, manual-task independence, and owned-session
  de-duplication.

The local companion patch is versioned `0.4.17`; the `dsh-continuous-mode`
package version is `1.13.1`.
