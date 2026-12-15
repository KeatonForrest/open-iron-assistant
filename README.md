# Open Iron Assistant

Open Iron Assistant is the open-source code behind **Lifters Ledger** (by Knurling), a
strength-training record that you use through your AI assistant. It has no app of its own: it is
a remote [MCP](https://modelcontextprotocol.io/) server, and the assistant calls it. "Bench 225 for
8, 8, 7" becomes three typed sets with a receipt. The record, not the conversation, is the source
of truth: the assistant interprets what you say, and the server checks it, applies the rules and
stores the facts.

- **The code is open to everyone.** Download it, fork it and run your own copy on your own
  Cloudflare account: [docs/self-hosting.md](docs/self-hosting.md). On your copy, you decide who
  can sign in.
- **The maintainer's hosted copy, Lifters Ledger, is invite-only** (see
  [Hosted instance](#hosted-instance)).
- **Status:** early, with one maintainer. Expect breaking changes before 1.0.
- **License:** Apache-2.0. The name is not licensed with the code: [License and trademarks](#license-and-trademarks).

## The problem it solves

An assistant can talk about training, but a conversation is a poor place to keep it: it forgets,
it guesses, and it can report a save that never happened. Open Iron Assistant gives the assistant a
place to put sets that is exact and durable, and a set of rules it can't talk its way around:

- A set is saved only when the server commits it, and the assistant gets a receipt to quote.
  Retrying the same save never creates a duplicate.
- Unknown stays unknown. A missing weight or unit is asked for, never filled in with a guess.
- Corrections keep the earlier values in history.
- Targets, programs and starting weights come from the server's rules, which cite their basis
  (a study, a coaching convention or a product default), not from the model.

## What it does

The server exposes 21 MCP tools. Each carries MCP tool annotations: read-only or write, and
destructive for the three that replace or remove data (activating a program, correcting or
voiding a set, deleting the account).

| Area | Tools | What a lifter can do |
|---|---|---|
| Profile | `profile_get`, `profile_update`, `reference_set` | Units, timezone, equipment, experience and goal; what you currently lift for a movement, as a starting point |
| Exercises | `exercise_search`, `exercise_get`, `exercise_substitute` | Turn "incline DB press" into a catalog exercise; see what it works; rank alternatives when equipment is busy |
| Programs | `program_preview`, `program_activate`, `program_get` | Draft a program from goal, days, time and equipment (or check your own plan), review it, then activate it |
| Workouts | `workout_get_next`, `workout_start`, `workout_log_sets`, `workout_correct_set`, `workout_swap_exercise`, `workout_complete` | Today's workout with targets and starting weights, logging sets, fixing a set, swapping a lift for today, finishing |
| History | `workout_history`, `training_summary`, `operation_get` | Past workouts, what recent training adds up to (from logged sets only), and "did that save?" |
| Account | `account_export`, `account_delete_preview`, `account_delete` | Export everything stored; delete the account in two confirmed steps |

Where the assistant supports [MCP Apps](https://modelcontextprotocol.io/), Open Iron Assistant also
shows small cards in the chat: today's workout, the set just saved or corrected, a finished
workout, alternatives, history and a program preview. Taps on a card call the same tools.

Sign-in is OAuth 2.1 with Google as the identity provider. The server is its own authorization
server in front of Google, so assistants register as clients (Client ID Metadata Documents first,
Dynamic Client Registration as a fallback).

## Current limitations

- **No progression yet.** Programs give targets and starting weights, but they don't yet adapt
  to what you logged. History import and plate math are also not built.
- **Google sign-in only.** No other identity provider is built in.
- **No sign-up flow.** Whoever runs a copy lists the Google accounts that may sign in
  (`ALLOWED_EMAILS`); a stranger can't create an account. On your own copy, that list is yours.
- **Cloudflare only.** The server is a Cloudflare Worker with D1 and KV; it does not run on other
  platforms without porting.
- **Rate limits are per location.** Cloudflare's rate-limit counters are kept per Cloudflare
  location, not worldwide, so the per-minute limits below are approximate.
- **English only**, and the exercise catalog is curated and finite (147 exercises in this release).
- **Built for Claude and ChatGPT.** Other clients can sign in only under the rules in
  [Connecting an assistant](#connecting-an-assistant), and have had little use.

## How it's built

- One Cloudflare Worker serves the OAuth endpoints, the MCP endpoint (`/mcp`) and the cards.
- **D1** (SQLite) holds every lifter's record; **KV** holds OAuth grants, hashed tokens and
  client registrations. Schema: [`migrations/`](migrations/).
- Business rules (set parsing, program generation, substitution) are pure functions in
  `src/domain/`. Every write goes through one guarded, idempotent commit path in `src/storage/`.
  The MCP layer in `src/mcp/` is a thin shell that takes the user from the sign-in, never from
  tool input.
- Tests run inside the Workers runtime (workerd) with a local D1, through a real MCP client.

More in [docs/architecture.md](docs/architecture.md); words used in the code are defined in
[GLOSSARY.md](GLOSSARY.md).

## Hosted instance

The maintainer runs a hosted copy, Lifters Ledger, at `https://liftersledger.knurling.dev/mcp`.
It is invite-only, for people the maintainer knows. There is no request form, and an account
that isn't on its list can't sign in.

To use the software yourself, run your own copy ([Self-hosting](#self-hosting)). It is the same
code, and you decide who can sign in.

The hosted instance is operated by Keaton Forrest (Knurling). A copy you run yourself is operated
by you, and you are responsible for its users' data.

## Self-hosting

What you need: a Cloudflare account, Node.js 24 and pnpm 12, a Google Cloud project for the
OAuth client, and about 30 minutes. The full guide, written for someone who has never seen this
project, is [docs/self-hosting.md](docs/self-hosting.md). In short:

```sh
git clone <this repository> && cd <folder>
pnpm install
cp .dev.vars.example .dev.vars      # your Google client, your invite list, a random key
pnpm db:migrate:local
pnpm dev                            # http://localhost:8787/mcp
```

Configuration:

| Name | Kind | What it is |
|---|---|---|
| `PUBLIC_ORIGIN` | variable (`wrangler.jsonc`) | The one address the Worker answers on; the OAuth issuer. Requests to any other origin get 421 |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | secret | Your Google OAuth client. Redirect URI: `${PUBLIC_ORIGIN}/callback` |
| `ALLOWED_EMAILS` | secret | Comma-separated invite list, checked on every request |
| `ALLOWLIST_KEY` | secret | Random key; accounts store `HMAC(key, email)`, never the email |
| `DB` | D1 binding | The record |
| `OAUTH_KV` | KV binding | OAuth state |
| `AUTH_LIMITER`, `REGISTER_LIMITER`, `REGISTER_TOTAL_LIMITER`, `USER_LIMITER` | rate-limit bindings | Per minute: 30 sign-in or token requests per IP (`AUTH_LIMITER`); 10 client registrations per IP, per /64 for IPv6 (`REGISTER_LIMITER`); 30 registrations from all callers together (`REGISTER_TOTAL_LIMITER`); 120 MCP calls per user (`USER_LIMITER`). A registration body over 8 KiB is refused before it is counted |

Cost: not measured. A personal copy makes few requests. The rate-limit bindings and cron trigger
it uses have not been checked against the Workers Free plan's limits.

## Connecting an assistant

Add the MCP address, `https://<your origin>/mcp`, to your assistant (in Claude and ChatGPT, as a
custom connector), then sign in with Google when it asks.

Which clients may start a sign-in:

- clients that identify themselves with a Client ID Metadata Document on an `https://` address;
- clients that register themselves (Dynamic Client Registration) with a redirect to Claude
  (`claude.ai`, `claude.com`), ChatGPT (`chatgpt.com`, `chat.openai.com`) or the same machine
  (`localhost`, `127.0.0.1`, `[::1]`), as command-line and desktop tools usually do.

Any other self-registered client is refused ("This app can't connect to Lifters Ledger yet"). The
list is `TRUSTED_REDIRECT_HOSTS` and `trustedRedirect` in `src/auth/authorize.ts`; on your own copy
you can change it, and you take on what that lets in. Whichever client it is, only people on the
invite list can finish signing in. Claude and ChatGPT are the clients the project is built and
tested with; command-line tools and the MCP Inspector are allowed by the rules above but have had
little use.

Opening `/mcp` in a browser shows an error: it is an API endpoint, not a page.

## Security model

- **Who can sign in:** Google accounts whose email is on `ALLOWED_EMAILS`. The list is checked on
  every request, so removing an email cuts that person off at once.
- **What is stored:** the Google account's issuer and subject ID, an HMAC of the email (not the
  email), the profile, programs, workouts, sets and their correction history, and save receipts.
  OAuth tokens are stored as hashes. Request logs carry the tool name, result code and duration,
  not user data.
- **Each user's data is their own.** Every query is scoped to the signed-in user, taken from the
  OAuth grant and never from tool input.
- **Deleting:** `account_delete` (after a confirmed preview) disconnects every client at once and
  purges the data after 7 days. `account_export` returns everything stored.
- **Abuse limits:** the rate limits above, and a daily cap on saves per user.

Report vulnerabilities privately: see [SECURITY.md](SECURITY.md).

## Upgrading

Merge the new release into the branch that holds your deployment settings, then run
`pnpm install`, `pnpm db:migrate:remote` and `pnpm run deploy`. The exact steps, and a backup
command, are in [Upgrading](docs/self-hosting.md#upgrading) in the self-hosting guide. Migrations
only add to the schema. Read [CHANGELOG.md](CHANGELOG.md) first.

## Developing

```sh
pnpm check   # typecheck, the breakage checks still find their targets, every test
pnpm dev     # local Worker on :8787 (PORT=8788 pnpm dev for another port)
pnpm breakage   # slow: break each safeguard on purpose and confirm its test fails
```

## Community

Issues are welcome: bug reports, questions and feature ideas. Pull requests from outside the
project are not accepted; [CONTRIBUTING.md](CONTRIBUTING.md) says why and what to do instead.
Forks are welcome under the license.

## Built with AI assistance

Open Iron Assistant is developed with AI assistance: much of its code and documentation is
written by AI coding agents (Anthropic's Claude) working under the maintainer's direction. The maintainer
sets the requirements, makes the product and design decisions, and decides what is released.
Every change has to pass the full test suite, and the project's safety checks are themselves
tested by breaking them on purpose (`pnpm breakage`).

## License and trademarks

The code is licensed under the [Apache License 2.0](LICENSE); see also [NOTICE](NOTICE).

Lifters Ledger™ and Knurling™ are trademarks of Keaton Forrest. They are not registered, and
the Apache License does not grant any right to use them (section 6). You may use the name to
refer to this project truthfully, for example to say that your software works with Lifters
Ledger. A modified version, or a hosted service run by someone else, must use a different name
and logo and must not suggest it is the official or an endorsed service. Please don't use the
name in another product, company or domain name. The code calls itself Lifters Ledger on its
sign-in pages and to assistants (search `src/` for the name): change those in a copy you run for
other people. To ask about other uses, open an
issue on this repository.
