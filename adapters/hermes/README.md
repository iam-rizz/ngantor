# Hermes adapter

Hermes sends signed outbound webhooks to your Ngantor hub. Nothing to install: it is configuration only.

## From the hub page (recommended)

If login is set up on the hub, no server access is needed. Open the hub, press **Gabung**, choose **Hermes**, sign in, name the machine and press **Buat secret**. The page shows the line for `~/.hermes/.env` and the hook for `~/.hermes/config.yaml`, both filled in. If the machine used the shared secret before, replace the old `NGANTOR_HERMES_SECRET` line and the old `ngantor` hook instead of adding a second one: a secret only works with the URL it was made for. Restart Hermes and check with `hermes hooks list`.

Each machine gets its own secret and its own URL, `/ingest/hermes?machine=<id>`. The hub shows the secret once and uses the registered name as the machine name, whatever `?host=` says. Revoking the machine on the page stops its events at once and leaves the others alone. It does not stop a machine that also knows the shared secret, so remove `NGANTOR_HERMES_SECRET` from the hub once every machine has its own.

## With one shared secret

This way works without login. Every machine uses the same secret.

1. Generate a secret (at least 32 characters):

   ```sh
   openssl rand -hex 32
   ```

2. Set it on the hub. On Cloudflare:

   ```sh
   npx wrangler secret put NGANTOR_HERMES_SECRET -c apps/cloudflare/wrangler.jsonc
   ```

   On a VPS (Docker), add it to the hub's `.env` and apply it with `docker compose up -d` (see [docs/deploy-vps.md](../../docs/deploy-vps.md)):

   ```sh
   NGANTOR_HERMES_SECRET=<your-secret>
   ```

3. Export the same value in the environment Hermes runs in:

   ```sh
   export NGANTOR_HERMES_SECRET=<your-secret>
   ```

4. Merge `config.example.yaml` into `~/.hermes/config.yaml`, replacing `YOUR_HUB` with your hub's hostname and `YOUR_MACHINE` with a short name for this machine (see "Several machines" below).
5. Restart Hermes.
6. Run `hermes hooks list`. The `ngantor` entry must not be marked `UNSIGNED`; if it is, `NGANTOR_HERMES_SECRET` is not set in Hermes's environment.

Delivery is fire-and-forget with a 5 second timeout, so a slow or unreachable hub cannot slow Hermes down.

## Several machines

A machine added from the hub page is named by its registration. With the shared secret, Hermes does not send a machine name, so each machine names itself in the hook URL with `?host=`. The name may use `a-z`, `0-9` and `-`, up to 24 characters; anything else gets `400 invalid_host`. Characters are then named `Hermes · <host>` for the `default` profile and `Hermes · <host>/<profile>` for the others, so the `default` profile on two machines no longer shares one character.

Without `?host=`, the hub tells machines apart by the sender's IP (on a VPS, the real client IP only if the reverse proxy is in `NGANTOR_TRUSTED_PROXIES`; otherwise every machine looks like the proxy). The IP is turned into a key with HMAC under `NGANTOR_HERMES_SECRET`, so it cannot be recovered without the secret, and only the first 4 characters of that key are shown (`Hermes · ip-3fa2`). The IP itself is never stored. A machine whose IP changes shows up as a new character, and the old one leaves after 30 minutes without events; set `?host=` to avoid that.

## Privacy

Hermes sends each event's full payload to the hub. For `pre_llm_call` that includes the conversation (`user_message` and `conversation_history`), and for `write_file` or `patch` it includes the file content. The hub reads only the fields it needs, never stores the rest, and discards the payload after mapping. Use HTTPS for the hub URL, because these payloads cross the network in full. The hub accepts Hermes bodies up to 1 MiB; a larger one gets `413`.

Tool arguments, prompts and commands are never stored. The hub keeps only the event name, the tool name and the kind of input requested, masked for secrets and cut to 64 characters. This detail is visible only to a logged-in admin, never to the public view.

The profile and host names are shown only in labels ("Hermes · srv1/work"). The public id is a short hash of it, and with `NGANTOR_PUBLIC_LABELS=generic` the public view calls every Hermes agent "Hermes N".

## Limits

- One character per profile, not per session. If one profile serves several chats (a Telegram gateway, for example), activity from another session replaces this session's "menunggu kamu" on the same character, even though the first request is still open.
- A waiting character stays up to 24 hours, so a slow `clarify` or approval does not walk home. Other characters leave after 30 minutes without events.

Without `NGANTOR_HERMES_SECRET` (or with one shorter than 32 characters) the shared-secret URL answers `503 hermes_disabled`. Machines added from the page keep working. An unknown or revoked `?machine=` answers `401`.
