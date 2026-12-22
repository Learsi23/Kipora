# Security policy

Kipora runs AI agents that can touch money, email and personal data, so security reports are taken seriously.

## Report a vulnerability

**Please do not open a public issue.** Report it privately on GitHub instead:

1. Go to the [Security tab](https://github.com/Learsi23/Kipora/security) of this repository.
2. Click **Report a vulnerability**.

Include what is affected (package and version), how to reproduce it, and what an attacker could do with it.

You will get an answer within 7 days. Once the problem is confirmed, a fix is prepared and released, and the advisory is published afterwards. You are credited in it if you want to be.

## What counts

For example:

- An approval that can be skipped, or a run that continues without the decision it needs.
- Text from outside (a web page, an email, a document) that gets an agent to act without approval.
- A way to change the ledger without `verify` noticing, or to forge a run's signature.
- Secrets or erased personal data that end up readable in the records.
- An API key that can do more than its scopes, tenant or agents allow.

A model that gives a wrong or silly answer is not a vulnerability by itself, unless it gets past one of Kipora's protections.

## Supported versions

Only the latest published version of each package gets security fixes.
