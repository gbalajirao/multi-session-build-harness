# 3. Starting a session, and handing one over

## The first page

A new container reads one page and nothing else (`templates/session-start.md`). It covers these
points; the template folds the second into its first section:

1. **Who you are.** Write your letter to an untracked file in the clone, and your start time
   beside it. The push script reads both.
2. **Getting listed.** Send your session id to Session A, which adds one line to the rotation log
   in the session list. The push script refuses a session the list does not name as its letter's
   current holder, so a new session cannot land until that line is on main.
3. **Your queue.** The first item not done; your predecessor's last Status line says where it
   stopped.
4. **How you land.** Only through the landing command. The agent settings allow that one command
   and nothing else that reaches main.
5. **When to stop.** A refused landing: send Session A the exact text and wait. A degraded
   container: say so and stop. A question only the owner can answer does not stop you: log it as
   a decision finding and carry on with the default.
6. **Never.** Never force-push, never rewrite a pushed commit, never skip the hooks, never look
   for another route to main.

## A new operations lead

Session A cannot list itself, because it is the one that edits the list. So a new Session A sends
its id to the owner, and the owner types one line naming that id in a builder's thread. That
builder logs the owner's word in the decisions log, lands it, and then lands the one rotation-log
line. The push script refuses the line unless the logged word naming the same id is already on
main. Two pushes, about an hour, and no session can promote itself.

## The handoff note

A session that is about to be replaced writes, in the inbox or a handoff file:

- where each open item stands, with the commit or branch that holds it;
- what is waiting, on whom, and since when;
- anything parked on a branch, by name, and whether it was reviewed;
- scheduled tasks it owns, so the successor can copy them and the outgoing session can disable
  its own;
- mistakes worth not repeating.

No ids, no secrets. The test of a handoff note is whether a successor that remembers nothing can
start within minutes.

## The decisions log as a write-ahead log

The moment the owner types a decision into any session's thread, that session appends it to the
decisions log, word for word, before acting on it. Status lines are appended under the entry as
work proceeds. The watchdog flags an entry that has stayed "received" for more than two hours.
This is the one record that survives every rotation.
