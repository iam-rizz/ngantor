# Ngantor

**A virtual pixel-art office where your AI agents show up for work.** _ngantor (Indonesian slang): going to the office._

![Ngantor office with agents at their desks](docs/screenshot.png)

Ngantor turns agent activity into a tiny office you can leave open in a browser tab. An agent that edits code sits at a desk with a green screen, one that reads files walks to the bookshelf, one that needs your attention raises a hand. Agents with no events for 5 minutes drift to the sofa, and after 30 minutes they go home (one still waiting for you stays up to 24 hours).

It is open source (MIT) and self-hostable. Version 0.2 ships a Cloudflare hub (Worker plus one Durable Object), a web client built with Phaser that draws the office from a Tiled map, a single-admin login, and adapters for Claude Code and Hermes. Claude Code and Hermes are only text labels in the UI, there is no vendor branding. New in 0.2: Hermes agents through a signed webhook, a "waiting for you" list with a counter in the header and tab title, a `theme.json` for office name, accent and uniforms, and fixes for duplicate name numbers and an unbounded `recent` buffer.

## Privacy model

- **The public view shows status only.** Visitors see who is in the office and what kind of activity they are doing (coding, research, waiting...), plus a name and an optional project label.
- **`detail` never reaches a public client.** Events may carry a `detail` object (tool name, target, exit code). The hub validates and stores it, but filtering happens on the server, in `packages/core`, before anything is sent over the WebSocket. An end-to-end test records every WebSocket frame and fails if a detail marker shows up.
- **The adapter masks secrets** before it sends anything: known token formats, `NAME=value` and `Name: value` pairs whose name looks secret, `--token`-style flags, `Authorization` headers, and passwords in URLs. Values on the next line, YAML block scalars and indented multi-line values after a secret-looking key are masked too. Masking is still best-effort pattern matching, so use `NGANTOR_DETAIL=none` if your commands carry secrets in unusual shapes. `none` stops the adapter from sending detail at all.
- **Detail is visible only after you sign in.** The hub has one admin account. Signed-in viewers get a separate WebSocket channel that carries `detail`, shown in a detail card and an activity feed. The public channel never carries it, and never carries the admin user name. Login failures are limited to 5 per IP per 15 minutes.

## Quick start

These steps use the repository checkout.

The hub runs in one of two places:

- **Cloudflare**: a Worker plus one Durable Object on your own Cloudflare account. The steps below use it; full guide in [docs/deploy-cloudflare.md](docs/deploy-cloudflare.md).
- **Your own server (VPS)**: one Docker container with Bun and SQLite behind a TLS reverse proxy such as Caddy. Secrets go in a `.env` file instead of `wrangler secret put`, and the helper scripts run inside the image. Follow [docs/deploy-vps.md](docs/deploy-vps.md) for the hub (steps 1, 2, 4 and the hub side of 5), then install the hook as in step 3.

1. **Deploy the hub** to your own Cloudflare account:

   ```sh
   npm ci
   npm run deploy:cloudflare
   ```

2. **Create a token.** If you set up login (step 4) first, skip this step and create tokens on the page: press **Gabung**, name the machine and copy the install command. Otherwise use the script. It prints the token (shown once) and its SHA-256 hash. The hub stores only the hash, in the `NGANTOR_TOKEN_HASHES` secret. The script runs on [Bun](https://bun.sh), so install Bun first.

   ```sh
   npm run token -w apps/cloudflare
   npx wrangler secret put NGANTOR_TOKEN_HASHES -c apps/cloudflare/wrangler.jsonc
   ```

3. **Install the Claude Code hook:**

   ```sh
   npx @ngantor/claude-code install --url https://YOUR_HUB.workers.dev --token ngt_live_...
   ```

   The installer copies the hook to `~/.ngantor/hook.mjs`, writes `~/.ngantor/config.json` (mode 0600), and adds hook entries to `~/.claude/settings.json`. The first install saves the old file as `settings.json.ngantor-backup`. Your own hooks are left alone. The hook runs the Node binary that ran the installer; if that binary disappears (for example after an nvm upgrade), it falls back to `node` on your `PATH`.

   To remove it again, run `npx @ngantor/claude-code uninstall`. That takes out only the Ngantor entries.

4. **Set up login** (optional, needed to see detail and to manage machines on the page). The script reads the password from stdin (at least 12 characters), hashes it with PBKDF2-SHA256, and prints three secrets for you to set on the hub. The script needs [Bun](https://bun.sh), like the token script.

   ```sh
   read -rs P && printf %s "$P" | npm run -s login-secrets -w apps/cloudflare -- --user YOUR_NAME
   npx wrangler secret put NGANTOR_ADMIN_USER -c apps/cloudflare/wrangler.jsonc
   npx wrangler secret put NGANTOR_ADMIN_PASSWORD_HASH -c apps/cloudflare/wrangler.jsonc
   npx wrangler secret put NGANTOR_SESSION_SECRET -c apps/cloudflare/wrangler.jsonc
   ```

   Replace `YOUR_NAME` with your user name (1 to 256 characters; the password may be 12 to 256). Run each `secret put` and paste the matching value printed by the script. Without these secrets the public office still works and login stays disabled. Login is refused over plain http except on `localhost`, `127.0.0.1` and `[::1]` (403 `https_required`); on a VPS, the TLS-terminating proxy must forward the original https scheme and be listed in `NGANTOR_TRUSTED_PROXIES` (see [docs/deploy-vps.md](docs/deploy-vps.md)).

5. **Hermes** (optional). Hermes can send events through its outbound webhooks, with no code running on the Hermes machine. With login set up, press **Gabung**, choose **Hermes** and create a secret for the machine. Without login, set `NGANTOR_HERMES_SECRET` on the hub. Both ways are in [adapters/hermes/README.md](adapters/hermes/README.md).

**Adding more machines.** The **Gabung** button in the header shows everyone how to connect Claude Code or Hermes to this hub. After signing in, the admin can also create a token (Claude Code) or a secret (Hermes) per machine there, see the list, and revoke a machine. Revoking takes effect on that machine's next event. Tokens in `NGANTOR_TOKEN_HASHES` keep working and can only be removed there.

Open the hub URL, start a Claude Code session, and the agent walks in. The hook has a 1 second timeout, never queues, and always exits 0, so it cannot slow down or break your agent.

## Configuration

| Setting                        | Where                                                                              | Values                                                           | Default   |
| ------------------------------ | ---------------------------------------------------------------------------------- | ---------------------------------------------------------------- | --------- |
| `NGANTOR_DETAIL`               | adapter env var, or `detail` in `~/.ngantor/config.json`, or `--detail` at install | `none`, `basic`, `full`                                          | `basic`   |
| `NGANTOR_PUBLIC_LABELS`        | hub var, set with `--var` or in the dashboard                                      | `project` (show project name), `generic` (hide it)               | `project` |
| `NGANTOR_TOKEN_HASHES`         | hub secret                                                                         | comma-separated SHA-256 hex hashes                               | none      |
| `NGANTOR_ADMIN_USER`           | hub secret                                                                         | the admin user name                                              | none      |
| `NGANTOR_ADMIN_PASSWORD_HASH`  | hub secret                                                                         | `pbkdf2-sha256$<iterations>$<salt>$<hash>`, from `login-secrets` | none      |
| `NGANTOR_SESSION_SECRET`       | hub secret                                                                         | random string, at least 32 characters                            | none      |
| `NGANTOR_HERMES_SECRET`        | hub secret                                                                         | at least 32 characters, shared with Hermes                       | none      |
| `NGANTOR_TRUSTED_PROXIES`      | hub `.env` (VPS only)                                                              | comma-separated IPs/CIDRs of your reverse proxy                  | none      |
| `NGANTOR_URL`, `NGANTOR_TOKEN` | adapter env vars, override `~/.ngantor/config.json`                                | hub URL, `ngt_live_...` token                                    | none      |

On a VPS every hub setting, secrets included, is a line in `.env` (see [.env.example](.env.example)).

## Editing the office map

The office is drawn from a Tiled map at `packages/web/public/map/office.json` with its tileset image `packages/web/public/map/tileset.png`. To change the layout, open `office.json` in [Tiled](https://www.mapeditor.org/), edit it, and save it as JSON in the same place. The web client loads it as is; there is no build step for the map. The page checks it when it loads and shows "Peta kantor gagal dimuat." if something is off. Keep to these rules:

- Orthogonal map with 16×16 px tiles, at most 256 tiles wide and high.
- Exactly one tileset, embedded in the map (not a separate `.tsx` file), named `office`, using `tileset.png`. A tile with the custom bool property `blocked` set to true is a wall or furniture; tiles without properties are walkable.
- A tile layer named `floor`, stored as CSV or an array (not base64).
- An object layer named `spots` with point objects. Set each object's class (Type in older Tiled versions) to:
  - `desk`, with an int property `index` from 0 to 7. All 8 desks are required;
  - `door`, exactly one;
  - `shelf`, `meeting`, `sofa` and `coffee`, at least one each.

  Desks and the door must not sit on a blocked tile. Characters walk along paths found on the tile grid.

Do **not** run `npm run export-map` after editing in Tiled. That script regenerates the _default_ office from the built-in art (`packages/web/scripts/default-office.ts` and `packages/web/src/art.ts`) and overwrites both `office.json` and `tileset.png`, so it throws your edits away. Use it only when you want the default map back, or after changing the built-in art:

```sh
npm run export-map -w packages/web   # overwrites office.json and tileset.png with the default office
```

## Customizing

### theme.json

Edit `packages/web/public/theme.json` to rename the office and recolor it. The page reads it on load, so there is no build step for the file itself.

```json
{
  "v": 1,
  "name": "Ngantor",
  "accent": "#e4572e",
  "uniforms": [
    "#e07a4f",
    "#c95b8a",
    "#5b8bd6",
    "#7a9e3f",
    "#d4a72c",
    "#8e6cc4",
    "#3fa7a0",
    "#b5543c"
  ]
}
```

- `v`: must be `1`. Any other value makes the page use all the defaults.
- `name`: the office name, 1 to 40 characters. It shows in the header and the tab title. It is always rendered as plain text.
- `accent`: a `#rrggbb` colour for the brand dot, buttons and focus rings. Keep it readable on both the light and dark backgrounds (contrast of at least 3:1); a weaker colour still applies, but the browser console warns.
- `uniforms`: 1 to 8 `#rrggbb` colours for the shirts of the desk workers. Extra colours beyond 8 are ignored, and fewer than 8 repeat around the desks.

Each field is checked on its own. A bad field falls back to its default and logs a warning in the browser console, and the other fields still apply. The colours for waiting and for errors are fixed and cannot be themed.

### Office map

To replace the layout, edit `packages/web/public/map/office.json` and `packages/web/public/map/tileset.png` as described in "Editing the office map" above, and keep its object layers (`spots` with the desk, door, shelf, meeting, sofa and coffee points).

### Redeploying

After changing `theme.json` or the map, redeploy the web client the same way you deployed it (on Cloudflare, rebuild the web client and run your usual `wrangler deploy`; on a VPS, `docker compose up -d --build`). Open the page again with a hard refresh if your browser still shows the old look.

## Made with Ngantor

The side panel carries a small "Made with Ngantor" badge that links back to this repository. If you self-host, please leave it in.

## Development

```sh
npm ci
npm run lint && npm run typecheck && npm test   # fast unit tests
npx playwright install chromium                 # once
npm run e2e                                     # builds, starts wrangler dev, runs Playwright
```

## Roadmap

- **0.1a**: public office, Cloudflare hub, Claude Code adapter.
- **0.1b**: single-account login, detail panel for logged-in viewers, Tiled map.
- **0.2** (this release): Hermes webhook, "waiting for you" view, `theme.json`.
- **0.3**: Bun and Docker hub for VPS hosting.

## License

[MIT](LICENSE) (c) 2026 Rizz. Graphics are our own, see [CREDITS.md](CREDITS.md).
