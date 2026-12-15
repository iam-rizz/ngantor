# Deploy to Cloudflare

To run the hub on your own server with Docker instead, see [deploy-vps.md](deploy-vps.md).

The hub is one Worker plus one Durable Object (`Office`). The same Worker serves the built web client as static assets.

## 1. Log in

```sh
npx wrangler login
```

## 2. Install dependencies

```sh
npm ci
```

## 3. Deploy

```sh
npm run deploy:cloudflare
```

This builds the web client and runs `wrangler deploy -c apps/cloudflare/wrangler.jsonc`. Use it for every later deploy too.

Wrangler prints the `*.workers.dev` URL. The first deploy also runs the `v1` migration that creates the `Office` Durable Object (SQLite-backed).

## 4. Create and register a token

The easy way needs login (section 5): open the hub, press **Gabung**, sign in, name the machine and copy the install command. The hub stores the hash of that token, and the same dialog lists and revokes machines (up to 50). Skip to section 5 if that is what you want.

Without login, create the token in a terminal:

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

For a token made on the page, press **Cabut** next to the machine. For a token in `NGANTOR_TOKEN_HASHES`, remove its hash from the list and run `secret put` again with the shortened value. Requests with that token get 401 right away. There is no other state to clean up.

## 5. Login

Login is optional. Without it the public office works and nobody sees `detail`. The hub needs three secrets:

| Name | Value |
|---|---|
| `NGANTOR_ADMIN_USER` | the admin user name |
| `NGANTOR_ADMIN_PASSWORD_HASH` | `pbkdf2-sha256$<iterations>$<salt>$<hash>` |
| `NGANTOR_SESSION_SECRET` | random string, at least 32 characters |

Generate them with the script (needs Bun). The password comes from stdin and must be 12 to 256 characters; the user name 1 to 256. Replace `YOUR_NAME` with your user name:

```sh
read -rs P && printf %s "$P" | npm run -s login-secrets -w apps/cloudflare -- --user YOUR_NAME
```

The script prints three `wrangler secret put` commands with the values. Run each one and paste the value:

```sh
npx wrangler secret put NGANTOR_ADMIN_USER -c apps/cloudflare/wrangler.jsonc
npx wrangler secret put NGANTOR_ADMIN_PASSWORD_HASH -c apps/cloudflare/wrangler.jsonc
npx wrangler secret put NGANTOR_SESSION_SECRET -c apps/cloudflare/wrangler.jsonc
```

If a secret is missing, malformed, or the session secret is shorter than 32 characters, login is disabled (the login endpoint answers 503) and the public office keeps working.

Login is refused over plain http, except on `localhost`, `127.0.0.1` and `[::1]`: the endpoint answers 403 `https_required`, so the password never travels unencrypted. On Cloudflare the scheme the hub sees is correct automatically, and nothing needs configuring.

The session is the `ngantor_session` cookie (`HttpOnly`, `SameSite=Lax`, 7 days). After 5 failed logins from one IP within 15 minutes, further attempts get 429 until the window passes.

### Changing the password

Run the script again with the new password and set `NGANTOR_ADMIN_PASSWORD_HASH` with the new hash. Existing sessions stay valid, because they are signed with the session secret, not the password.

### Signing out everywhere

Change `NGANTOR_SESSION_SECRET` to a new random value (`secret put`). Every existing cookie stops verifying, and all viewers drop back to the public view and have to sign in again. This relies on `secret put` deploying a new version, which restarts the Durable Object and drops its open sockets: an already-open detail socket is only re-checked against its expiry, not against the secret.

### PBKDF2 iterations

The hash uses 20000 iterations, chosen to stay inside the Workers free tier CPU limit. The count is stored in the hash, so it can be raised later without invalidating old hashes. Measurements and the reasoning are in [notes/pbkdf2-workers.md](notes/pbkdf2-workers.md).

## 6. Variables

| Name | Kind | Values | Default |
|---|---|---|---|
| `NGANTOR_PUBLIC_LABELS` | var | `project` shows the project name, `generic` hides it | `project` |
| `NGANTOR_TOKEN_HASHES` | secret | comma-separated SHA-256 hex | none |
| `NGANTOR_ADMIN_USER`, `NGANTOR_ADMIN_PASSWORD_HASH`, `NGANTOR_SESSION_SECRET` | secrets | see section 5 | none |
| `NGANTOR_HERMES_SECRET` | secret | at least 32 characters, see section 8 | none |

To hide project names from the public page, deploy once with the variable set:

```sh
npm run deploy:cloudflare -- --var NGANTOR_PUBLIC_LABELS:generic
```

`keep_vars` in `wrangler.jsonc` keeps the value on later deploys, so you do not have to repeat it. It can take a minute before the running office picks it up. To show names again, deploy with `--var NGANTOR_PUBLIC_LABELS:project`.

On the adapter side, `NGANTOR_DETAIL` (`none`, `basic`, `full`; default `basic`) controls how much `detail` the hook sends. `none` sends no detail. The public view never shows detail regardless of this setting; only signed-in viewers see it.

## 7. Install the hook

```sh
npx @ngantor/claude-code install --url https://YOUR_HUB.workers.dev --token ngt_live_...
```

Restart running Claude Code sessions afterwards.

### Uninstalling the hook

```sh
npx @ngantor/claude-code uninstall
```

This removes the Ngantor entries from your Claude Code settings. `~/.ngantor/hook.log` and `~/.ngantor/warned.json` are kept so you can read them.

## 8. Hermes webhook (optional)

Hermes sends events with its outbound webhooks to `/ingest/hermes`. It cannot send an `Authorization` header, so the hub authenticates the request with an HMAC-SHA256 signature in `X-Hermes-Signature-256`, computed over the raw body.

With login set up (section 5), press **Gabung**, choose **Hermes** and create a secret for each machine; nothing has to be set on the server. An HMAC can only be checked with the secret itself, so the hub stores these secrets as they are, not as hashes. They are never sent to a client again after creation.

The other way is one secret shared by all machines:

```sh
openssl rand -hex 32
npx wrangler secret put NGANTOR_HERMES_SECRET -c apps/cloudflare/wrangler.jsonc
```

Paste the generated value when asked, and give the same value to Hermes as an environment variable (see [adapters/hermes/README.md](../adapters/hermes/README.md)). The secret must be at least 32 characters.

- Without the secret (or with a shorter one) a URL without `?machine=` answers `503 hermes_disabled`. Machines created on the page keep working.
- A missing or wrong signature answers `401`, and events with a timestamp more than 5 minutes off are rejected.
- Events Ngantor does not map answer `202` with `{"ignored":true}`, so Hermes does not log a failure.
- The public view never receives `detail` from Hermes events either.
- The Hermes route accepts bodies up to 1 MiB (the other ingest routes take 8 KB), because `pre_llm_call` carries the whole conversation. The hub reads the few fields it needs and discards the rest.
- The agent id is `hermes:` plus 12 hex characters of a SHA-256 over the machine and the profile, so neither name appears in the public id.

## Local development

Create `apps/cloudflare/.dev.vars` (gitignored) with a throwaway token hash:

```sh
NGANTOR_TOKEN_HASHES=<sha256 hex of a token you made with npm run token>
```

To try login locally, add `NGANTOR_ADMIN_USER`, `NGANTOR_ADMIN_PASSWORD_HASH` and `NGANTOR_SESSION_SECRET` to the same file, with values from the login script.

Then:

```sh
npm run build -w packages/web
npm run dev -w apps/cloudflare     # http://localhost:8787
```

The web client must be built first, otherwise the assets directory is empty. Point the adapter at `http://localhost:8787` using `NGANTOR_URL` and `NGANTOR_TOKEN`.

Login only works from the same machine (`localhost`). Opening `wrangler dev` over http from another device on your LAN, for example a phone, shows the office, but login is refused with 403 `https_required`. This is intended.

## End-to-end tests

`npm run e2e` builds the web client and the adapter, starts `wrangler dev` on port 8799 with a fake test token and a fake admin login (all passed as `--var`), and runs Playwright for a mobile (390x844) and a desktop (1440x900) viewport. It never talks to Cloudflare.
