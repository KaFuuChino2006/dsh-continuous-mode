# Local patch for dsh-task-reliability 0.4.15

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

The local companion patch is versioned `0.4.15`; the `dsh-continuous-mode`
package version is `1.10.2`.
