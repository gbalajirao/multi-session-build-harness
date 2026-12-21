# 7. The review budget

## Why a budget

Every push costs a review, a full check and a turn on the lease. Left alone, sessions push one
finding at a time, the queue fills, and each landing forces the next waiter to check again. Token
spend rises and throughput falls. The first fix was a cap on pushes. The second, better one was a
budget on reviews.

## The rule

- Each session has **12 units** of review a day as the standing figure, and 16 in a heavy period
  the owner opens with an end date. A full review costs 2 and a light one costs 1: at 16, that is
  eight full, sixteen light, or a mix.
- The first line of the commit's `Review:` paragraph names exactly one depth, `full` or `light`.
  `tidy.mjs` counts units from that word, from git alone, on the local date.
- **Outside the budget:** the sweeps' own commits, and a fix for a high finding.
- **One push per plan sub-item or per half-day of work**, not per finding. Two light sub-items
  may share a push. Money, sign-in, migrations and gate changes go one per push.
- A session past its limit may draw only units another session has given up for the day, with a
  `Review-units-released: <date>` trailer on that session's own commit, and may draw at most as
  many again as its own daily limit.
- The push script refuses a push that would take the session past what it may use.

## The ladder that led here

| Step | Rule                                             | What it taught                                               |
| ---- | ------------------------------------------------ | ------------------------------------------------------------ |
| 1    | No limit                                         | Sessions pushed one finding at a time                        |
| 2    | Push caps: 6 a session a day, 12 in all          | It counted pushes, not what each push cost to review         |
| 3    | Caps raised for a crunch week, with a ceiling    | A ceiling against a runaway session is not a budget          |
| 4    | Review units, full against light                 | Cost follows risk; sessions batch small things on their own  |
| 5    | Released units                                   | An idle session's allowance is not wasted                    |

## Token throttling

Review units bound the review spend. They do not bound a session's own thinking. Three plain
rules covered most of the rest:

- the inner loop is the fast check; the full check is the gate, and the rules aim at one run of
  it per landing;
- the stronger model is used where a mistake is expensive, and nowhere else;
- no session throttles itself to save tokens without the owner's word. A session that goes quiet
  to be frugal looks exactly like a session that is stuck.

Write temporary changes to any of these numbers with an end date, and have the script read the
date. A temporary rule with no expiry in the code becomes permanent by accident.
