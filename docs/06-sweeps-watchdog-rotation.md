# 6. Sweeps, the watchdog and rotation

The harness has no supervisor process. It has a clock.

## Sweeps

Twice a day, at fixed hours, Session A wakes and does the same things in the same order:

1. `sweep-check.mjs`: a deterministic read of main. It fails closed on a stale fetch, a
   decision left unacknowledged, or a review that is due.
2. The watchdog, in full.
3. Whichever periodic review is due (see `04-review-rules.md`).
4. The owner's list: what is waiting on a decision, each with a default and its cost.
5. In the evening sweep, the repository cleanup: merged branches, documents that drifted from the
   code, one commit as the cycle's marker.

Between sweeps Session A parks. A model drafts the manual parts of the sweep; the deterministic
parts are scripts.

## The watchdog

Every two hours a scheduled wake runs the quick watchdog and exits unless something is wrong. It
reads only main and the lease branch, and flags:

| Signal                                             | Threshold                 |
| -------------------------------------------------- | ------------------------- |
| A session with no push and no Status line          | 2 hours                   |
| A builder with no landing                          | 8 hours                   |
| The operations lead missing a sweep                | The sweep after           |
| A decision logged but still only "received"        | 2 hours                   |
| A waiter that has missed its turn on the lease     | 3 times                   |
| A session in the queue with a free turn untaken    | 1 hour                    |
| A session alive too long (reported, not an alarm)  | 50 hours                  |
| A session blocked on the owner                     | At once, on the alert list |

A flagged session is read live before it is reported. The watchdog's job is to unblock, not to
log: the operations lead messages the stuck session, or tells the owner the same hour.

Each session also posts a Status line at every push and at least every two hours, in the inbox's
Status section, which is what the watchdog and tidy read.

## A degraded container detects itself

The full check starts the test database once cold, then five times warm, and judges the median
of the warm starts against a fixed limit. A container over the limit stops and asks to be
replaced. A slow container that keeps working costs more than a fresh one.

## Rotation

A session is replaced at its second evening sweep, about 48 hours after it started.

Why: a long conversation folds into summaries. The facts survive the fold and the judgement
thins; the session starts working from its own notes about its notes. The signs are a repeated
mistake, a stale claim, or a question the record already answers.

How:

1. The outgoing session finishes or parks its open item, reviewed, on a named branch.
2. It writes its handoff (see `03-session-start-and-handoff.md`).
3. A new container reads the first page, takes the letter, and is listed in the rotation log.
4. The outgoing session disables its scheduled tasks and stops.

The same applies to the operations lead, and to any advisor the owner keeps. A session that falls
under its throughput thresholds is replaced early.
