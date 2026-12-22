#!/usr/bin/env node
/**
 * The landing lease: one session at a time holds the right to land on main. A builder's lander
 * (`pnpm land`, land.mjs) takes it, rebases onto main, checks the combined tree once and pushes; a
 * builder may also take it by hand before its final `pnpm check:local`. `pnpm push` refuses without
 * this session's unexpired lease and releases it after, and a failed `pnpm check:local` releases it
 * too.
 *
 * The lease is the branch `harness/lease` on origin: an orphan history that only grows (fast-forward
 * only, never forced, deleted or tagged). Each commit has git's empty tree and a one-line message,
 * `lease <letter> <session> <taken> <expires>`, `release <letter> <session> <at>`,
 * `wait <letter> <session> <at>` or `unwait <letter> <session> <at>` (ISO instants). The newest
 * `lease` or `release` line says who holds it: an unexpired `lease`; a `release`, an expired lease
 * or none is free. The history is read from the tip back to the first unreadable line, so an
 * unreadable tip (or no branch at all) is free with no queue. Taking or releasing is a commit on
 * the tip pushed without force, so a racer's push is refused as not a fast-forward: the
 * compare-and-swap. A lease lasts 40 minutes from its take; its holder may renew it once, to at
 * most 80 minutes from the first take.
 *
 * The queue: a refused `take` appends `wait` for this session unless it already has a live wait,
 * so a poll writes one line. A wait is live from its instant until this session's
 * next `lease`, `release` or `unwait` line (`pnpm lease unwait` leaves the queue), or WAIT_MAX_MS
 * (4 h) after it; one dated over SKEW_MS ahead of this clock is unreadable, so no wait.
 *
 * Joining only when ready: `lease wait`, and the wait a refused `take` adds, first fetch main and
 * refuse to join unless `.harness-check` records a pass for HEAD's tree on a `base:` (the
 * origin/main check:local ran on) that HEAD sits on and that is at most 3 non-tidy first-parent
 * commits and 130 minutes behind origin/main (`readiness`; requiring the base to be origin/main at
 * that very moment would starve joiners). Readiness is judged at the join only: a live wait's polls
 * and its turn never judge it again (the worked case is beside READY_BEHIND). The wait commit names
 * the checked tree and base in its author name (`checked <tree> on <base>`, READY_EMAIL), so its
 * one-line message stays the line older readers parse. This is readiness, not trust: the lander
 * checks the combined tree under the lease before any push, or keeps the earlier check when the
 * rebase brought in only check-inert commits (land.mjs).
 *
 * The turn: while the lease is free it is reserved for the first live waiter, whatever its wait's
 * age, and another session's take is refused and joins the queue. That waiter has RESERVE_MS
 * (2 min) from the moment the lease was
 * free for it (the last release or the last lease's expiry, or its own wait if it came later, or the
 * end of the turn before) to take it; polling never renews or extends a turn, so a waiter keeps a
 * lander polling well inside it (`pnpm land`, every 20 s or so). A waiter that lets its turn pass
 * has missed it: the reservation passes to the next waiter, the one that missed is not reserved for
 * again while the lease stays free, and in a later free turn it queues as if it joined when its turn
 * ended, behind those already waiting. Once every waiter has missed in turn, the lease is first
 * come until a new waiter joins. A miss is ordinary now; `status` shows each recent one, and the
 * state carries each waiter's count of misses in its current wait (`misses`), which the watchdog
 * flags at three. Which
 * session should land first is for the owner to say; the lease only keeps the queue moving. Times
 * come from the lines, never the commit dates. `unwait` is a line of its own, not a `release`, so
 * leaving the queue never moves the instant the lease became free.
 *
 *   node scripts/lease.mjs new-id | rotate-id | take | wait | release | unwait | status | --require | --release-quiet | --taken
 *   node scripts/lease.mjs --hook-pre-commit | --hook-commit-msg <file>   (the git hooks)
 *
 * The hooks (`hooks/`) accept a commit without review only when it is a lease commit: HEAD is the
 * branch `refs/heads/harness/lease` (a detached HEAD gets none), the staged tree is git's empty tree,
 * the parent (if any) is itself a lease commit, and the message is one lease, release, wait or
 * unwait line; a lease-shaped message anywhere else, or anything else on that branch, is refused.
 * Lease commits never reach main: `pnpm push` pushes main's history only, which the review check
 * walks.
 */
import { randomUUID } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import {
  existsSync, lstatSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const LEASE_BRANCH = 'harness/lease';
export const LEASE_REF = `refs/heads/${LEASE_BRANCH}`;
export const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
export const LEASE_MS = 40 * 60_000;
export const MAX_MS = 80 * 60_000;
/** How far ahead of this clock a lease's take may be before it reads as unreadable. */
export const SKEW_MS = 5 * 60_000;
/** The time `pnpm push` wants left on its lease, against a clock that runs slow. */
export const MARGIN_MS = 2 * 60_000;
/** How long a wait lives without its session taking, releasing or leaving. */
export const WAIT_MAX_MS = 4 * 60 * 60_000;
/**
 * How long a waiter's reserved turn lasts from the moment the lease was free for it: 2 minutes.
 */
export const RESERVE_MS = 2 * 60_000;
/** The author email of a wait commit that carries its readiness record (`checked <tree> on <base>`). */
export const READY_EMAIL = 'lease@harness.invalid';
/** How long `status` shows a missed turn after it ended (the watchdog's two-hourly wake reads it). */
export const MISSED_SHOWN_MS = 2 * 60 * 60_000;
/** How many lease commits are read back from the tip (a day's leases and waits are far fewer). */
const HISTORY_MAX = 500;

// Compare both fields everywhere, including when replaying the wait history.
export const sameOwner = (a, b) => !!a && !!b && a.letter === b.letter && a.session === b.session;
const ownerKey = ({ letter, session }) => `${letter}:${session}`;

const LETTERS = 'A-J';
const ISO = '\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}(?:\\.\\d{3})?Z';
const LEASE_LINE = new RegExp(
  `^lease ([${LETTERS}]) (session_[A-Za-z0-9]{1,64}) (${ISO}) (${ISO})$`,
);
const AT_LINE = new RegExp(
  `^(release|wait|unwait) ([${LETTERS}]) (session_[A-Za-z0-9]{1,64}) (${ISO})$`,
);
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
const RECORD = /^checked ([0-9a-f]{40}(?:[0-9a-f]{24})?) on ([0-9a-f]{40}(?:[0-9a-f]{24})?)$/;

/** A wait commit's readiness record from its author name: `{ tree, base }`, or null. */
export function parseRecord(authorName) {
  const m = RECORD.exec((authorName ?? '').trim());
  return m ? { tree: m[1], base: m[2] } : null;
}

/**
 * A lease commit's message, parsed: `{ kind: 'lease', letter, session, taken, expires }`, or
 * `{ kind, letter, session, at }` for a release, wait or unwait; null for anything else.
 */
export function parseLine(message) {
  const text = message.replace(/\n+$/, '');
  if (text.includes('\n')) return null;
  const l = LEASE_LINE.exec(text);
  if (l) {
    const taken = Date.parse(l[3]);
    const expires = Date.parse(l[4]);
    if (!(taken <= expires && expires - taken <= MAX_MS)) return null;
    return { kind: 'lease', letter: l[1], session: l[2], taken, expires };
  }
  const r = AT_LINE.exec(text);
  if (r) return { kind: r[1], letter: r[2], session: r[3], at: Date.parse(r[4]) };
  return null;
}

/** Whether a message is a lease commit's line (refused anywhere but the lease branch). */
export const leaseShaped = (message) =>
  /^(?:lease|release|wait|unwait) [A-Z] session_\S*(?: \S+){1,2}\n*$/.test(message);

/** Who holds the lease at `now` given its tip's message (or null): `{ letter, session, ... }` or null. */
export function holderOf(tipMessage, now) {
  return holding(tipMessage === null ? null : parseLine(tipMessage), now);
}

/** Whether a lease line `p` (or null) holds at `now`, and is readable: `p` or null. */
function holding(p, now) {
  if (p === null || p.kind !== 'lease' || !(now < p.expires) || unreadable(p, now)) return null;
  return p;
}

// A line dated ahead of this clock (a fast clock, or a hand-made line) is unreadable, so neither
// holds nor waits: otherwise it would hold every push until its date, with no one to release it.
const unreadable = (p, now) =>
  p.kind === 'lease' ? p.taken > now + SKEW_MS || p.expires > now + MAX_MS : p.at > now + SKEW_MS;

/**
 * The lease's state at `now` from its history (messages, newest first), read back to the first
 * unreadable line: `{ holder, previous, freeSince, waiters, reserved, missed }`.
 * `holder` is the newest lease-or-release line if it holds; `previous` the lease-or-release line
 * before it (for the one renewal); `freeSince` the instant a free lease became free (-Infinity when
 * unknown or unreadable); `waiters` the live waits, in queue order (oldest first, a waiter that
 * missed a turn behind those waiting when its turn ended); `reserved` the waiter whose turn it is,
 * with its `from` and `until`, or null; `missed` the turns let pass by waiters still in the queue,
 * oldest first, each `{ letter, session, from, until }`. `records` (readTip's, aligned with
 * `history`) gives each wait its readiness record: a waiter carries `checked` (`{ tree, base }` or
 * null) and `misses`, the turns it has let pass in its current wait.
 */
export function stateOf(history, now, records = []) {
  let last = null;
  let previous = null;
  const lines = [];
  for (const [i, message] of history.entries()) {
    const p = parseLine(message);
    if (p === null) break;
    if (p.kind === 'lease' || p.kind === 'release') {
      if (last === null) last = p;
      else previous ??= p;
    }
    lines.push(p.kind === 'wait' ? { ...p, checked: records[i] ?? null } : p);
  }
  const holder = holding(last, now);
  const { waits, intervals, free } = timeline(lines.reverse(), now);
  // Free since the last release or the last lease's expiry, whichever came first: a release after
  // an expiry does not move the instant the lease became free. An unreadable last line: unknown.
  let freeSince = -Infinity;
  if (holder === null && last !== null && !unreadable(last, now) && free !== null) freeSince = free;
  const missed = [];
  let reserved = null;
  for (const [i, iv] of intervals.entries()) {
    const open = i === intervals.length - 1 && holder === null && iv.from === freeSince;
    const turn = turns(waits, iv.from, open ? now : iv.to, missed);
    if (open) reserved = turn;
  }
  const live = waits.filter((w) => now < w.end);
  // A miss stands only while that wait is still in the queue: a waiter that has since taken the
  // lease, released or left is alive, so its miss is not flagged, nor one from an earlier wait.
  const current = (m) => live.some((w) => sameOwner(w, m) && w.at === m.waitAt);
  const standing = missed.filter(current);
  const waiters = live
    .sort((x, y) => x.key - y.key || x.at - y.at)
    .map(({ letter, session, at, kind, checked }) => ({
      kind,
      letter,
      session,
      at,
      checked,
      misses: standing.filter((m) => sameOwner(m, { letter, session })).length,
    }));
  return {
    holder,
    previous,
    freeSince,
    waiters,
    reserved,
    missed: standing.map(({ letter, session, from, until }) => ({ letter, session, from, until })),
  };
}

/** The time a line happened at: a lease's take, or a release's, wait's or unwait's instant. */
const instant = (p) => (p.kind === 'lease' ? p.taken : p.at);

/**
 * The readable lines (oldest first) as waits, each `{ letter, session, at, end, key }` (`end` its
 * session's next lease, release, unwait or wait line, or WAIT_MAX_MS after it; `key` its place in
 * the queue, moved back by each turn it misses), and the free intervals `{ from, to }` between
 * holdings (the last one open to `now` if the lease is free).
 */
function timeline(lines, now) {
  const waits = [];
  const live = new Map();
  const intervals = [];
  let heldUntil = -Infinity;
  let free = null;
  for (const p of lines) {
    if (unreadable(p, now)) continue;
    const at = instant(p);
    const open = live.get(ownerKey(p));
    if (open && at < open.end) open.end = at;
    live.delete(ownerKey(p));
    if (p.kind === 'wait') {
      const w = {
        kind: 'wait',
        letter: p.letter,
        session: p.session,
        at,
        end: at + WAIT_MAX_MS,
        key: at,
        checked: p.checked ?? null,
      };
      waits.push(w);
      live.set(ownerKey(p), w);
    } else if (p.kind === 'lease') {
      if (!(p.taken < heldUntil)) {
        if (free !== null && free < p.taken) intervals.push({ from: free, to: p.taken });
      }
      heldUntil = Math.max(heldUntil, p.expires);
      free = heldUntil;
    } else if (p.kind === 'release') {
      if (at < heldUntil) heldUntil = at;
      free = heldUntil === -Infinity ? at : heldUntil;
    }
  }
  if (free !== null && free <= now && !(now < heldUntil)) intervals.push({ from: free, to: now });
  return { waits, intervals, free };
}

/**
 * The turns in the free interval [from, to), in queue order: each waiter in turn has RESERVE_MS
 * from the moment the lease was free for it; one that lets it pass is pushed to `missed`, moved to
 * the back of the queue, and has no second turn in this interval. Returns the turn still running
 * at `to` (`{ ...wait, from, until }`), or null.
 */
function turns(waits, from, to, missed) {
  const done = new Set();
  let t = from;
  for (;;) {
    const ready = waits.filter((w) => !done.has(w) && w.at <= t && t < w.end && w.at <= to);
    let next;
    if (ready.length > 0) next = ready.sort((x, y) => x.key - y.key || x.at - y.at)[0];
    else {
      const later = waits
        .filter((w) => !done.has(w) && w.at > t && w.at <= to)
        .sort((x, y) => x.at - y.at)[0];
      if (later === undefined) return null;
      t = later.at;
      continue;
    }
    done.add(next);
    const until = Math.min(t + RESERVE_MS, next.end);
    if (to < until) {
      const { letter, session, at, kind } = next;
      return { kind, letter, session, at, from: t, until };
    }
    if (next.end > until) {
      missed.push({ letter: next.letter, session: next.session, from: t, until, waitAt: next.at });
      next.key = until;
    }
    t = until;
  }
}

// A timeout, so a hung network call ends as a failure and a lander's stop is acted on.
export const GIT_TIMEOUT_MS = 120_000;
const git = (cwd, args, opts = {}) =>
  spawnSync('git', ['--no-replace-objects', '-c', 'core.quotePath=false', ...args], {
    cwd,
    encoding: 'utf8',
    timeout: GIT_TIMEOUT_MS,
    env: { ...process.env, GIT_NO_REPLACE_OBJECTS: '1', ...(opts.env ?? {}) },
  });

/**
 * Git for the read path, which a release tool also runs while the owner's cloud sign-in is live:
 * no hook (`hooks/` is the sessions' to change; a fetch that moves a ref
 * runs reference-transaction, and auto maintenance pre-auto-gc), no auto maintenance or gc, and no
 * submodule fetch. The write path (`append`) keeps the checkout's hooks on purpose.
 */
export const READ_GIT_CONFIG = [
  '-c',
  'core.hooksPath=/dev/null',
  '-c',
  'maintenance.auto=false',
  '-c',
  'gc.auto=0',
  '-c',
  'fetch.recurseSubmodules=false',
];
const readGit = (cwd, args) => git(cwd, [...READ_GIT_CONFIG, ...args]);

/** How many times `readTip` fetches when another fetch in this clone holds the ref's lock. */
export const FETCH_TRIES = 5;
/** The wait before the next such fetch, times the attempt (250 ms, 500 ms, ...). */
export const FETCH_RETRY_MS = 250;
/** git's words for a ref another process is updating (`cannot lock ref`, or its `.lock` file). */
export const REF_LOCKED = /cannot lock ref|Unable to create '[^']*\.lock'/;

/**
 * origin's lease tip: `{ sha, message, history, records }` (`history` the messages from the tip
 * back, newest first, at most HISTORY_MAX; `records` each commit's readiness record from its author
 * name, `parseRecord`'s, aligned with it), `{ sha: null, message: null, history: [], records: [] }`
 * when there is no branch, or throws.
 */
export function readTip(cwd, remote = 'origin') {
  const ls = readGit(cwd, ['ls-remote', '--end-of-options', remote, LEASE_REF]);
  if (ls.status !== 0) throw new Error(`can't read ${remote}'s ${LEASE_REF}: ${ls.stderr.trim()}`);
  const sha = ls.stdout.trim().split(/\s+/)[0] ?? '';
  if (sha === '') return { sha: null, message: null, history: [], records: [] };
  if (!SHA.test(sha)) throw new Error(`${remote}'s ${LEASE_REF} isn't a commit id`);
  // Two fetches in one clone (a lander's poll and the session's own `pnpm lease status`, or the
  // lander's ticker) race for the remote-tracking ref's lock, and the loser fails: try again, so a
  // read never ends a lander for it (found by a test with a real lander).
  let f;
  for (let attempt = 1; ; attempt += 1) {
    f = readGit(cwd, [
      'fetch',
      '-q',
      '--no-tags',
      '--no-auto-maintenance',
      '--no-recurse-submodules',
      remote,
      `${LEASE_REF}`,
    ]);
    if (f.status === 0 || attempt >= FETCH_TRIES || !REF_LOCKED.test(f.stderr)) break;
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, FETCH_RETRY_MS * attempt);
  }
  if (f.status !== 0) throw new Error(`can't fetch ${LEASE_REF}: ${f.stderr.trim()}`);
  // The author name, then the message: a message is one line (a NUL or \x1f in it is no line).
  const log = readGit(cwd, [
    'log',
    '-z',
    '--first-parent',
    `--max-count=${HISTORY_MAX}`,
    '--format=%an%x1f%B',
    '--end-of-options',
    sha,
  ]);
  if (log.status !== 0) throw new Error(`can't read the lease commit ${sha.slice(0, 7)}`);
  const entries = log.stdout.split('\0');
  if (entries.length > 1 && entries.at(-1) === '') entries.pop();
  const history = [];
  const records = [];
  for (const entry of entries) {
    // The message is what follows the last \x1f: an author name can't move it.
    const cut = entry.lastIndexOf('\x1f');
    history.push((cut < 0 ? entry : entry.slice(cut + 1)).replace(/\n+$/, ''));
    records.push(cut < 0 ? null : parseRecord(entry.slice(0, cut)));
  }
  return { sha, message: history[0], history, records };
}

/** The checkout's own hooks directory, absolute (the lease worktree has no files of its own). */
function hooksDir(cwd) {
  const top = git(cwd, ['rev-parse', '--show-toplevel']).stdout.trim();
  return join(top, 'hooks');
}

/**
 * Appends `line` to origin's lease branch on top of `tip` (`readTip`'s), through a throwaway
 * worktree whose commit runs the checkout's own hooks; pushes without force. `author`, a wait's
 * readiness record (`checked <tree> on <base>`), is the commit's author name. Returns null, or why
 * not (a racer won: the push wasn't a fast-forward).
 */
export function append(
  cwd,
  tip,
  line,
  remote = 'origin',
  { author = null, pid = process.pid } = {},
) {
  // A take killed mid-way leaves its worktree registered, and the branch then looks checked out:
  // prune drops one whose directory is gone, and a lease worktree whose locking process is dead
  // goes too, though its directory stays (two sessions once stuck this way).
  git(cwd, ['worktree', 'prune']);
  removeStaleLeaseWorktrees(cwd);
  const dir = mkdtempSync(join(tmpdir(), LEASE_DIR_PREFIX));
  try {
    const lock = ['--lock', '--reason', `${LOCK_REASON}${pid}`];
    const add =
      tip.sha === null
        ? git(cwd, ['worktree', 'add', '-q', ...lock, '--orphan', '-B', LEASE_BRANCH, dir])
        : git(cwd, ['worktree', 'add', '-q', ...lock, '-B', LEASE_BRANCH, dir, tip.sha]);
    if (add.status !== 0) {
      // A live take in this clone holds the branch: contention, which the next poll mends.
      const held = leaseWorktrees(cwd).find((w) => w.pid !== null && w.pid !== pid && alive(w.pid));
      if (held) {
        return (
          `the lease worktree is in use by pid ${held.pid} here (${held.path}); if no such ` +
          `process of this clone's runs, \`git worktree remove --force --force ${held.path}\``
        );
      }
      return `${LOCAL_FAILURES[0]}: ${add.stderr.trim()}`;
    }
    const c = git(dir, [
      '-c',
      `core.hooksPath=${hooksDir(cwd)}`,
      'commit',
      '-q',
      '--allow-empty',
      ...(author === null ? [] : [`--author=${author} <${READY_EMAIL}>`]),
      '-m',
      line,
    ]);
    if (c.status !== 0) return `${LOCAL_FAILURES[1]}: ${c.stderr.trim()}`;
    const p = git(dir, ['push', '-q', remote, `${LEASE_REF}:${LEASE_REF}`]);
    if (p.status !== 0)
      return `another session moved the lease first (${p.stderr.trim().split('\n')[0]})`;
    return null;
  } finally {
    // Two --force: the worktree is locked (git refuses a locked one with only one).
    git(cwd, ['worktree', 'remove', '--force', '--force', dir]);
    rmSync(dir, { recursive: true, force: true });
  }
}

/** The lease worktrees' directory prefix, under the system's temporary directory. */
export const LEASE_DIR_PREFIX = 'harness-lease-';
/** The lock reason a lease worktree carries: this prefix and the pid of the process that made it. */
export const LOCK_REASON = 'harness-lease pid ';
/**
 * The failures of `append` that are this clone's own, not a racer's: a retry can't mend them, so
 * a lander stops on one instead of polling on as if it were waiting.
 */
export const LOCAL_FAILURES = ["can't make the lease worktree", 'the lease commit was refused'];
/** Whether `why` (a refused take's or wait's) is a local failure of `append`. */
export const isLocalFailure = (why) =>
  typeof why === 'string' && LOCAL_FAILURES.some((f) => why.includes(`${f}: `));

/** Whether process `pid` is alive here (EPERM: alive, another user's). */
function alive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

/**
 * The registered lease worktrees, read from `git worktree list --porcelain -z` (NUL-separated, so
 * a path holding a newline can't be misread): those directly in the temporary directory, named
 * LEASE_DIR_PREFIX..., on the lease branch, each `{ path, pid }`, `pid` the live-or-dead process
 * its lock names, or null when it is unlocked or locked without this file's reason. Nothing else.
 */
export function leaseWorktrees(cwd) {
  const r = git(cwd, ['worktree', 'list', '--porcelain', '-z']);
  if (r.status !== 0) return [];
  // git may print the temporary directory as given or resolved (a symlinked /tmp), so both count.
  const tmps = new Set([tmpdir()]);
  try {
    tmps.add(realpathSync(tmpdir()));
  } catch {
    // the given form alone
  }
  const found = [];
  for (const record of r.stdout.split('\0\0')) {
    const fields = record.split('\0').filter((f) => f !== '');
    const path = fields.find((f) => f.startsWith('worktree '))?.slice('worktree '.length);
    if (!path || !tmps.has(dirname(path)) || !basename(path).startsWith(LEASE_DIR_PREFIX)) continue;
    if (!fields.includes(`branch ${LEASE_REF}`)) continue;
    const locked = fields.find((f) => f === 'locked' || f.startsWith('locked '));
    const pid = locked?.startsWith(`locked ${LOCK_REASON}`)
      ? Number(locked.slice(`locked ${LOCK_REASON}`.length))
      : null;
    found.push({ path, pid });
  }
  return found;
}

/**
 * The lease worktrees no live take holds (`leaseWorktrees`): unlocked (an older lease.mjs's, or a
 * lock git lost) or locked by a dead pid. During a rollout, an older lease.mjs's live take in the
 * same clone is unlocked and so reads as stale; one clone runs one lease writer at a time.
 */
export function staleLeaseWorktrees(cwd, { isAlive = alive } = {}) {
  return leaseWorktrees(cwd)
    .filter((w) => w.pid === null || !isAlive(w.pid))
    .map((w) => w.path);
}

/** Removes the stale lease worktrees (`staleLeaseWorktrees`), so the branch is free again. */
function removeStaleLeaseWorktrees(cwd) {
  for (const path of staleLeaseWorktrees(cwd)) {
    git(cwd, ['worktree', 'remove', '--force', '--force', path]);
  }
  git(cwd, ['worktree', 'prune']);
}

const iso = (ms) => new Date(ms).toISOString();

/**
 * How many lines a renewal, a release or an unwait appends at most when a racer's line moves the
 * tip first (a renewal lost to a queue write, or a release lost the same way). Each try reads the
 * tip afresh and judges again; a release and an unwait are confirmed by one more read after their
 * line went in.
 */
export const APPEND_TRIES = 4;

/** A `read` that returns `tip` once, then reads origin afresh (the take's first read is reused). */
const reuseFirst = (tip, read) => {
  let first = tip;
  return (cwd, remote) => {
    if (first === null) return read(cwd, remote);
    const t = first;
    first = null;
    return t;
  };
};

/**
 * Takes (or renews, once) the lease for `who` (`{ letter, session }`) at `now`: `{ ok, why }`, and
 * `notReady` (why not) when a refused take could not join the queue for want of readiness. The
 * history of the current holding (consecutive leases by `who`) decides the renewal: a second
 * renewal, or one past MAX_MS from the first take, is refused. `ready` (`() => readiness(...)`), when
 * given, gates the wait a refused take adds; taking the lease itself is never
 * gated, since the lander decides under it whether to check again. `local`, when set, is a failure of this clone's own
 * (`isLocalFailure`): a retry can't mend it. A renewal that loses the race to another
 * session's line (a wait, most often) reads the moved tip and tries again, up to `tries` lines;
 * a first take does not, since a lost take is a turn for the queue to
 * judge. `renewOnly` refuses unless this session holds the lease. `read` is readTip, injectable for
 * the tests.
 */
export function take(
  cwd,
  who,
  now,
  remote = 'origin',
  { ready = null, tries = APPEND_TRIES, read = readTip, renewOnly = false } = {},
) {
  const tip = read(cwd, remote);
  const state = stateOf(tip.history, now, tip.records);
  const held = state.holder;
  // A renewal only (the lander, during a check): never a fresh take or a wait line.
  if (renewOnly && !sameOwner(held, who)) {
    return { ok: false, why: 'this session holds no lease to renew' };
  }
  if (held && !sameOwner(held, who)) {
    const why = `Session ${held.letter} (${held.session}) holds the lease until ${iso(held.expires)}`;
    return { ok: false, ...queue(cwd, tip, state, who, now, why, remote, ready) };
  }
  const r = state.reserved;
  if (!held && r && !sameOwner(r, who)) {
    const why = `reserved for Session ${r.letter} (waiting since ${hhmm(r.at)} local time) until ${hhmm(r.until)} local time`;
    return { ok: false, ...queue(cwd, tip, state, who, now, why, remote, ready) };
  }
  if (held) return renew(cwd, who, now, remote, { tries, read: reuseFirst(tip, read) });
  const line = `lease ${who.letter} ${who.session} ${iso(now)} ${iso(now + LEASE_MS)}`;
  const failed = append(cwd, tip, line, remote);
  if (failed === null) return { ok: true, why: line };
  return isLocalFailure(failed)
    ? { ok: false, why: failed, local: failed }
    : { ok: false, why: failed };
}

/**
 * The one renewal of `who`'s lease at `now` (`take`'s, for a holder): each try reads the tip and
 * judges the holding again, so a racer's wait line costs a retry, not the renewal.
 */
function renew(cwd, who, now, remote, { tries, read }) {
  let failed = null;
  for (let i = 0; i < tries; i += 1) {
    const tip = read(cwd, remote);
    const state = stateOf(tip.history, now, tip.records);
    const held = state.holder;
    if (!held || !sameOwner(held, who)) {
      return { ok: false, why: 'this session no longer holds the lease (it expired)' };
    }
    // A renewal: allowed once, while the first take's lease (the lease line before it) is this
    // holding's. A renewal keeps the first take's instant: the line before it then is that take.
    const previous = state.previous;
    if (
      previous &&
      previous.kind === 'lease' &&
      sameOwner(previous, who) &&
      previous.taken === held.taken
    ) {
      return { ok: false, why: 'the lease was renewed once already; release it and take it again' };
    }
    const expires = Math.min(now + LEASE_MS, held.taken + MAX_MS);
    const line = `lease ${who.letter} ${who.session} ${iso(held.taken)} ${iso(expires)}`;
    failed = append(cwd, tip, line, remote);
    if (failed === null) return { ok: true, why: line };
    if (isLocalFailure(failed)) return { ok: false, why: failed, local: failed };
  }
  return { ok: false, why: failed };
}

/** `ms` as `HH:MM` in local time, for the queue's messages. */
const LOCAL_OFFSET_MS = 0; // 0 prints UTC; set your local offset from UTC
const hhmm = (ms) => new Date(ms + LOCAL_OFFSET_MS).toISOString().slice(11, 16);

/**
 * A refused take's `{ why, queued, notReady }`, after `who` joins the queue: a wait line, unless it has a
 * live wait already (so each poll after the first writes nothing), and, with `ready`, only when
 * `ready()` finds the tree ready, its record then in the wait commit's author name. A failed append
 * is said, never fatal.
 */
function queue(cwd, tip, state, who, now, why, remote, ready) {
  const mine = state.waiters.find((w) => sameOwner(w, who));
  if (mine) return { why: `${why}; in the queue since ${hhmm(mine.at)} local time`, queued: true };
  let author = null;
  if (ready !== null) {
    const r = ready();
    if (r.problem !== null) {
      return { why: `${why}; not queued: ${r.problem}`, queued: false, notReady: r.problem };
    }
    author = `checked ${r.tree} on ${r.base}`;
  }
  const failed = append(cwd, tip, `wait ${who.letter} ${who.session} ${iso(now)}`, remote, {
    author,
  });
  if (failed !== null) {
    const out = { why: `${why}; not queued this time (${failed})`, queued: false };
    return isLocalFailure(failed) ? { ...out, local: failed } : out;
  }
  return { why: `${why}; joined the queue at ${hhmm(now)} local time`, queued: true };
}

/**
 * Joins the queue at `now` without taking (`pnpm lease wait`): `{ ok, why, notReady }`. Already in
 * it is fine; the holder doesn't queue; `ready`, when given, gates the join as in `take`.
 */
export function wait(cwd, who, now, remote = 'origin', { ready = null } = {}) {
  const tip = readTip(cwd, remote);
  const state = stateOf(tip.history, now, tip.records);
  if (sameOwner(state.holder, who)) {
    return { ok: false, why: 'this session holds the lease: land, or release it' };
  }
  const h = state.holder;
  const r = state.reserved;
  const why = h
    ? `Session ${h.letter} holds the lease until ${iso(h.expires)}`
    : r
      ? `reserved for Session ${r.letter} until ${hhmm(r.until)} local time`
      : 'the lease is free';
  const q = queue(cwd, tip, state, who, now, why, remote, ready);
  return { ok: q.queued, ...q };
}

/** What to run when a tree is not ready to join the queue. */
export const READY_FIX =
  'rebase onto origin/main (`git rebase origin/main`), run `pnpm check:local`, then join again ' +
  '(`pnpm land` in the background, or `pnpm lease wait`)';
/**
 * How far behind main a check's base may be and still join: at most READY_BEHIND non-tidy
 * first-parent commits, and, unless no non-tidy commit has landed on it, committed under
 * READY_AGE_MS ago. A tidy commit (`pnpm tidy`'s,
 * one per push) counts for neither: it would count pushes, not code.
 *
 * The worked case, from one busy day. Readiness is judged once, when the
 * lander joins (its start and its first refused take, seconds apart); its polls while the wait is
 * live and its turn never judge it again, and a wait lapses only after WAIT_MAX_MS (4 h). A
 * check:local with Postgres takes 40 minutes from main's tip T; that day main took 2.17 non-tidy
 * commits an hour, a landing being about 1.1 of them (38 in 34 landings over 17.5 h). On average
 * 2 and 71 minutes would do: 40/60 x 2 = 1.33 commits, rounded up, on a T committed up to one mean
 * landing interval (30 minutes) before the check, 30 + 40 strictly under 71. That day's case is not
 * the mean: one builder's check saw 3 non-tidy commits land inside its 40 minutes, which 2 would have
 * refused. A limit of 3 admits that day's case; P(<= 3) = 0.94 at that day's mean (1.45 over 40 minutes), so about
 * 6% of 40-minute checks re-check; 4 would add a margin (0.98) and was not chosen because the owner
 * asked for the smallest. The age is sized to that day's largest gap between landings, not the mean:
 * 89 minutes (the 90th percentile is 51) as T's age when the check begins, plus the 40-minute
 * check, plus 1 for the strict "under" and the lander's start: 130 minutes. Against the old 3
 * commits and 2 h (tidies included, so roughly 1.5 landings, an approximation), this is looser in
 * code landings (3 non-tidy, about 3 landings) and slightly in age (130 against 120 minutes);
 * safety is unchanged, since the lander runs check:local again on the rebased tree under the lease
 * before any push (unless the rebase was inert). The median wait of 87 minutes then keeps its turn whatever the limits, since
 * nothing judges it again: at its turn, 127 minutes after the check began, it may be 5 or more
 * non-tidy commits behind on a base over 3 h old, and it takes the lease, rebases and checks the
 * combined tree.
 */
export const READY_BEHIND = 3;
export const READY_AGE_MS = 130 * 60_000;
/**
 * How many of main's first-parent commits `readiness` reads back looking for the base: a base
 * further back is refused (it fails closed), and is unreachable in practice within READY_AGE_MS.
 */
const READY_SCAN = 200;

/**
 * Whether the checkout at `cwd` is ready to join the queue, after
 * fetching `remote`'s main: `{ problem: null, tree, base }`, or `{ problem }` saying why not and
 * what to run. Ready means `.harness-check` records a pass for HEAD's tree whose `base:` is on HEAD's
 * first-parent chain and on the fetched main's, at most READY_BEHIND non-tidy first-parent commits
 * behind it, and (unless none has landed on it) committed under READY_AGE_MS before `now`. A tidy
 * commit is one whose final trailer block, as git parses it, says `Tidy: pnpm tidy`, with a
 * `Tidy-now` and no `Reviewed-by`; a forged one on main only lets a staler check join. The lander
 * still checks under the lease, or keeps this check across an inert rebase (land.mjs): this is
 * readiness, not trust.
 */
export function readiness(cwd, remote = 'origin', { now = Date.now() } = {}) {
  const f = readGit(cwd, ['fetch', '-q', '--no-tags', '--no-recurse-submodules', remote, 'main']);
  if (f.status !== 0) return { problem: `can't fetch ${remote}'s main (${f.stderr.trim()})` };
  const rev = (spec) => {
    const r = readGit(cwd, ['rev-parse', '--verify', '-q', '--end-of-options', spec]);
    return r.status === 0 ? r.stdout.trim() : null;
  };
  const fetched = rev('FETCH_HEAD^{commit}');
  const head = rev('HEAD^{commit}');
  const tree = rev('HEAD^{tree}');
  if (fetched === null || head === null || tree === null) {
    return { problem: "can't read HEAD or the fetched main" };
  }
  const short = (sha) => sha.slice(0, 7);
  if (head === fetched) return { problem: 'HEAD is origin/main: there is nothing to land' };
  const top = readGit(cwd, ['rev-parse', '--show-toplevel']).stdout.trim() || cwd;
  let marker;
  try {
    marker = readFileSync(join(top, '.harness-check'), 'utf8');
  } catch {
    return { problem: `no passing check:local is recorded (no .harness-check): ${READY_FIX}` };
  }
  const checked = marker.split('\n')[0].trim();
  if (checked !== tree) {
    return {
      problem: `the recorded pass is for tree ${short(checked || 'none')}, not HEAD's ${short(tree)}: ${READY_FIX}`,
    };
  }
  const base = /^base: ([0-9a-f]{40}(?:[0-9a-f]{24})?)$/m.exec(marker)?.[1] ?? null;
  if (base === null) {
    return {
      problem: `the recorded pass names no base (a check:local from before its base: line): ${READY_FIX}`,
    };
  }
  // HEAD's commits sit on the base: the oldest first-parent commit after it has it as parent.
  const chain = readGit(cwd, ['rev-list', '--first-parent', `${base}..${head}`]);
  const oldest = chain.status === 0 ? chain.stdout.trim().split('\n').at(-1) : '';
  if (oldest === '' || rev(`${oldest}^1`) !== base) {
    return {
      problem: `HEAD doesn't have its check's base ${short(base)} on its first-parent chain: ${READY_FIX}`,
    };
  }
  // Main's first-parent commits, newest first, each with its Tidy, Tidy-now and Reviewed-by
  // trailers (only the final trailer block, as git parses it, never a body line that looks like
  // one). A tidy commit has the shape the gate takes as one: `Tidy: pnpm tidy` and a
  // Tidy-now (fast-path.mjs's tidyStructure), and no review trailers (check-review.mjs takes a
  // reviewed commit as reviewed code); anything else counts as code. No signature lines:
  // a log.showSignature setting would print them into the records.
  const recent = readGit(cwd, [
    '-c',
    'log.showSignature=false',
    'log',
    '--first-parent',
    `--max-count=${READY_SCAN}`,
    '--format=%H%x01%(trailers:key=Tidy,valueonly,unfold)%x01%(trailers:key=Tidy-now,valueonly,unfold)%x01%(trailers:key=Reviewed-by,valueonly,unfold)%x00',
    '--end-of-options',
    fetched,
  ]);
  let behind = -1;
  if (recent.status === 0) {
    let code = 0;
    for (const entry of recent.stdout.split('\0')) {
      const [hash = '', tidy = '', tidyNow = '', reviewed = ''] = entry
        .replace(/^\n/, '')
        .split('\x01');
      if (hash === base) {
        behind = code;
        break;
      }
      const isTidy =
        tidy.split('\n').some((v) => v.trim() === 'pnpm tidy') &&
        tidyNow.trim() !== '' &&
        reviewed.trim() === '';
      if (!isTidy) code += 1;
      if (code > READY_BEHIND) break;
    }
  }
  if (behind < 0) {
    return {
      problem: `the check ran on ${short(base)}, not within ${READY_BEHIND} non-tidy first-parent commits of main ${short(fetched)}: ${READY_FIX}`,
    };
  }
  if (behind > 0) {
    const ct = Number(readGit(cwd, ['log', '-1', '--format=%ct', base]).stdout.trim()) * 1000;
    if (!(now - ct < READY_AGE_MS)) {
      return {
        problem: `the check ran on main ${short(base)}, ${behind} non-tidy behind main ${short(fetched)} and committed ${READY_AGE_MS / 60_000} minutes or more ago: ${READY_FIX}`,
      };
    }
  }
  return { problem: null, tree, base };
}

/**
 * Releases `who`'s lease at `now` if it holds it: `{ ok, why }`; a non-holder's release is refused.
 * Confirmed: after its line goes in, the tip is read
 * again, and a release lost to a racer's line is tried again on the moved tip, up to `tries` lines.
 * A lease no longer this session's on a later read (released, or expired meanwhile) is ok.
 */
export function release(
  cwd,
  who,
  now,
  remote = 'origin',
  { tries = APPEND_TRIES, read = readTip } = {},
) {
  return settle(
    cwd,
    who,
    now,
    remote,
    { tries, read },
    {
      mine: (state) => sameOwner(state.holder, who),
      none: 'this session holds no lease',
      done: 'released',
      line: `release ${who.letter} ${who.session} ${iso(now)}`,
    },
  );
}

/** Takes `who` out of the queue at `now` if it has a live wait: `{ ok, why }`, confirmed as `release` is. */
export function unwait(
  cwd,
  who,
  now,
  remote = 'origin',
  { tries = APPEND_TRIES, read = readTip } = {},
) {
  return settle(
    cwd,
    who,
    now,
    remote,
    { tries, read },
    {
      mine: (state) => state.waiters.some((w) => sameOwner(w, who)),
      none: 'this session is not in the queue',
      done: 'left the queue',
      line: `unwait ${who.letter} ${who.session} ${iso(now)}`,
    },
  );
}

/**
 * Appends `line` while `mine(state)` holds, reading the tip before each try and once after the
 * last line went in: `{ ok, why }`. Not `mine` on the first read is `none` (refused); on a later
 * read it is done, `confirmed` when this call's own line went in. `local`: a failure a retry can't
 * mend.
 */
function settle(cwd, who, now, remote, { tries, read }, { mine, none, done, line }) {
  let failed = null;
  let appended = false;
  for (let i = 0; ; i += 1) {
    const tip = read(cwd, remote);
    if (!mine(stateOf(tip.history, now, tip.records))) {
      if (i === 0) return { ok: false, why: none };
      return {
        ok: true,
        confirmed: appended,
        why: appended ? done : `${done} meanwhile (not by this call)`,
      };
    }
    if (i >= tries) break;
    failed = append(cwd, tip, line, remote);
    if (failed === null) appended = true;
    else if (isLocalFailure(failed)) return { ok: false, why: failed, local: failed };
  }
  return {
    ok: false,
    why:
      failed === null
        ? `the ${line.split(' ')[0]} line went in, yet a re-read still shows it undone`
        : `${failed}, ${tries} times`,
  };
}

/** `status`'s lines for `state` at `now`: the holder, any reservation, then the queue. */
export function statusLines(state, now) {
  const { holder, reserved, waiters } = state;
  const lines = [
    holder
      ? `the lease: Session ${holder.letter} (${holder.session}) until ${iso(holder.expires)}`
      : 'the lease: free',
  ];
  if (reserved) {
    lines.push(
      `reserved for Session ${reserved.letter} (waiting since ${hhmm(reserved.at)} local time) until ${hhmm(reserved.until)} local time`,
    );
  }
  for (const m of state.missed ?? []) {
    if (now - m.until > MISSED_SHOWN_MS) continue;
    lines.push(
      `missed its turn: Session ${m.letter} (${m.session}), reserved ${hhmm(m.from)} to ${hhmm(m.until)} local time and not taken`,
    );
  }
  if (!holder && !reserved && waiters.length > 0) {
    lines.push('first come: every waiter in the queue has had its turn while the lease was free');
  }
  for (const w of waiters) {
    const age = Math.max(0, Math.floor((now - w.at) / 60_000));
    const record = w.checked
      ? `, checked tree ${w.checked.tree.slice(0, 7)} on main ${w.checked.base.slice(0, 7)}`
      : '';
    lines.push(
      `waiting: Session ${w.letter} (${w.session}) for ${age} min, since ${hhmm(w.at)} local time${record}`,
    );
  }
  return lines;
}

/** Why `who` may not land now, or null (`pnpm push`): it must hold an unexpired lease. */
export function requireProblem(cwd, who, now, remote = 'origin') {
  const held = stateOf(readTip(cwd, remote).history, now).holder;
  if (held && sameOwner(held, who)) {
    if (held.expires - now >= MARGIN_MS) return null;
    return "this session's landing lease has under 2 minutes left: renew it (`pnpm lease take`)";
  }
  if (held) return `Session ${held.letter} holds the landing lease until ${iso(held.expires)}`;
  return 'this session holds no landing lease: run `pnpm lease take` before the final check:local';
}

/**
 * When `who`'s current, unexpired lease was taken (ms; a renewal keeps the first take's instant), or
 * null: none, another session's, or a take dated after `now`. `pnpm push` writes it into the tidy
 * commit's `Tidy-lease` trailer, for the metrics' time under the lease.
 */
export function takenAt(cwd, who, now, remote = 'origin') {
  const held = stateOf(readTip(cwd, remote).history, now).holder;
  if (!held || !sameOwner(held, who) || held.taken > now) return null;
  return held.taken;
}

/**
 * Whether the commit being made in `cwd` is a lease commit (the hook exception), given its message
 * (null for the pre-commit hook, which can't see it): `{ lease: bool, problem }`. `lease` false means
 * the caller's normal checks apply; a problem means refuse. `author` is the commit's author name
 * (git sets GIT_AUTHOR_NAME for the hooks): a lease commit's may hold no control character, so a
 * readiness record can't carry a separator `readTip` reads by.
 */
export function leaseCommitCheck(cwd, message, author = process.env.GIT_AUTHOR_NAME ?? '') {
  const head = git(cwd, ['symbolic-ref', '-q', 'HEAD']).stdout.trim();
  const onLease = head === LEASE_REF;
  if (!onLease) {
    if (message !== null && leaseShaped(message)) {
      return { lease: false, problem: 'a lease-shaped message off the lease branch' };
    }
    return { lease: false, problem: null };
  }
  // eslint-disable-next-line no-control-regex -- the control characters are what is refused
  if (/[\x00-\x1f\x7f]/.test(author)) {
    return { lease: true, problem: "a lease commit's author name holds a control character" };
  }
  const tree = git(cwd, ['write-tree']).stdout.trim();
  if (tree !== EMPTY_TREE)
    return { lease: true, problem: `${LEASE_BRANCH} holds only empty trees` };
  const parent = git(cwd, ['rev-parse', '-q', '--verify', 'HEAD^{commit}']);
  if (parent.status === 0) {
    const p = parent.stdout.trim();
    const ptree = git(cwd, ['rev-parse', `${p}^{tree}`]).stdout.trim();
    const pmsg = git(cwd, ['log', '-1', '--format=%B', p]).stdout;
    if (ptree !== EMPTY_TREE || parseLine(pmsg) === null) {
      return { lease: true, problem: `${LEASE_BRANCH}'s tip isn't a lease commit` };
    }
  }
  if (message !== null && parseLine(message) === null) {
    return {
      lease: true,
      problem: 'a lease commit is one `lease …`, `release …`, `wait …` or `unwait …` line',
    };
  }
  return { lease: true, problem: null };
}

function checkoutRoot(cwd) {
  const top = readGit(cwd, ['rev-parse', '--show-toplevel']);
  if (top.status !== 0 || !top.stdout.trim()) throw new Error('expected a Git checkout');
  return top.stdout.trim();
}

function storedId(top) {
  const path = join(top, '.harness-id');
  if (!lstatSync(path, { throwIfNoEntry: false })?.isFile())
    throw new Error('expected a regular .harness-id file; run new-id once in a fresh clone');
  const id = readFileSync(path, 'utf8').trim();
  if (!/^session_[A-Za-z0-9]{1,64}$/.test(id)) throw new Error('invalid .harness-id');
  return id;
}

/** Shells share the clone’s identity. Never use a provider ID or an inherited shell value. */
export function whoAmI(cwd) {
  const top = checkoutRoot(cwd);
  let letter = '';
  try {
    letter = readFileSync(join(top, '.harness-session'), 'utf8').trim().toUpperCase();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  if (!new RegExp(`^[${LETTERS}]$`).test(letter))
    throw new Error('no session letter in .harness-session');
  return { letter, session: storedId(top) };
}

function changeId(cwd, rotate) {
  const top = checkoutRoot(cwd);
  const path = join(top, '.harness-id');
  const id = 'session_' + randomUUID().replaceAll('-', '');
  const create = (file) => writeFileSync(file, id + '\n', { flag: 'wx', mode: 0o600 });
  if (!rotate) {
    try {
      create(path);
    } catch (error) {
      if (error.code !== 'EEXIST') throw error;
      throw new Error('.harness-id already exists; keep it across shells or use rotate-id for a replacement');
    }
    return id;
  }

  // A role change must not hide a lease or wait held under the previous letter.
  const old = storedId(top);
  const tip = readTip(top);
  if (tip.message !== null && !parseLine(tip.message))
    throw new Error('cannot verify the lease tip');
  const state = stateOf(tip.history, Date.now(), tip.records);
  if (state.holder?.session === old) throw new Error('release the lease before rotating');
  if (state.waiters.some((w) => w.session === old))
    throw new Error('leave the queue with unwait before rotating');

  const temp = path + '.new';
  create(temp);
  try {
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
  return id;
}

/** What `--release-quiet` says when the lease could not be given back. */
export const QUIET_FAILED = (why) =>
  `lease: the release FAILED (${String(why).replace(/\s+/g, ' ').trim()}); this session may still hold the lease, which blocks the queue until it expires: run \`node scripts/lease.mjs release\`, then \`node scripts/lease.mjs status\``;

function main(argv) {
  const cwd = process.cwd();
  const [cmd, arg] = argv;
  if (cmd === '--hook-pre-commit' || cmd === '--hook-commit-msg') {
    const message = cmd === '--hook-commit-msg' ? readFileSync(arg, 'utf8') : null;
    const r = leaseCommitCheck(cwd, message);
    if (r.problem) {
      console.error(`Commit refused: ${r.problem} (the landing lease).`);
      return 1;
    }
    // 0: a lease commit, accepted; 3: not one, the hook's normal checks follow.
    return r.lease ? 0 : 3;
  }
  const now = Date.now();
  let lock;
  try {
    // Serialise identity changes with CLI claims in this clone. A detached lander has
    // its own lock and must be stopped before reusing the checkout.
    if (['new-id', 'rotate-id', 'take', 'wait'].includes(cmd)) {
      const common = readGit(cwd, ['rev-parse', '--git-common-dir']);
      if (common.status !== 0) throw new Error('expected a Git checkout');
      const dir = resolve(cwd, common.stdout.trim());
      const path = join(dir, 'harness-id.lock');
      try {
        writeFileSync(path, String(process.pid), { flag: 'wx', mode: 0o600 });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        throw new Error(
          'harness-id.lock protects this clone’s identity. Another command may still be running ' +
            'or a previous command may have died. See “Reusing a clone” in docs/05-landing-lease.md ' +
            'before clearing the lock.',
        );
      }
      lock = path;
      if (cmd === 'new-id' || cmd === 'rotate-id') {
        if (existsSync(join(dir, 'harness-land', 'lock')))
          throw new Error('stop the lander before changing identity');
        console.log(changeId(cwd, cmd === 'rotate-id'));
        return 0;
      }
    }
    if (cmd === 'status') {
      const tip = readTip(cwd);
      console.log(statusLines(stateOf(tip.history, now, tip.records), now).join('\n'));
      return 0;
    }
    const who = whoAmI(cwd);
    const ready = () => readiness(cwd);
    if (cmd === 'take') {
      const r = take(cwd, who, now, 'origin', { ready });
      console[r.ok ? 'log' : 'error'](`lease: ${r.ok ? 'taken' : 'refused'}: ${r.why}`);
      return r.ok ? 0 : 1;
    }
    if (cmd === 'wait') {
      const r = wait(cwd, who, now, 'origin', { ready });
      console[r.ok ? 'log' : 'error'](`lease: ${r.why}`);
      return r.ok ? 0 : 1;
    }
    if (cmd === 'unwait') {
      const r = unwait(cwd, who, now);
      console[r.ok ? 'log' : 'error'](`lease: ${r.why}`);
      return r.ok ? 0 : 1;
    }
    if (cmd === 'release' || cmd === '--release-quiet') {
      const r = release(cwd, who, now);
      if (cmd === 'release') console[r.ok ? 'log' : 'error'](`lease: ${r.why}`);
      // Quiet when there is nothing to say, never when the lease stays held: the release
      // is retried and confirmed in `release`, and a failure is said, though still not fatal.
      else if (!r.ok && r.why !== 'this session holds no lease') console.error(QUIET_FAILED(r.why));
      return r.ok || cmd === '--release-quiet' ? 0 : 1;
    }
    if (cmd === '--taken') {
      // Never fatal: no instant is no trailer, and `--require` after it refuses a missing lease.
      const taken = takenAt(cwd, who, now);
      if (taken !== null) console.log(iso(taken));
      return 0;
    }
    if (cmd === '--require') {
      const problem = requireProblem(cwd, who, now);
      if (problem !== null) console.error(`push: ${problem}; nothing was pushed.`);
      return problem === null ? 0 : 1;
    }
  } catch (error) {
    if (cmd === '--release-quiet') console.error(QUIET_FAILED(error.message));
    if (cmd === '--release-quiet' || cmd === '--taken') return 0;
    console.error(`lease: ${error.message}`);
    return 1;
  } finally {
    if (lock) rmSync(lock, { force: true });
  }
  console.error(
    'usage: lease.mjs new-id | rotate-id | take | wait | release | unwait | status | --require | --release-quiet | --taken',
  );
  return 2;
}

const self = fileURLToPath(import.meta.url);
if (process.argv[1] && resolve(process.argv[1]) === self) process.exit(main(process.argv.slice(2)));
export const LEASE_SCRIPT = self;
export const SCRIPTS_DIR = dirname(self);
