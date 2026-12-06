# Hermes adapter

Hermes sends signed outbound webhooks to your Ngantor hub. Nothing to install: it is configuration only.

1. Generate a secret (at least 32 characters):

   ```sh
   openssl rand -hex 32
   ```

2. Set it on the hub:

   ```sh
   npx wrangler secret put NGANTOR_HERMES_SECRET -c apps/cloudflare/wrangler.jsonc
   ```

3. Export the same value in the environment Hermes runs in:

   ```sh
   export NGANTOR_HERMES_SECRET=<your-secret>
   ```

4. Merge `config.example.yaml` into `~/.hermes/config.yaml`, replacing `YOUR_HUB` with your hub's hostname.
5. Restart Hermes.
6. Run `hermes hooks list`. The `ngantor` entry must not be marked `UNSIGNED`; if it is, `NGANTOR_HERMES_SECRET` is not set in Hermes's environment.

Delivery is fire-and-forget with a 5 second timeout, so a slow or unreachable hub cannot slow Hermes down.

## Privacy

Hermes sends each event's full payload to the hub. For `pre_llm_call` that includes the conversation (`user_message` and `conversation_history`), and for `write_file` or `patch` it includes the file content. The hub reads only the fields it needs, never stores the rest, and discards the payload after mapping. Use HTTPS for the hub URL, because these payloads cross the network in full. The hub accepts Hermes bodies up to 1 MiB; a larger one gets `413`.

Tool arguments, prompts and commands are never stored. The hub keeps only the event name, the tool name and the kind of input requested, masked for secrets and cut to 64 characters. This detail is visible only to a logged-in admin, never to the public view.

The profile name is shown only in labels ("Hermes · work"). The public id is a short hash of it, and with `NGANTOR_PUBLIC_LABELS=generic` the public view calls every Hermes agent "Hermes N".

## Limits

- One character per profile, not per session. If one profile serves several chats (a Telegram gateway, for example), activity from another session replaces this session's "menunggu kamu" on the same character, even though the first request is still open.
- A waiting character stays up to 24 hours, so a slow `clarify` or approval does not walk home. Other characters leave after 30 minutes without events.

Without `NGANTOR_HERMES_SECRET` (or with one shorter than 32 characters) the hub answers `503 hermes_disabled`.
