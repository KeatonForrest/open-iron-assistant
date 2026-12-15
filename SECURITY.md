# Security policy

## Reporting a vulnerability

Please report security problems **privately**, through GitHub's private vulnerability reporting:
the **Security** tab of this repository → **Report a vulnerability**. Please don't open a public
issue, pull request or discussion about a vulnerability.

Reports are welcome about this code and about the maintainer's hosted instance
(`liftersledger.knurling.dev`). The best place to test is your own copy (see
[docs/self-hosting.md](docs/self-hosting.md)): it runs the same code, and you control the invite
list. The hosted instance is by invitation; without an account, keep to what any visitor can
reach (the sign-in pages and public endpoints). Never access, change or delete another person's
data, and don't run load or denial-of-service tests against the hosted instance.

A useful report has:

- what is affected (a file, an endpoint or a tool) and the version or commit,
- the steps to reproduce it, with the requests or tool calls involved,
- what you expected and what happened, and the impact you think it has.

## What to expect

Open Iron Assistant has one maintainer, so these are aims, not guarantees:

- We aim to acknowledge a report within 7 days and to tell you whether we can reproduce it.
- We'll keep you informed while we work on a fix, and agree a disclosure date with you. 90 days
  from the report is the usual ceiling.
- Once a fix is released we'll publish a GitHub security advisory and, if you want, credit you.

There is no bug bounty.

## Supported versions

Only the latest release on the default branch gets security fixes. If you self-host, keep your
copy up to date (see "Upgrading" in the README).

## If you self-host

Your copy is operated by you. Keep `GOOGLE_CLIENT_SECRET` and `ALLOWLIST_KEY` secret, keep the
invite list (`ALLOWED_EMAILS`) to the people you mean to let in, and restrict your Google OAuth
client's redirect URIs to your own `/callback` address.
