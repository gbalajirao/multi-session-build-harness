# Contribution rules: the generic core

These are the rules of the private project with its product and its history taken out. They are
written once, here. The page an agent reads first (`AGENT-NOTES.md`) points at them and repeats
none of them.

## Principles

1. Nothing reaches main unread, unchecked or unrecorded.
2. A rule that a script can enforce is enforced by a script. A rule that only a person can keep
   is written where that person will read it.
3. Records outlive sessions. If it matters tomorrow, it is in a file on main today.
4. The owner decides. A session gives a default and its cost, then carries out the decision.
5. Verification is the expensive part. Never run a check that cannot change the answer, and never
   skip one that can.

## The gates

| Gate | Rule                                                                                                   |
| ---- | ------------------------------------------------------------------------------------------------------ |
| C1   | **Review.** One fresh reviewer per push, full or light by risk; one verification; trailers on every commit |
| C2   | **Gate.** The hooks run on every commit; the full check passes before every push; a change to the gate is a security change, reviewed as one and approved by the owner first |
| C3   | **Findings and decisions are files.** Every finding has an id, a severity, an owner and a status. Every decision of the owner's is logged before it is acted on |
| C4   | **Database writes.** (Your project's write rules go here.)|
| C5   | **Test doubles behave like production.** Where tests use an in-process database, anything concurrency-sensitive also gets a test on the real one before money or sign-in relies on it |
| C6   | **Money rules are stated** once, in the rules, not rediscovered in code review                         |
| C7   | **Money tests** ship with the code and are never deleted without a finding                             |
| C8   | **Migration tests** ship with the migration                                                            |
| C9   | **A refactor changes no behaviour**, and says so                                                       |

C4 to C8 are the private project's own; keep the slots and write yours.

## How work moves

- **Trunk-based.** Commits go to main through the push script. No long-lived branches, no pull
  requests between sessions. Half-finished work sits behind a flag.
- **An agent commits only when asked**, and pushes one plan sub-item or half a day of work at a
  time.
- **The fast check is the inner loop; the full check is the gate.**
- **Tests and observability ship in the same change as the code.**
- **Documents change with the code.** A push that changes behaviour changes the document that
  describes it.
- **Dependency updates are taken by hand**, in reviewed commits.
- **Reviewed history is never rewritten.** No rebase, amend or force-push of a pushed commit. The
  hooks are never skipped.
- **No unawaited work, no silent drops.** Failures are reported or quarantined.

## Changing the rules

- Only the operations lead edits the rules, and only on the owner's logged decision.
- A change to a gate file says so in its commit and takes the security read.
- A temporary rule carries its end date in the text and in the script that enforces it, with a
  short list of what reverts when it lapses.
- When the rules have grown by amendment for a few weeks, compact them: fold each amendment into
  the sentence it changed and keep a map from old numbers to new homes.

## Coordination between sessions

Rules 14 and 15 use numbering specific to this reference.

1. **Identity.** A session writes its letter to an untracked file before anything else.
2. **Rebase before push, never after.**
3. **Reviews survive a clean rebase**, through the patch id.
4. **Finding ids** come from the session's own range.
5. **Shared files take append-style edits.**
6. **Decisions.** Each session logs its own open questions as decision findings; once a day the
   operations lead gives the owner one list.
7. **Periodic reviews** are run by the operations lead for the whole repository.
8. **A plan item is ticked** by the session that owns it, once its tests pass on main.
9. **The inbox** has one section per session, stays under a few hundred lines, and is archived by
   tidy.
10. **Heartbeat.** A Status line at every push and at least every two hours.
11. **A degraded container stops** and is replaced.
12. **Silent and stuck sessions are unblocked actively.** A session waiting on another schedules
    its own check-in, at most two hours ahead.
13. **Write ahead.**
    Record the owner's words verbatim and push the entry before acting. Replace only prohibited
    values such as secrets, real phone numbers, personal identifiers and account or provider IDs
    with `[redacted: <kind>]`. Note each redaction in the Status line.
14. **Defaults.**
    Log a question only the owner can answer as a decision finding. Carry on with the default unless
    the rules require the owner's approval first. Changes to the gate, security, money or anything
    irreversible always require prior owner approval.
15. **Succession.**
    A successor continues ordinary open work from the log without asking again. For gated actions,
    the successor must obtain fresh approval from the owner in its own session.

## Security floor

- No secrets, tokens, account ids or personal identifiers in the repository, in fixtures or in a
  session thread.
- Untrusted input goes through a versioned decoder; failures are quarantined, never dropped.
- No session holds cloud credentials. A person applies.
- The secret scan runs before every commit and on every work-in-progress push.

## What is enforced, and what is not

Keep a table at the end of your rules with one row per rule: enforced by which script, or "by
review only", or "not yet". It is the most honest page in the file, and the first one a new
session should distrust.
