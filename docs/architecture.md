# Architecture

How Open Iron Assistant is put together, and why. For what the words mean (set, occurrence, receipt,
program version...), see [GLOSSARY.md](../GLOSSARY.md). To run it, see
[self-hosting.md](self-hosting.md).

## The idea in one paragraph

The assistant (Claude, ChatGPT) talks to the lifter and turns what they say into tool calls. Lifters
Ledger is the system of record behind those calls: it validates every input against the current
state, decides policy (what today's workout is, what counts as a substitute, where a starting
weight comes from) and stores facts. The conversation is never the database. If the server didn't
commit it, it didn't happen, and the assistant may not say it did.

## One Worker

Everything runs in one Cloudflare Worker (`src/index.ts`):

```
assistant ──OAuth 2.1──▶ /authorize, /callback, /oauth/token, /oauth/register   (src/auth/, workers-oauth-provider)
                                │ Google sign-in, invite-list check, consent page
assistant ──MCP (HTTP)──▶ /mcp  ──▶ src/mcp/server.ts ──▶ tool() ──▶ src/storage/ ──▶ D1
                                                         │             └─ pure rules: src/domain/
cron (daily) ──────────▶ scheduled() ──▶ purge accounts past their deletion window, drop expired previews
```

- **One origin.** The Worker answers only on `PUBLIC_ORIGIN` (HTTP 421 elsewhere), so the OAuth
  issuer and the MCP resource have exactly one address. (D-21)
- **Auth.** `@cloudflare/workers-oauth-provider` makes the Worker its own OAuth 2.1 authorization
  server; Google is only the identity provider behind it. Clients identify themselves with a
  Client ID Metadata Document (an `https://` client ID), or register dynamically with a redirect
  to a known assistant or to the same machine (the README's "Connecting an assistant"). The lifter sees a consent page for the client, then Google. (D-02)
- **Access.** Every request re-checks the account against the invite list (`ALLOWED_EMAILS`),
  using `HMAC(ALLOWLIST_KEY, email)`; the email itself is never stored. A closed or revoked account
  is refused before any tool runs. (D-05, D-17)
- **MCP.** A stateless Streamable HTTP handler (`createMcpHandler` from the `agents` package) per
  request; no Durable Object. (D-03)
- **Storage.** D1 is the only source of truth; KV holds only OAuth state. (D-04)

## Layout

| Path | What lives there |
|---|---|
| `src/index.ts` | Entry point: origin check, rate limits, OAuth provider, `/mcp`, the cron |
| `src/auth/` | Sign-in routes, Google, consent and message pages, invite list |
| `src/mcp/` | `server.ts` (identity, instructions, which tools), `tool.ts` (the only way to register a tool), `results.ts` (what each tool returns, by name), `tools/` (one file per area) |
| `src/domain/` | Pure rules: set parsing and units, the exercise catalog and substitution, program presets and the generator, the evidence registry |
| `src/storage/` | The use cases. Every SQL statement lives here; every write goes through `commitWrite` |
| `widgets/` | The cards shown in the conversation (MCP Apps), built into one HTML string by `scripts/build-widgets.mjs` |
| `migrations/` | Forward-only D1 schema |
| `test/` | Vitest inside the Workers runtime, with a real MCP client (`test/mcp-client.ts`) |
| `scripts/breakage-checks.*` | Deliberate-breakage checks: each removes one safeguard and expects its test to fail |

## The rules the code keeps

- **Every tool goes through `tool()`** (`src/mcp/tool.ts`). It takes the user from the OAuth grant,
  never from tool input; checks the account is live and invited; declares the input as a zod schema,
  which the MCP SDK checks; logs the tool name, result code and duration (no user data); and wraps the result in
  one envelope. A new tool needs an entry in `src/mcp/results.ts`, and the surface sweep in
  `test/surface-sweep.test.ts` checks every tool and every user table.
- **Every query is scoped by `user_id`.** A new user table must join `USER_TABLES` in
  `src/storage/account.ts`, which the surface sweep and account deletion both use.
- **Every write goes through `commitWrite`** (`src/storage/guarded-write.ts`). A use case validates
  against current state and returns guarded statements plus a receipt; `commitWrite` runs them in
  one D1 batch, guarded by a version (compare-and-swap), keyed by an `operation_id`. Running the
  same write twice returns the first receipt; a lost race re-reads and says what changed. (D-04)
  Account sign-in, deletion and the purge are the deliberate exceptions, in `src/storage/account.ts`.
- **Confirmations are tokens.** Destructive steps (activating a program, deleting an account) need
  a short-lived token from a preview step, issued and consumed only by `src/storage/confirmations.ts`.
- **Unknown is `null`, never zero.** A missing weight, unit or load basis is asked for, not guessed.
- **Programs are immutable versions.** Changing a program makes a new version; a workout points at
  the version and template it came from, so history never changes meaning. (D-13, D-16)
- **Exercise IDs are permanent.** Never renamed or reused; changes in meaning are recorded in
  `CATALOG_CHANGES`. (D-10)
- **Every policy number cites a claim** in `src/domain/evidence.ts`, tagged as empirical, coaching
  inference, product default or hypothesis. (D-11, D-14)

## Design principles

Adapted from Lauren Tan's [pstack](https://github.com/cursor/plugins/tree/main/pstack) principles
(MIT License, notice below), each with what it means here.

1. **Model the domain.** Encode rules in types and data, not scattered `if`s: session status is a
   state machine, load basis is a discriminated union, an unknown value is `null`.
2. **Boundary discipline.** Parse tool input, D1 rows and OAuth props into domain types once, where
   they enter; trust the types inside. Business rules are pure functions.
3. **Type system discipline.** Make impossible states fail to compile; brand IDs that share a
   primitive (`UserId` vs `SessionId`).
4. **Idempotent operations.** Every write converges however often it runs and wherever it stopped.
5. **Separate before serializing shared state.** Each user's data is their own; serialize only a
   real shared invariant (one active program), structurally, with a constraint or compare-and-swap.
6. **Test behavior, not implementation.** Assert what a caller observes: the result, the stored
   facts, the receipt. A test that survives breaking the behavior proves nothing, which is what
   `pnpm breakage` checks.
7. **Prove it works.** Run the test, query the row, call the endpoint.
8. **Fix root causes**, and every instance of the pattern.
9. **Subtract before you add.** The smallest complete change; no framework where a function will do.
10. **Small verifiable steps**, each ending green.
11. **Minimize reader load.** Few layers, little hidden state.

## What `D-NN` and "spec §" mean in comments

Comments cite `D-NN` (for example `D-17`) and sections of a specification ("spec §10", "spec
A02"). They refer to the maintainers' decision log and the original product specification, which
are not part of this repository. You don't need them to read the code: each comment says what it
needs, and the decisions a reader is likely to meet are summarized here.

| Tag | Decision |
|---|---|
| D-01, D-07 | Claude is the first client, then ChatGPT. There is no app or web interface of its own: MCP only |
| D-02 | Auth: workers-oauth-provider; Client ID Metadata Documents first, dynamic registration as a fallback; Google sign-in |
| D-03 | A stateless MCP handler per request, not a Durable Object agent |
| D-04 | D1 is canonical; every write goes through the guarded, idempotent commit path |
| D-05 | Access is by invite list, with real OAuth from the start |
| D-06 | One Worker with modular folders; each deployment has its own D1 and KV (this repository's `wrangler.jsonc` describes one) |
| D-08, D-10 | The exercise catalog lives in code with permanent IDs and an alias rule (a name that could mean two exercises gets a question) |
| D-09 | Export and two-step account deletion are MCP tools; deletion purges after 7 days |
| D-11, D-14, D-15 | Evidence registry; one policy engine of versioned pure functions and presets; preset names without brands or people's names |
| D-12 | Substitution: hard filters first, then weighted ranking |
| D-13, D-16 | Programs as immutable versions, workouts in rotation, one open program workout at a time |
| D-17, D-24, D-43 | Security hardening before wider access: per-request access checks, the email stored only as an HMAC, rate limits, a daily write budget, a token-endpoint check on client names, no per-version preview addresses |
| D-20 | The hosted product is called "Lifters Ledger" in full wherever a person reads it (the code says so too; the open-source project is Open Iron Assistant); `ledger` stays as an identifier (the OAuth scope, folder and database names) |
| D-21 | One canonical origin per deployment |
| D-23, D-32, D-37 | Cards in the conversation (MCP Apps): one module per card kind in `widgets/kinds/` |
| D-27, D-29, D-31 | A generated plan fits its stated time; a guided first run through setup steps in tool results; the lifter's own stated starting weights |
| D-30 | `training_summary` reports only figures computed from logged sets; it estimates nothing |
| D-34 | Equipment, muscles and movements are shown in words, not internal names |
| D-38 | The hosted production instance was opened on 2026-12-12 |
| D-39, D-41, D-44 | Equipment rules: rare equipment is in no preset; an adjustable bench counts as a flat bench; when equipment is unknown, lifts needing rare equipment are left out |
| D-40, D-42 | Variety in generated programs, and "another version" of a draft plan |
| D-46 | Self-registration is bounded: 8 KiB a registration, IPv6 callers counted per /64, a total per minute on its own limiter |

## Testing

`pnpm check` typechecks the Worker and the cards, confirms that every breakage check still finds
the line it edits, and runs every test in the Workers runtime against a fresh local D1 (the
migrations are applied in `test/apply-migrations.ts`). Tests drive the server through a real MCP
client and assert on results, stored rows and receipts. `pnpm breakage` is slower: it removes
each safeguard listed in `scripts/breakage-checks.json` in turn and requires its test to fail.

## pstack notice

The design principles above are adapted from pstack:

```
MIT License

Copyright (c) 2026 Lauren Tan

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
```
