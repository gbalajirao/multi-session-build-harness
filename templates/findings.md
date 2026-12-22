# Findings

Every finding has an id from its session's range, a severity, an owner and a status. Closed
findings are archived by tidy after a few days.

| Id | Severity | Found by | Owner | Plan item | Status | What |
| -- | -------- | -------- | ----- | --------- | ------ | ---- |

Severity: **high** blocks a release and is fixed at once, outside the review budget; **medium**
is fixed before its plan item is ticked; **low** rides the next planned push.

Log a question only the owner can answer as a decision finding. Carry on with the default unless the
rules require the owner's approval first. Changes to the gate, security, money or anything
irreversible always require prior owner approval.
Record the default and its cost.
