# Multi-session build harness: a reference harness for a build run by several AI coding sessions

This folder is a reference copy of the working rules and scripts that let several AI coding
sessions build one codebase at the same time, with one person deciding. It is here to be read and
adapted. It is not a package, and it will not run as it stands.

## What a harness is

When several coding agents push to one main branch and nobody watches each commit, four things
have to be true without anyone remembering to make them true:

1. every change is read by a reviewer who did not write it;
2. every change passes the check its lane requires on the tree that lands, or on one that differs
   from it only by commits that cannot change the result;
3. only one session lands at a time, and the others wait their turn;
4. what was decided, by whom and why is written where the next session will read it.

The harness is the set of rules, git hooks and plain scripts that enforce those four. Most of it
is Node scripts and shell. It needs no server of its own: the queue is a git branch, the records
are files on main, and the clock is two scheduled sweeps a day and a two-hourly watchdog.

## What is in the folder

| Path         | What it holds                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------------- |
| `docs/`      | Eight short notes: how a change reaches main, the roles, starting and handing over a session, the review rules, the landing lease, the sweeps and the watchdog, the review budget, and the decisions to settle on day one |
| `rules/`     | The generic core of the contribution rules and of the page a coding agent reads first            |
| `scripts/`, `hooks/` | The landing lease and the background lander, whole; the three git hooks; a guide to the scripts that are described but not yet included |
| `templates/` | Illustrative skeletons of the files the harness reads and writes                                |

Start with `docs/01-how-a-change-reaches-main.md`. Then read `docs/08-day-one-decisions.md`
before you copy anything: most of what took longest here was deciding late what could have been
decided on the first day.

## Setting it up in your own repository

There is no installer. Adopting the harness means copying its parts in this order and writing the
pieces that are described here but not included.

1. **Decide first.** Go through `docs/08-day-one-decisions.md` and write your answers down: the
   sessions and their letters, who may edit the rules, the lanes, the lease's numbers, one time
   zone, and what never enters the repository.
2. **Put the rules where the sessions read them.** Copy `rules/CONTRIBUTING-core.md` into your
   contribution rules and `rules/AGENT-NOTES.md` into the file your coding tool loads first.
   Replace the letters, commands and limits with your own.
3. **Create the shared files** from `templates/`: the decisions log, the inbox, the sessions list,
   the findings table, the session-start page, the handoff note, the review brief and the commit
   message. `templates/README.md` says where the real shapes are stricter.
4. **Try the lease.** It is the one script here that runs by itself. Copy `scripts/lease.mjs` into
   a clone that has a remote, then:

   ```
   echo A > .harness-session              # this session's letter; keep the file out of git
   export HARNESS_SESSION_ID=session_demo1
   node scripts/lease.mjs status          # the lease: free
   node scripts/lease.mjs take            # held for 40 minutes, on the branch harness/lease
   node scripts/lease.mjs release
   ```

   This was tried once, on Node 22, against an empty remote. Then make the changes listed in
   `scripts/README.md` under "What to change in the two scripts".
5. **Write the gate.** You need three things of your own: the full check, a push script that is
   the only way to main, and the review check behind the `commit-msg` hook.
   `docs/01-how-a-change-reaches-main.md`, `docs/04-review-rules.md` and `scripts/README.md`
   describe each. Only then turn the hooks on with `git config core.hooksPath hooks`: as shipped
   they call scripts that are not in this folder, and every commit would fail.
6. **Protect main the same day,** and schedule the two sweeps and the watchdog
   (`docs/06-sweeps-watchdog-rotation.md`).
7. **Add the background lander last.** `scripts/land.mjs` needs your push script, your check and
   the helpers `scripts/README.md` lists. Until then a session lands by itself: take the lease,
   rebase, check, push, release.

## How to read the scripts

Two scripts are here, whole: `scripts/lease.mjs`, the landing lease, and `scripts/land.mjs`, the
background lander. They are the real ones, copied from a private repository, with three kinds of
edit, made by hand:

- **Names removed.** The project, the people and the sessions' own names are replaced. Sessions
  are named by letter: A runs operations, B and D build, H builds the release chain, I is on call.
  The human who decides is "the owner".
- **Internal references removed.** Comments used to cite numbered decisions, findings and design
  notes from the private repository. Those are gone; the reason beside each was kept.
- **Local values neutralised.** The lease branch name, the session-file names and the time zone
  are placeholders. `scripts/harness.config.example.json` gathers the main limits in one place.

The sessions were Claude Code sessions, and the scripts keep that tool's names where they depend
on them (the session id environment variable). Nothing else about the method is specific to one
vendor.

They are a reference, not a package. `land.mjs` imports two helper modules that are not in this
folder, both scripts call or name others, and both assume a pnpm and TypeScript monorepo with a
Postgres database. Their tests were left out. Both pass a syntax check (`node --check`), and
nothing more is claimed for them.

**The other scripts are not here yet.** The notes name them (`push.sh`, `check-local.mjs`,
`check-review.mjs`, `tidy.mjs`, `watchdog.mjs`, `sweep-check.mjs`, `review-triggers.mjs`, and
`precommit.sh` and `wip-scan.mjs`, which the hooks call). `scripts/README.md` says what each
does. They will be added as each is cleaned by hand. The two scripts here also name small helpers
that are not included; `scripts/README.md` lists them.

## Words used in the notes

- **Session.** One AI coding session in its own container. Letters C, E, F, G and J were closed or
  temporary sessions in the private project; the notes describe A, B, D, H and I.
- **The landing command.** `pnpm land`, which starts the background lander. The lander runs
  `push.sh` (`pnpm push`) under the lease. A session types only the first.
- **Tidy.** A script with no agent in it that adds one generated commit to every push: archives,
  tables, metrics.
- **The gate.** The hooks, the full check and the scripts that decide what gets checked.
- **Agent settings.** The coding tool's permission file in the repository, which says which
  commands a session may run.
- **Status line.** A dated line each session posts in the inbox: what landed, what is next.
- **The owner's list.** The inbox section of questions only the owner can answer.

## What this is not

- It is not a product. Nothing here names the private project or says what it sells. The scripts
  and notes show the outline of an ordinary web application: a database, money handling,
  sign-in, consent, personal data, some localised copy, and a release a person runs by hand.
- It is not a framework. The parts depend on each other loosely enough to take one at a time; the
  landing lease and the review trailers are the two most worth taking first.
- It is not proof against a hostile agent. The gate is local: it stops honest mistakes and
  forgetfulness. A session that runs `git push` by hand gets past it, which is why branch
  protection and a nightly walk of the history sit behind it.

## Limits worth knowing before you adopt it

- **Verification is the main cost.** On the project this came from, the full check takes 25 to 40
  minutes, and a landing with its re-check has taken up to 80. Those are that project's numbers
  and yours will differ. What carries over is that when main moves under a waiting change, a
  check may have to run again, and most of the later rules exist to avoid a second run that would
  prove nothing new.
- **The rules grew by amendment.** The private rules are long because each incident added a
  sentence. `rules/` is the core with the history taken out; expect to grow your own.
- **Sessions cannot be trusted to message each other in time.** Messages between sessions arrived
  hours late more than once. Anything that matters goes into a file on main.
- **A person still does the irreversible steps.** No session holds cloud credentials. A person
  opens a release window, reads the plan and applies it.

## Licence

Apache License 2.0. See `LICENSE` and `NOTICE`.
