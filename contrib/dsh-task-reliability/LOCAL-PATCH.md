# Local patch for dsh-task-reliability 0.4.14

This directory is the MIT-licensed `dsh-task-reliability@0.4.14` distribution
with the following local changes:

- `lib/verify.js`: completion-check feedback and its fallback now call
  `agent.steer(...)` instead of `agent.followup(...)`, so the verification
  notice is interleaved directly into the running agent instead of queued for
  a later turn.
- `lib/index.js`: release the root-scoped HTTP route during teardown and clear
  a stale `/task-reliability/api` prefix before re-registering, fixing plugin
  hot-reload failures.
- `README.md` and comments: describe the `steer` behavior.

The upstream package version remains `0.4.14`; the `dsh-continuous-mode`
package version remains `1.10.1`.
