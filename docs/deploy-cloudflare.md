# Deploy to Cloudflare

The hub is one Worker plus one Durable Object (`Office`). The same Worker serves the built web client as static assets.

## 1. Log in

```sh
npx wrangler login
```

## 2. Build the web client

The Worker serves `packages/web/dist`, so build it before every deploy.

```sh
npm ci
npm run build -w packages/web
```

## 3. Deploy

```sh
npx wrangler deploy -c apps/cloudflare/wrangler.jsonc
```

Wrangler prints the `*.workers.dev` URL. The first deploy also runs the `v1` migration that creates the `Office` Durable Object (SQLite-backed).

## 4. Create and register a token

```sh
npm run token -w apps/cloudflare
```

This needs [Bun](https://bun.sh). It prints the token (`ngt_live_...`, shown only once) and its SHA-256 hash. The hub stores hashes only.

`NGANTOR_TOKEN_HASHES` is a comma-separated list. Set it as a secret:

```sh
npx wrangler secret put NGANTOR_TOKEN_HASHES -c apps/cloudflare/wrangler.jsonc
# value: <hash1>,<hash2>
```

When adding a token, append the new hash to the existing value, since `secret put` replaces it.

### Revoking a token

Remove its hash from the list and run `secret put` again with the shortened value. Requests with that token get 401 right away. There is no other state to clean up.

## 5. Variables

| Name | Kind | Values | Default |
|---|---|---|---|
| `NGANTOR_PUBLIC_LABELS` | var (`wrangler.jsonc`) | `project` shows the project name, `generic` hides it | `project` |
| `NGANTOR_TOKEN_HASHES` | secret | comma-separated SHA-256 hex | none |

On the adapter side, `NGANTOR_DETAIL` (`none`, `basic`, `full`; default `basic`) controls how much `detail` the hook sends. `none` sends no detail. The public view never shows detail regardless of this setting in 0.1a.

## 6. Install the hook

```sh
npm run build -w adapters/claude-code
node adapters/claude-code/dist/cli.mjs install --url https://<your-hub>.workers.dev --token ngt_live_...
```

Once `@ngantor/claude-code` is published, use `npx @ngantor/claude-code install ...` instead. Restart running Claude Code sessions afterwards.

### Uninstalling the hook

```sh
node adapters/claude-code/dist/cli.mjs uninstall
```

This removes the Ngantor entries from your Claude Code settings. `~/.ngantor/hook.log` and `~/.ngantor/warned.json` are kept so you can read them.

## Local development

Create `apps/cloudflare/.dev.vars` (gitignored) with a throwaway token hash:

```sh
NGANTOR_TOKEN_HASHES=<sha256 hex of a token you made with npm run token>
```

Then:

```sh
npm run build -w packages/web
npm run dev -w apps/cloudflare     # http://localhost:8787
```

The web client must be built first, otherwise the assets directory is empty. Point the adapter at `http://localhost:8787` using `NGANTOR_URL` and `NGANTOR_TOKEN`.

## End-to-end tests

`npm run e2e` builds the web client and the adapter, starts `wrangler dev` on port 8799 with a fake test token, and runs Playwright for a mobile (390x844) and a desktop (1440x900) viewport. It never talks to Cloudflare.
