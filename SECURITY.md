# Reporting a security issue

Use [GitHub private vulnerability reporting](https://github.com/gbalajirao/yoktra/security/advisories/new)
for suspected security issues in Yoktra. On the repository's Security tab,
choose **Report a vulnerability**. Please keep details out of public issues,
pull requests and discussions.

Include the affected version or commit, expected behaviour, impact and a
minimal example using invented data in disposable local clones. Tell us which
permissions were needed. Omit real tokens, provider IDs, personal information
and private repository contents. If a credential was exposed, revoke or rotate
it with the issuing provider before reporting.

We investigate reports against the current main branch. Include the tag if
you used a release. The maintainer will follow up in the private advisory
to coordinate a fix and disclosure. Report vulnerabilities in a deployment
directly to its operator.

The landing lease coordinates cooperating sessions. Its identifiers do not
authenticate users. Repository permissions, independent checks and deployment
authorisation remain the adopter's responsibility. See the
[trust model](README.md#security-and-trust-model).
