# Yoktra

[![CI](https://github.com/gbalajirao/yoktra/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/gbalajirao/yoktra/actions/workflows/ci.yml)

**A Git-based harness for coordinating AI coding sessions.**

Yoktra gives a team of coding agents a shared record of assignments, decisions and
handovers. Its landing lease lets one cooperating session at a time integrate changes.
Run the lease locally or adapt the operating rules and templates to your own project.

The name comes from the Sanskrit *yoktra* (योक्त्र), a cord or strap used to fasten things together.

## Try two sessions locally

Use Node.js 22 or later, Bash and Git with `git worktree add --orphan` support.
Clone the repository once. If you already have a checkout, start in its root directory.

```sh
git clone https://github.com/gbalajirao/yoktra.git
cd yoktra
```

The demo and tests run offline without package installation, credentials or hook configuration.

```sh
node --test --test-name-pattern="^demo:" tests/lease.test.mjs
node --test tests/lease.test.mjs
```

The first command creates a disposable local bare remote and two clones. A takes the lease,
B queues, A releases, and B gets the reserved turn. A cannot jump the queue. The demo ends
with a free lease and removes its temporary files. It uses synthetic check records to exercise
queue behaviour. The second command runs the full regression suite, including concurrent
claims, duplicate IDs, renewal, expiry, hook behaviour and stale worktree inputs.

## What you get

- **Runnable** — the standalone Git lease, local demo and regression tests.
- **Adaptable** — operating rules, example limits and Markdown templates for assignments,
  review, decisions, requests and handovers. The advisor's private notes are outside this kit.
- **Requires integration** — the background lander, review checks, branch controls, scanners,
  watchdog and rotation automation. The lander source is included with some dependencies
  omitted. See [the integration inventory](scripts/README.md) before enabling any hooks.

## Security and trust model

- Use this with cooperating sessions in separate clones. The lease coordinates turns.
  A holder is identified by a role letter **and** a unique run ID. Anyone with the same
  pair looks like the same holder. Neither those fields nor review trailers authenticate a person.
- Give each run a fresh, opaque ID. Keep it stable for the full session. Lease history persists.
  Never put provider session identifiers, tokens or personal data in it. Redact decisions and
  handovers before writing. Share only synthetic examples in public issues and pull requests.
- Keep untrusted code and install scripts in disposable environments without production
  credentials. The lander runs project commands with inherited environment variables.
- Configure protected branches and independent checks in your own repository. Restrict who
  can update main, require trusted validation of the proposed result, and block force pushes
  and deletions on main and `harness/lease`. Allow authorised fast-forward lease updates.
  Local hooks alone cannot enforce those protections. Require separate human authorisation
  for sensitive changes and production actions.
- The examples do not install any repository settings or scheduled services. Test your
  controls with a refused operation in a sandbox before relying on them.

## What a harness is

When several coding agents push to one main branch and nobody watches each commit, four things
have to be true without anyone remembering to make them true:

1. every change is read by a reviewer who did not write it;
2. every change passes the check its lane requires on the tree that lands, or on one that differs
   from it only by commits that cannot change the result;
3. only one session lands at a time, and the others wait their turn;
4. what was decided, by whom and why is written where the next session will read it.

The complete design uses rules, Git hooks and scripts to meet these goals. Most of it
is Node scripts and shell. It needs no server of its own: the queue is a git branch, the records
are files on main, and the clock is two scheduled sweeps a day and a two-hourly watchdog.

## What is in the folder

| Path         | What it holds                                                                                   |
| ------------ | ----------------------------------------------------------------------------------------------- |
| `docs/`      | Eight short notes: how a change reaches main, the roles, starting and handing over a session, the review rules, the landing lease, the sweeps and the watchdog, the review budget, and the decisions to settle on day one |
| `rules/`     | The generic core of the contribution rules and of the page a coding agent reads first            |
| `scripts/`, `hooks/` | The landing lease and the background lander, whole; three hook entry points; a guide to the scripts that are described but not yet included |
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
4. **Set up the lease.** Run the local demo above first. For a separate test project, copy
   `scripts/lease.mjs` into a dedicated clone with a disposable origin and a Git author identity.
   Copy the `.harness-*` exclusions from this repository’s `.gitignore`. These commands write
   to the remote lease branch. Use one clone per session and a different letter for each role.

   ```sh
   echo A > .harness-session
   date -Iseconds > .harness-born
   node scripts/lease.mjs new-id &&
     node scripts/lease.mjs status &&
     node scripts/lease.mjs take &&
     node scripts/lease.mjs release
   ```

   Generate the ID once per clone. Each new shell reads the same private `.harness-id` file.
   A replacement normally starts in a fresh clone. To reuse an idle clone, follow the
   [rotation procedure](docs/05-landing-lease.md#reusing-a-clone). Before upgrading, finish
   outstanding leases and waits with the old client. The CLI ignores session environment
   variables and never derives an ID from a provider.

5. **Write the gate.** You need three things of your own: the full check, a push script that is
   the only way to main, and the review check behind the `commit-msg` hook.
   `docs/01-how-a-change-reaches-main.md`, `docs/04-review-rules.md` and `scripts/README.md`
   describe each. Only then turn the hooks on with `git config core.hooksPath hooks`: as shipped
   ordinary commits and pushes need helpers you must supply.
6. **Protect main the same day,** and schedule the two sweeps and the watchdog
   (`docs/06-sweeps-watchdog-rotation.md`).
7. **Add the background lander last.** `scripts/land.mjs` needs your push script, your check and
   the helpers `scripts/README.md` lists. Until then a session lands by itself: take the lease,
   rebase, check, push, release.

## How to read the scripts

The private build used a Git lease and a background lander. The following changes are
specific to this reference edition and have **not yet run in the private build**.
Each is marked as adopted once it has run there.

- Checking both the role letter and the run ID for lease and queue ownership.
- Persisting an opaque run ID in each clone and providing the optional `rotate-id` command.
- Refreshing the landing worktree's inputs with `land-inputs.mjs`.
- Validating lease commits in the hook entry points without the project's other helpers.

The demo and regression tests exercise this edition locally. Other adaptations include the following.

- **Names removed.** The project, the people and the sessions' own names are replaced. Sessions
  are named by letter: A runs operations, B and D build, H builds the release chain, I is on call.
  The human who decides is "the owner".
- **Internal references removed.** Comments used to cite numbered decisions, findings and design
  notes from the private repository. Those are gone; the reason beside each was kept.
- **Local values neutralised.** The lease branch name, the session-file names and the time zone
  are placeholders. `scripts/harness.config.example.json` gathers the main limits in one place.

The original sessions ran on Claude Code. The reference lease uses a project-local identifier.
Cross-provider handover remains an experiment.

The background lander imports two missing helpers and assumes a pnpm and TypeScript
monorepo with a Postgres database. Tests cover the lease and worktree inputs. They do
not run the complete lander.

**Additional project-specific scripts.** The notes name them (`push.sh`, `check-local.mjs`,
`check-review.mjs`, `tidy.mjs`, `watchdog.mjs`, `sweep-check.mjs`, `review-triggers.mjs`, and
`precommit.sh` and `wip-scan.mjs`, which the hooks call). `scripts/README.md` says what each
does. Supply them in your own integration. The two scripts here also name small helpers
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
  forgetfulness. A session that runs `git push` by hand gets past it, which is why adopters
  must configure branch protection and independent verification.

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

## Contributing

Try a [handover experiment](https://github.com/gbalajirao/yoktra/issues/new?template=handover-experiment.yml)
with two fresh sessions and a made-up task. What did the second session need
you to explain? See [how to contribute](CONTRIBUTING.md) and our
[code of conduct](CODE_OF_CONDUCT.md). Please [report vulnerabilities privately](SECURITY.md).

## Licence

Apache License 2.0. See `LICENSE` and `NOTICE`.
