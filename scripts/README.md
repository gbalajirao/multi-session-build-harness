# The scripts

## In this folder

| File                          | What it does                                                                                    | Imports that are not in this folder |
| ----------------------------- | ----------------------------------------------------------------------------------------------- | ----------------------------------- |
| `lease.mjs`                   | The landing lease: take, wait, release, status; the queue and the two-minute turn; readiness    | none                                |
| `land-inputs.mjs` | Refresh the four local inputs in the dedicated landing worktree | none |
| `land.mjs`                    | The background lander: its own worktree, waits for its turn, rebases, re-checks if needed, pushes | `check-lock`, `race-push`         |
| `harness.config.example.json` | The main limits the scripts carry as constants, in one place. The scripts do not read it        |                                     |
| `../hooks/*`                  | `pre-commit`, `commit-msg`, `pre-push`: three hook entry points                                    | the scripts they call, listed below |

Read `lease.mjs` first. Its head comment is the specification, and the comment beside
`READY_BEHIND` is a worked example of how two of its limits were sized from one day's landings.

`land.mjs` calls `push.sh`, the full check and `base-gate.mjs` as child processes, and also needs two
small helpers. None of these helpers is in this folder:

- `check-lock`: one full check per container at a time.
- `race-push`: which commits need the tests that run on a real database.
- `base-gate` and `fast-path`: pick the lane, and decide whether a check still stands after a
  rebase.
- `log-rebase`: resolves an append conflict in the decisions log.

## Described in the notes, not yet in this folder

| Script                | What it does                                                                                       |
| --------------------- | -------------------------------------------------------------------------------------------------- |
| `push.sh`             | The only way to main: rebase unpushed commits, require a passed check and the lease, tidy, push    |
| `check-review.mjs`    | The review gate behind the `commit-msg` hook; also walks history and counts review units           |
| `check-local.mjs`     | The full local check, its lanes, its marker, and the test that a container is not degraded         |
| `tidy.mjs`            | The generated commit on every push: archives, tables, health, reviews due, the review budget       |
| `watchdog.mjs`        | The two-hourly health read: silent, stuck, overdue and long-lived sessions; the owner's alert list |
| `sweep-check.mjs`     | The deterministic start of each sweep                                                              |
| `review-triggers.mjs` | When each periodic review is due                                                                   |
| `precommit.sh`        | What the `pre-commit` hook runs: the secret scan, a lint on test dates, the fast check             |
| `wip-scan.mjs`        | The secret scan the `pre-push` hook runs on a work-in-progress branch                              |

`docs/` describes what each of these does and why. Until they are added, write your own from the
notes; the lease and the review trailers are the two parts most worth taking first.

## What to change in the two scripts

1. **Names.** `harness/lease` and `harness/land` are the branches. Ignore `.harness-session`,
   `.harness-born`, `.harness-id`, `.harness-id.new` and `.harness-check` in each checkout.
2. **Run identity.** Generate once per clone with `node scripts/lease.mjs new-id`. This creates
   `.harness-id` exclusively with mode 0600. Use the printed ID in the register. New shells
   read the file automatically. The lander checks the role and ID before copying them into its
   worktree. See [clone reuse](../docs/05-landing-lease.md#reusing-a-clone) for replacements.
3. **The time zone.** Queue messages print `HH:MM` in local time with a zero offset. Set
   `LOCAL_OFFSET_MS` in `lease.mjs`.
4. **The check.** `pnpm check:local` and `pnpm install` are run by name, and the lander calls
   `scripts/push.sh` directly. Point them at your own commands.
5. **The limits.** They are constants, most near the top of each file, each with its reason.
6. **Hard-coded shapes.** The `session_...` id pattern and `LETTERS = 'A-J'` in `lease.mjs`; the
   `harness-land` folder and the `harness-lease-` worktree prefix.

## The hooks

The lease commit uses the checkout’s hooks directory explicitly. The pre-commit and commit-msg
entry points validate the empty lease branch and line format with `lease.mjs`. Ordinary commits
still need `precommit.sh` and `check-review.mjs`. Pushes need `wip-scan.mjs`. Keep the hooks
executable. Configure your hook path only after installing and testing those helpers. For linked
worktrees use an absolute trusted path accessible from every worktree. The demo needs none
of these project-specific helpers.
