# Contributing to Yoktra

A useful first contribution is a handover that went wrong. Show us what the next
agent missed and which change to the template helped it pick up the work.

## Choose a starting point

- [Report a bug](https://github.com/gbalajirao/yoktra/issues/new?template=bug-report.yml) with a minimal reproduction.
- [Share a handover experiment](https://github.com/gbalajirao/yoktra/issues/new?template=handover-experiment.yml) using a made-up task and fresh sessions.
- [Suggest a feature](https://github.com/gbalajirao/yoktra/issues/new?template=feature-request.yml) and explain who needs it.
- [Report a security issue privately](SECURITY.md). Keep security details out of public issues and pull requests.

Use synthetic examples throughout. Leave out tokens, private repository URLs,
provider session IDs, customer records and transcripts of real sessions.
Please follow the [code of conduct](CODE_OF_CONDUCT.md).

## Test a change

Fork the repository, make a branch from the latest main and work in a disposable
checkout without private credentials. Use Node.js 22 or later, Bash and Git with
support for `git worktree add --orphan`. No package installation is needed.

```sh
node --test --test-name-pattern="^demo:" tests/lease.test.mjs
node --test tests/lease.test.mjs
git diff --check
```

For a lease change, add a regression test that fails before the fix. Use a local
bare remote and temporary clones as the existing tests do. Never point a test at
a shared repository. The demo simulates prior check results. It exercises the
queue and cannot establish that your own review or deployment controls work.

## Open a pull request

Explain the problem, the change and how you checked it. For changes to
permissions, queue ownership or approvals, describe what must still be refused.
Keep the example rules, scripts and documentation consistent. Identify new
reference behaviour separately from practices used in the original build.

CI checks the JavaScript and hook syntax and runs the lease suite on Node 22
and 24. A maintainer may need to approve a fork's workflow run. Resolve review
conversations before merging. We squash each pull request into one commit.

These instructions cover contributions to Yoktra itself. The
[example contribution rules](rules/CONTRIBUTING-core.md) are for projects
adopting the harness. See the [integration inventory](scripts/README.md)
before installing any example hook.
