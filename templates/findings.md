# Findings

Every finding has an id from its session's range, a severity, an owner and a status. Closed
findings are archived by tidy after a few days.

| Id | Severity | Found by | Owner | Plan item | Status | What |
| -- | -------- | -------- | ----- | --------- | ------ | ---- |

Severity: **high** blocks a release and is fixed at once, outside the review budget; **medium**
is fixed before its plan item is ticked; **low** rides the next planned push.

A **decision finding** is a question only the owner can answer. It records the default the build
carries on with.
