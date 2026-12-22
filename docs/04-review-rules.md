# 4. Review rules

## Every commit is read by someone who did not write it

Before a commit, the session starts a fresh reviewer with no memory of the work. The reviewer
gets the review brief (`templates/review-brief.md`) and the diff. It returns APPROVE or REJECT,
with findings graded high, medium or low.

- **One review, then one verification.** After a REJECT the session repairs and the same reviewer
  verifies the repair. Two repair rounds at most; after that the change is split, and the open
  points become findings first.
- **No fix chains.** A finding below medium rides the next planned push. It does not get a push
  of its own.
- **Depth follows risk.** Full review for money, sign-in and sessions, consent, migrations, the
  gate and the agent settings, and for the tests of those. Light review for documents, copy and
  other tests. The riskiest change in a push sets the depth for the whole push.
- **Gate changes are security changes.** A change to any file that decides what gets checked or
  how takes a full review and a separate security read, and the owner's approval before it is
  built.

## How a review is recorded

In the commit message, as trailers the `commit-msg` hook checks:

```
Review: full. <review verdict, scope and findings>
Reviewed-by: <reviewer>
Review-tree: <tree id the reviewer read>
Review-patch: <patch id of the diff the reviewer read>
```

Record only completed review work in the commit. The full check may run on the staged tree
before commit or on the committed tree afterwards. Its marker binds a pass to the checked tree
and base revision. Refuse landing if that evidence is missing,
failed or stale. The landing record should include the actual check result,
the final tree, the base and lease ownership at push time.

The patch id lets a review survive a clean rebase: the tree changes, the diff does not. A pure
append to the decisions log may carry a hash of the appended bytes instead, so its review
survives a rebase that moves the end of the file.

Reviewed history is never rewritten. No rebase, amend or force-push of a pushed commit.

## What the gate proves, and what it does not

It proves that some reviewer's verdict names exactly this diff. It does not prove the reviewer
was right, or independent, or that the verdict was not typed by the author. That is a known
limit. The backstops are the periodic reviews below and a walk of the whole history that checks
every commit's trailers.

## Periodic reviews

Three reviews run on triggers, not on a calendar alone. `review-triggers.mjs` evaluates them at
every tidy, and the evening sweep runs whichever is due.

| Review       | Due when                                                                                                   |
| ------------ | ---------------------------------------------------------------------------------------------------------- |
| Security     | Two days after the last; and, by hand, before ticking a plan item that touches money or sign-in (the script cannot detect that one) |
| Architecture | A new module, a migration in a money schema or a new design record; 100 commits; a source file past 600 lines or grown by a quarter; a new import edge or cycle; the full check a fifth slower; or ten days |
| Usability    | A user-facing plan item about to be ticked; 15 user-facing commits; more than ten lines of localised copy changed; or ten days. Before a release it is run by hand |

Each is done by a fresh reader that built none of the code, writes a dated report, logs its
findings and commits once. That commit is the cycle's marker. When two are due on the same day,
one reader writes both.

A refactor that a review recommends changes no behaviour, and says so in its commit.
