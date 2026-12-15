# Changelog

Notable changes to Open Iron Assistant. Versions follow [Semantic Versioning](https://semver.org/);
before 1.0, a minor version may break things, and the entry says how.

## 0.3.1

- README: says plainly that the code is open to everyone, and that only the maintainer's hosted
  copy is invite-only. No code changes.

## 0.3.0

The project is now called Open Iron Assistant, and the repository moved to
`github.com/KeatonForrest/open-iron-assistant` (the old address forwards). Lifters Ledger stays
the name of the maintainer's hosted copy and of what the code shows. No code changes; the package
and the example Worker keep the name `openiron`.

## 0.2.0

The project is now called Open Iron. Lifters Ledger stays the name of the maintainer's hosted
copy, and the code still uses it on its sign-in pages and to assistants. No code changes.

- **Breaking for an existing deployment:** the package and the example Worker in `wrangler.jsonc`
  are now named `openiron` (were `lifters-ledger`). If you deployed 0.1.0, keep your Worker's
  `name` when you merge this release, or `pnpm run deploy` creates a second Worker at a new
  address.

## 0.1.0

First public release.

- Remote MCP server on Cloudflare Workers with 21 tools: profile, exercise catalog and
  substitution, program preview and activation, workouts (log, correct, swap, finish), history,
  training summary, export and account deletion.
- OAuth 2.1 sign-in through Google, limited to an invite list.
- MCP Apps cards for today's workout, saved and corrected sets, finished workouts, alternatives,
  history and program previews.
- Self-hosting guide, architecture notes and Apache-2.0 license.
