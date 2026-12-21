# Review brief

You are reviewing one push. You have not seen the work. Read this page and the diff, and nothing
the author says about the diff.

## Check

1. Does the change do what its commit message says, and only that?
2. Are the tests in the same change, and would they fail without it?
3. Does it break a rule in the contribution rules? Name the rule.
4. For a full review: money, sign-in, consent, migrations and gate files line by line. What
   happens on a retry, on two requests at once, on bad input?
5. Does a document that describes this behaviour need to change with it?
6. Does the change, or anything you would suggest, alter something the owner has already decided?
   Do not fix it or ask for it in this push: report it as a decision finding for the owner.

## Answer

```
Verdict: APPROVE | REJECT
Depth: full | light
Tree: <tree id you read>
Findings:
- <severity> <file:line> <what is wrong, and what would make it right>
```

REJECT on any high or medium finding. Do not suggest style changes. Do not repair the code.
