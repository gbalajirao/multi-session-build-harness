# 1. How a change reaches main

One person decides. Several AI coding sessions build, each in its own container and its own clone.
Nobody watches each commit. This note follows one change from a session's editor to the main
branch.

## The path

1. **Write and review.** The session makes the change and starts a fresh reviewer: a subagent
   that has seen none of the work, given the review brief and the diff. It answers APPROVE or
   REJECT with findings. Depth follows risk (see `04-review-rules.md`).
2. **Commit.** The required check in step 3 can run before or after this step. Record
   the review verdict and scope in the commit. Two Git hooks run.
   - `pre-commit` runs the secret scan, a lint that refuses test dates close to the real clock,
     and the fast check (build of the libraries, lint, format, typecheck, the core unit tests).
   - `commit-msg` runs `check-review.mjs`, which refuses a commit without its review trailers:
     `Reviewed-by` (who read it), `Review-tree` (the tree read) and `Review-patch` (a patch id of
     the diff read). The patch id is what lets a review survive a clean rebase.
3. **Check.** Run `check-local.mjs` on the staged tree before committing or on the
   committed tree afterwards. The full check covers build, lint, formatting, types, unit and
   end-to-end tests, security scans and any required database race tests. One check runs per
   container at a time. A pass writes a local marker naming the checked tree and base revision.
   If checked before commit, `git write-tree` must match the resulting commit's `HEAD^{tree}`.
   The push refuses a tree without a matching pass. A sentence in the commit cannot supply it.
4. **Queue.** The session starts the background lander (`land.mjs`) and goes on to its next item.
   The lander copies the commit into a worktree of its own and joins the queue only if the marker
   says that tree passed on a recent enough main.
5. **Land.** The queue is the landing lease (`05-landing-lease.md`). Holding it, the lander
   rebases onto main, reinstalls dependencies, and decides whether the earlier pass still stands:
   if every commit the rebase brought in is on a list of paths that cannot change the check's
   verdict, it does; otherwise the check runs again on the combined tree, on whichever lane that
   tree then qualifies for (below). Then `push.sh` checks the lease, the marker and the day's
   limits once more, `tidy.mjs` adds one generated commit on top, and both go to main. The lease
   is released.
6. **After.** The session pulls main. A failed rebase, check or push releases the lease and says
   why. Nothing lands half way.

## Lanes: how much checking a push needs

Not every push needs the full check. A small module picks a lane from what the diff touches:

- **Docs lane.** Appends to the decisions log, the inbox, the findings file and plan prose get
  formatting, link, findings and secret checks only.
- **Scripts lane.** Changes to tooling that the application's build and tests do not read get
  lint, formatting, the script tests and the scans.
- **Full check.** Everything else.

Two rules keep the lanes honest. The lane is chosen by main's copy of the lane code, never by the
pushed tree's own copy, so a push cannot widen its own lane. And the files that choose or run a
lane are a computed list that every lane refuses: changing one always takes the full check, a
full review, a security review and the owner's approval first.

## What is written down

| Record               | Holds                                                    | Written by                   |
| -------------------- | -------------------------------------------------------- | ---------------------------- |
| Decisions log        | Verbatim decisions with redaction markers, channel and status  | A session, before it acts    |
| Inbox                | Requests between sessions and each session's Status line | Sessions; tidy archives      |
| Findings             | Review findings: id, severity, owner, status             | Sessions and reviewers       |
| Commit trailers      | Reviewer, verdict, reviewed tree and patch             | Sessions; the hooks check    |
| Metrics              | One row per push: durations, waits, why a check re-ran   | `tidy.mjs`, from git alone   |
| Health, reviews due  | Each session's last push; which periodic review is due   | `tidy.mjs`                   |

Tidy is a script with no agent in it. Its output is a function of one commit and one pinned
instant, so a tidy commit can be verified by running the parent's copy of tidy again and
comparing bytes. That is why it needs no review.

## Known edges

- A lander killed outright by a container restart can leave the lease held until it expires.
- A raw `git push` gets past all of this. The rules forbid it, the agent settings allow only the
  landing command, and branch protection on main is the real guard.
- The marker proves a tree passed. It does not prove the check was the right check; that is what
  the lane rules and the review of gate changes are for.
