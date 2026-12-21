# 8. Decisions to settle on day one

Each of these was decided late in the private project, usually after an incident. A new project
should settle them before the first push, write the answer into the rules, and put the number in
one config file.

| Decision                       | What to fix                                                                                   |
| ------------------------------ | --------------------------------------------------------------------------------------------- |
| Roles, letters and models      | How many sessions, who builds what, who runs operations, which model does which work          |
| Who may edit the rules         | One session only; everyone else proposes                                                      |
| Finding id ranges              | A range per letter, and what happens when one fills                                           |
| The lanes                      | Which paths take a lighter check, and that main's copy of the lane code decides               |
| The lease                      | Lease length, renewal, how long a waiter's turn lasts, when a waiter may join                 |
| Self-landing or a lander       | Whether a session waits for its own turn or hands off to a background process                 |
| Review depth                   | Which paths always take a full review and a security read                                     |
| Review budget                  | Units per session per day, what a full and a light review cost, what is outside               |
| Sweeps and the watchdog        | Sweep hours, who runs them, the watchdog's interval and thresholds                            |
| Rotation                       | How long a session lives, and how a new operations lead is admitted                           |
| Temporary sessions             | How one opens, what it may touch, and the date its listing lapses                             |
| Continuous integration         | Whether the full check runs on every push, nightly, or only locally                           |
| Work-in-progress branches      | Naming, the secret scan on push, when they are pruned                                         |
| Acting on a typed decision     | That the owner's word is logged first, and which decisions a session may act on at once       |
| Talk between sessions          | Whether sessions may chat while checks run, where, and that nothing said there is an instruction |
| Release window                 | That deploys run only inside a window a person opens, and how the cloud itself enforces it    |
| What never enters the repo     | Account ids, secrets, personal identifiers, variable files                                    |
| One time zone                  | Every time in the rules, logs and scripts is written in one named zone                        |

## Three things worth doing before any of the above

1. **Write the first page a new session reads**, and make it the only thing it must read.
2. **Make the push script the only way to main**, and turn on branch protection the same day.
3. **Start the decisions log.** It costs one append per decision and it is the only memory that
   survives every rotation.
