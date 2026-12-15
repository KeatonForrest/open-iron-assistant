# Self-hosting Lifters Ledger

This guide takes you from a fresh clone to your own copy of Lifters Ledger on your Cloudflare
account, signed in with your own Google OAuth client and connected to your assistant. You need
nothing from the maintainers. Your copy is operated by you: you hold its data and decide who can
sign in.

Contents: [What you need](#what-you-need) · [1. Run it locally](#1-run-it-locally) ·
[2. Create a Google OAuth client](#2-create-a-google-oauth-client) ·
[3. Deploy to Cloudflare](#3-deploy-to-cloudflare) · [4. Connect your assistant](#4-connect-your-assistant) ·
[5. Manage the invite list](#5-manage-the-invite-list) · [Upgrading](#upgrading) ·
[Troubleshooting](#troubleshooting)

## What you need

- **Node.js 24** and **pnpm 12** (`npm install -g pnpm@12`, or Corepack). Wrangler, the Cloudflare
  CLI, comes with the project's dependencies; you don't install it separately.
- **git**, and a shell (the commands below are for macOS or Linux).
- **A Cloudflare account** (a free one is enough to start). Your copy uses Workers, D1, KV, the
  Workers rate-limit binding and one daily cron trigger. Whether everything fits the Workers Free
  plan's limits has not been checked.
- **A Google account** with access to Google Cloud Console, to create an OAuth client. Lifters
  Ledger signs people in with Google only.
- **Claude or ChatGPT** to connect it to (see [step 4](#4-connect-your-assistant)).

## 1. Run it locally

```sh
git clone <this repository's URL> lifters-ledger
cd lifters-ledger
pnpm install
pnpm check            # typecheck and every test, in the Workers runtime; needs no secrets
```

`pnpm check` takes a minute or two. It prints some warnings that don't mean anything is wrong:
"Missing required secrets" (the tests supply their own test values) and "Network connection
failed" (some sign-in tests use made-up `.example` addresses that don't resolve). What counts is
the final "Tests ... passed" line and the exit status.

`pnpm install` may list packages "awaiting approval" for build scripts. The ones the project
needs (`esbuild`, `workerd`) are already approved in `pnpm-workspace.yaml`; you can ignore the
rest.

Then set up the local secrets and database:

```sh
cp .dev.vars.example .dev.vars        # edit it: see below
pnpm db:migrate:local                 # creates the local D1 database under .wrangler/
pnpm dev                              # serves http://localhost:8787
```

In `.dev.vars`:

| Name | Value |
|---|---|
| `PUBLIC_ORIGIN` | `http://localhost:8787` (match the port if you use `PORT=8788 pnpm dev`) |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | From [step 2](#2-create-a-google-oauth-client). Placeholders are fine until you sign in |
| `ALLOWED_EMAILS` | Your Google account's email, comma-separated with any others |
| `ALLOWLIST_KEY` | A random key: `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` |

Check that it's running:

```sh
curl http://localhost:8787/.well-known/oauth-authorization-server   # JSON with "issuer": "http://localhost:8787"
curl -i -X POST http://localhost:8787/mcp                           # 401: it needs a sign-in
```

A local server is useful for development and for reading the code at work, but Claude and
ChatGPT connect from the internet, so they can't reach `localhost`. To use your copy with your
assistant, deploy it (step 3).

## 2. Create a Google OAuth client

Lifters Ledger asks Google only for the `openid email profile` scopes, to learn who is signing in.
In [Google Cloud Console](https://console.cloud.google.com/):

1. Create a project (or pick one).
2. Open **Google Auth Platform** (formerly "OAuth consent screen") and fill in **Branding**: an app
   name of your own (not "Lifters Ledger": see the trademark section of the README), your support
   email.
3. **Audience:** choose **External**. While the app is in **Testing**, only the Google accounts you
   add as **test users** can sign in; add yourself and everyone on your invite list. (The invite
   list in step 5 still applies on top.)
4. **Clients → Create client**, type **Web application**. Under **Authorized redirect URIs** add
   `http://localhost:8787/callback` and, once you know it (step 3), `https://<your origin>/callback`.
   Nothing else.
5. Copy the client ID and client secret into `.dev.vars` for local use. You'll give the same two
   values to Cloudflare in step 3.

Google's console changes often; if a label above has moved, look for the same idea nearby.

## 3. Deploy to Cloudflare

Sign in to Cloudflare from the command line (it opens a browser):

```sh
pnpm exec wrangler login
```

**Create the database and the KV namespace**, and put their IDs in `wrangler.jsonc`:

```sh
pnpm exec wrangler d1 create ledger-db
pnpm exec wrangler kv namespace create OAUTH_KV
```

Each command prints an ID (and may offer to add it to `wrangler.jsonc` for you). The bindings in
`wrangler.jsonc` should end up like this, with your own IDs:

```jsonc
"kv_namespaces": [{ "binding": "OAUTH_KV", "id": "<the KV namespace id>" }],
"d1_databases": [{ "binding": "DB", "database_name": "ledger-db", "database_id": "<the database id>" }]
```

(Recent Wrangler versions can also create both on the first deploy when the IDs are missing,
"automatic provisioning". This guide uses the explicit commands because they say exactly what is
created.)

**Set the public address.** Your Worker will be served at
`https://lifters-ledger.<your-workers-subdomain>.workers.dev`. Your workers.dev subdomain is shown in
the Cloudflare dashboard under **Workers & Pages**. Put that address, with no trailing slash, in
`wrangler.jsonc`:

```jsonc
"vars": { "PUBLIC_ORIGIN": "https://lifters-ledger.<your-workers-subdomain>.workers.dev" }
```

Add `https://lifters-ledger.<your-workers-subdomain>.workers.dev/callback` to your Google client's
redirect URIs (step 2.4). If you change the Worker's `name` in `wrangler.jsonc`, the address
changes with it. Never give it the name of a Worker that already exists in your account: a deploy
replaces that Worker's code and bindings.

**Create the tables** in the remote database:

```sh
pnpm db:migrate:remote
```

**Deploy, with the secrets.** Put the four secrets, and nothing else, in a file that git ignores
(any `.env*` name is ignored), for example `.env.deploy`:

```sh
GOOGLE_CLIENT_ID=<your client id>.apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=<your client secret>
ALLOWED_EMAILS=you@example.com
ALLOWLIST_KEY=<a new random key, not your local one>
```

Don't copy `.dev.vars` for this: it also sets `PUBLIC_ORIGIN`, which belongs in `wrangler.jsonc`,
not among the secrets. Then:

```sh
pnpm run deploy --secrets-file .env.deploy
```

The deploy refuses to go ahead if any of the four secrets is missing. Later deploys keep the
secrets already set, so from then on `pnpm run deploy` is enough. To change one secret,
`pnpm exec wrangler secret put <NAME>`. Keep `.env.deploy` out of git and somewhere safe, or
delete it after the deploy.

Check the deployed copy:

```sh
curl https://<your origin>/.well-known/oauth-authorization-server   # "issuer" is your origin
```

**Optional, your own domain:** add a custom domain to the Worker in the Cloudflare dashboard,
then set `PUBLIC_ORIGIN` to it, add its `/callback` to the Google client, and deploy again. The
Worker answers only on `PUBLIC_ORIGIN`, so once you use a custom domain you can set
`"workers_dev": false` in `wrangler.jsonc`.

## 4. Connect your assistant

The MCP address is `https://<your origin>/mcp`.

- **Claude:** add a custom connector with that address, then connect. You'll see your copy's
  consent page ("Let Claude use your Lifters Ledger?"), then Google's sign-in.
- **ChatGPT:** add it as a connector (custom MCP servers are limited to some ChatGPT plans), then
  sign in the same way.

To try it, ask your assistant "What can Lifters Ledger do?" or "Log bench 135 for 8, 8, 7". The
first sign-in creates your account; the assistant then asks a few setup questions (units,
equipment, goal).

Which other clients may sign in (for example local tools that redirect to `localhost`) is set out
in "Connecting an assistant" in the README.

## 5. Manage the invite list

`ALLOWED_EMAILS` is the whole access control: a comma-separated list of Google account emails,
compared without regard to letter case. It is checked on every request, not only at sign-in.

```sh
pnpm exec wrangler secret put ALLOWED_EMAILS     # paste the full new list
```

Removing an email cuts that person off on their next request; their data stays until they delete
their account. Adding one lets them sign in. There is no admin role and no sign-up page. With
Google's app in Testing (step 2.3), also add new people as test users.

Accounts store `HMAC(ALLOWLIST_KEY, email)`, never the email itself. If you change
`ALLOWLIST_KEY`, everyone is refused until they sign in again.

## Upgrading

Your copy has your own edits to `wrangler.jsonc` (the IDs and `PUBLIC_ORIGIN`). Keep them as a
commit on your own branch, so an upgrade is a merge, not a conflict with uncommitted changes:

```sh
git switch -c my-deployment && git commit -am "My deployment settings"   # once, after step 3
```

Then, for each upgrade:

```sh
git fetch origin && git merge origin/main   # resolve any conflict in wrangler.jsonc by keeping your IDs and origin
pnpm install
pnpm check
pnpm db:migrate:remote      # applies only migrations not yet applied
pnpm run deploy
```

Read [CHANGELOG.md](../CHANGELOG.md) first. Migrations only add to the schema; there is no
down-migration, so back up first if your data matters:
`pnpm exec wrangler d1 export ledger-db --remote --output ../ledger-backup.sql`. That writes it
outside the repository, on purpose: the file holds every lifter's record, so never commit it.

## Troubleshooting

| What you see | Why | Fix |
|---|---|---|
| `This address doesn't serve Lifters Ledger.` (HTTP 421) | The request's origin isn't `PUBLIC_ORIGIN` | Locally: `PUBLIC_ORIGIN` in `.dev.vars` must match the port. Deployed: set it in `wrangler.jsonc` and deploy again |
| Google says `redirect_uri_mismatch` | The Google client lacks `${PUBLIC_ORIGIN}/callback` | Add exactly that URI (step 2.4) |
| "Lifters Ledger is invite-only for now" | The Google account's email isn't on `ALLOWED_EMAILS` | Add it (step 5) |
| "This app can't connect to Lifters Ledger yet" | The client registered a redirect outside the accepted list | See "Connecting an assistant" in the README |
| Google says access is blocked or the app is in testing | The account isn't a test user of your Google app | Add it under Audience → Test users |
| Deploy fails naming a missing secret | One of the four secrets isn't set | `--secrets-file`, or `wrangler secret put <NAME>` |
| Tool calls fail with `no such table` in the Worker's logs | The remote database has no tables | `pnpm db:migrate:remote` |
| "Too many new apps are connecting right now" (HTTP 429) | More than 30 client registrations a minute reached your copy, from all callers together | Wait a minute. Clients that use a Client ID Metadata Document don't register and aren't affected. The total has its own limiter, `REGISTER_TOTAL_LIMITER` in `wrangler.jsonc`, separate from the sign-in limit |
| Opening `/mcp` in a browser shows an error | It's an API endpoint | Use it from your assistant |

Logs: `pnpm exec wrangler tail` streams your Worker's logs (tool name, result code and duration
per call).
