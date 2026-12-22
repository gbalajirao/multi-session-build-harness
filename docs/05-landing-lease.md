# 5. The landing lease

## The problem it solves

Two sessions each pass the full check on their own tree and push within minutes of each other.
Both pushes are honest and the combined tree was never checked. With a check of 25 to 40 minutes
and several sessions this happens daily. The lease makes landing a turn: one session at a time
rebases onto main, checks the combined tree and pushes.

## How it works

The lease is a branch on the remote that holds no files. Its history only grows. Each commit has
the empty tree and a one-line message:

```
lease <letter> <session> <taken> <expires>
release <letter> <session> <at>
wait <letter> <session> <at>
unwait <letter> <session> <at>
```

Ownership and queue positions use the pair of role letter and opaque run ID. Generate once
per clone with `node scripts/lease.mjs new-id`. The command exclusively creates `.harness-id`
(mode 0600). Keep the file local. A new shell reads it automatically. A copied pair cannot
identify its real user, so this protocol assumes cooperating writers.

The newest `lease` or `release` line says who holds it. Taking or releasing is one commit pushed
without force, so when two sessions race, the second push is refused as not a fast-forward. That
refusal is the compare-and-swap. No lock server, no database: only git.

Times come from the lines, never from commit dates. A line dated more than five minutes ahead of
the reader's clock is treated as unreadable.

## Reusing a clone

The private build gave each replacement a fresh clone in a new container. The following
procedure is a reference addition for teams that must reuse a clone.

1. Stop the outgoing worker, scheduled jobs and lander. Keep the existing role and ID.
2. Check `node scripts/lease.mjs status`. If the run holds the lease, use `release`. If it
   is waiting, use `unwait`. Run those commands with the original identity.
3. Run `node scripts/lease.mjs rotate-id` from the primary checkout. It checks origin and
   refuses to replace an ID holding the lease or waiting in the queue, even under another
   letter. A failed remote read leaves the file unchanged.
4. Record the new letter, start time and ID, register the successor and check its work afresh.
   Never copy the old ID to another clone.

A normal shell restart needs none of these steps. CLI claims and identity changes share
a local lock in the common Git directory. If a process dies with `harness-id.lock` present,
verify the recorded process has stopped and inspect the lease before clearing the stale lock.

## The numbers

| Limit                         | Value                | Why                                                         |
| ----------------------------- | -------------------- | ----------------------------------------------------------- |
| A lease lasts                 | 40 minutes           | One rebase and most of a full check; a slower check renews  |
| Renewal                       | Once, to 80 minutes  | A slow check should not lose its turn; a dead holder should |
| A waiter's turn               | 2 minutes            | A live lander polls every 20 seconds; a dead one is skipped |
| A wait stays live             | 4 hours              | After that the session is assumed gone                      |
| Ready to join                 | Checked tree at most 3 code commits behind main (tidy commits not counted); if any landed since, its base was committed under 130 minutes ago | Keeps half-ready work out of the queue |
| Misses before the watchdog flags it | 3              | Its lander is probably dead                                 |

## The queue

A take refused because another session holds the lease, or is owed it, appends a `wait` line for
a session that is ready and has no live wait. While the lease is free it is reserved for the first live
waiter, which has two minutes to take it. A waiter that lets its turn pass has missed: the
reservation moves to the next, and the one that missed queues again behind those already waiting.
Polling never extends a turn.

A session joins only when ready: its marker must record a pass for the tree it wants to land, on
a main that is recent. This is readiness, not trust. After the rebase the lander checks the
combined tree under the lease, unless the rebase brought in only commits that cannot change the
check's result; then the earlier check stands. The full check itself writes the marker, so on that
one path the marker is also what the landing rests on.

## The lander

Waiting for a turn used to occupy the session. Now a detached process waits instead: it holds its
own worktree, polls the lease, takes the turn, rebases, re-checks if it must, pushes, and
releases. The session moves to its next item and reads the lander's log when it finishes. The
lander renews the lease, once, before a check that would outlive it and before the push when
little is left.

## Design limits

- A process killed outright cannot release. The lease then stays held until it expires, up to 40
  minutes later. Every other exit tries to give it back and confirms that on a re-read; if the
  release itself fails, the log says so and the lease expires by itself.
- The lease orders landings. It does not make them fast. When main moves under a waiter, the
  waiter's check runs again; the list of paths that cannot change the verdict is what keeps that
  from happening on every documentation push.
- Anything that must not see main move (a release cut, for example) has to take the lease too, or
  tell the sessions to hold. Messages between sessions are too slow to rely on for that.
- The hooks accept an unreviewed commit only on the lease branch, only with the empty tree, and
  only with one of the four line shapes. A lease-shaped message anywhere else is refused.
