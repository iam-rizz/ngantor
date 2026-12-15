# Deploy to a VPS (Docker)

On a VPS the hub is one container: Bun runs the same routes as the Cloudflare hub, keeps its state in SQLite on a Docker volume, and serves the built web client. A reverse proxy in front of it (Caddy below) terminates TLS.

The examples use `hub.example.com`; replace it with your own domain.

## 1. Prerequisites

- A Linux server with Docker Engine 25 or newer and a recent Compose v2 plugin (check with `docker version` and `docker compose version`). The image's health check uses `--start-interval`, which older engines refuse at build time.
- A domain name whose DNS points at the server, and ports 80 and 443 open for the proxy.
- `git` to check out the repository. Bun and Node are not needed on the server: the secret scripts below run inside the image.

Every command below runs from the root of the checkout:

```sh
git clone <repository-url> ngantor
cd ngantor
```

## 2. Create `.env`

```sh
cp .env.example .env
chmod 600 .env
```

Compose passes `.env` to the container (`env_file`). The image already sets `PORT=8787`, `NGANTOR_DATA_DIR=/data` and `NGANTOR_WEB_DIR`; leave those out of `.env`. Every variable is described in `.env.example`; the secret ones stay commented out until the next step appends real values.

`.env` is only read by Docker Compose. Do not `source` it in a shell and do not start Bun with it: the password hash contains `$` signs, which a shell or Bun's own `.env` loader would expand and corrupt. That is why the hub always starts with `bun --no-env-file`, and why the login script prints that value in single quotes, which Compose takes literally.

## 3. Create the token and login secrets

Build the image once, then run the helper scripts inside it. With `--format env` they print `NAME=value` lines on stdout, which go straight into `.env`.

```sh
docker compose build
```

**Agent token.** The token itself goes to your terminal (stderr) and is shown only once; store it for the adapter. Only its SHA-256 hash lands in `.env`:

```sh
docker compose run --rm -T ngantor bun packages/hub/scripts/token.ts --format env >> .env
```

`NGANTOR_TOKEN_HASHES` is a comma-separated list. For a second token, run the command without `>> .env` and append the printed hash to the existing line instead of adding a new one. To revoke a token, remove its hash and run `docker compose up -d` again.

**Login** (optional, needed to see detail). The password comes from stdin (12 to 256 characters); replace `YOUR_NAME` with your user name (it may not contain `'`, `#` or a line break, which a `.env` file cannot hold; the script refuses such a name):

```sh
read -rs P && printf %s "$P" | docker compose run --rm -T ngantor bun packages/hub/scripts/login-secrets.ts --user YOUR_NAME --format env >> .env; unset P
```

This appends `NGANTOR_ADMIN_USER`, `NGANTOR_ADMIN_PASSWORD_HASH` (single-quoted) and `NGANTOR_SESSION_SECRET`. Without them the public office works and login answers 503.

If Bun is installed where you run these, `npm ci` and then `npm run -s token -w packages/hub -- --format env` (and `login-secrets` the same way) print the same lines.

## 4. Start the hub

```sh
docker compose up -d
docker compose ps        # STATUS should become "healthy"
docker compose logs ngantor
```

The log shows `ngantor hub listening on http://0.0.0.0:8787`. The port is published on `127.0.0.1:8787` only, so the hub is not reachable from outside until the proxy is in place. State lives in the named volume `ngantor-data` (`/data/ngantor.sqlite` in the container) and survives restarts and rebuilds.

After every change to `.env`, run `docker compose up -d` again; Compose recreates the container with the new values.

## 5. Reverse proxy with Caddy

Caddy gets a certificate for `hub.example.com` automatically and forwards to the hub over the Compose network. Create a `Caddyfile` next to `docker-compose.yml`:

```
hub.example.com {
	reverse_proxy ngantor:8787
}
```

and a `docker-compose.override.yml`, which Compose loads automatically together with `docker-compose.yml`:

```yaml
services:
  caddy:
    image: caddy:2
    restart: unless-stopped
    ports:
      - "80:80"
      - "443:443"
      - "443:443/udp"
    volumes:
      - ./Caddyfile:/etc/caddy/Caddyfile:ro
      - caddy-data:/data
      - caddy-config:/config
    depends_on:
      - ngantor

# A fixed subnet, so NGANTOR_TRUSTED_PROXIES below stays correct when the network is recreated.
# Pick another private range if this one is already used on the server.
networks:
  default:
    ipam:
      config:
        - subnet: 172.30.0.0/24

volumes:
  caddy-data:
  caddy-config:
```

Then tell the hub to trust the proxy. Set the network's subnet in `.env`:

```sh
NGANTOR_TRUSTED_PROXIES=172.30.0.0/24
```

and start everything (the first time, `down` lets Compose recreate the network with the fixed subnet):

```sh
docker compose down
docker compose up -d
```

`NGANTOR_TRUSTED_PROXIES` is a comma-separated list of IPs and CIDRs (IPv4 and IPv6). Only requests whose socket peer is in that list may set the client IP (`X-Forwarded-For`) and the scheme (`X-Forwarded-Proto`); from anyone else these headers are ignored. An invalid entry stops the hub at start with a message naming the entry. Trust only addresses your proxy uses: here, the Compose network, on which only Caddy and the hub run.

**Without a trusted proxy, login through the proxy is refused.** The hub sees plain http from a non-loopback address, so `/auth/login` answers 403 `https_required` even though the browser uses https, and the log warns once that a request carried proxy headers from an untrusted peer. This is deliberate: the hub fails closed rather than accept a password or set a cookie without `Secure` when it cannot tell how the request arrived. With the proxy trusted, the hub sees https, the session cookie gets `Secure`, and the real client IP is used for the login rate limit and for telling Hermes machines apart.

Another proxy works the same way: forward to `127.0.0.1:8787` (or to `ngantor:8787` on the Compose network), set `X-Forwarded-For` and `X-Forwarded-Proto`, and put the address the hub sees it connect from in `NGANTOR_TRUSTED_PROXIES`.

**The proxy must keep the original `Host` header.** Login and logout compare the browser's `Origin` (`https://hub.example.com`) with the scheme from `X-Forwarded-Proto` and the `Host` the hub receives; if the proxy replaces `Host` with the upstream address, both answer 403 `bad_origin`. Caddy keeps `Host` by default. nginx does not, so add `proxy_set_header Host $host;` next to `proxy_set_header X-Forwarded-For $remote_addr;` and `proxy_set_header X-Forwarded-Proto $scheme;`. A proxy on the host reaches the container through the Docker network gateway, which lies inside the network's subnet.

Requests from inside the container itself (`127.0.0.1`, no proxy headers) may still log in over http, like `wrangler dev` on `localhost`.

## 6. Check it

```sh
curl -fsS https://hub.example.com/healthz     # {"ok":true}
```

Open `https://hub.example.com/` in a browser, then install the Claude Code hook with your token. Once login works you can also press **Gabung** on the page to create a token per machine and copy the finished command:

```sh
npx @ngantor/claude-code install --url https://hub.example.com --token ngt_live_...
```

## 7. Hermes webhook (optional)

With login set up, the easy way is the page: press **Gabung**, choose **Hermes** and create a secret for each machine. Nothing in `.env` changes.

The other way is one secret shared by all machines. Append a random secret of at least 32 characters to `.env` and apply it:

```sh
printf 'NGANTOR_HERMES_SECRET=%s\n' "$(openssl rand -hex 32)" >> .env
docker compose up -d
```

Give the same value to Hermes (see [adapters/hermes/README.md](../adapters/hermes/README.md)); `grep NGANTOR_HERMES_SECRET .env` shows it. The hook URL is:

```
https://hub.example.com/ingest/hermes?host=YOUR_MACHINE
```

Without `?host=`, the hub tells machines apart by their IP, which is only the real client IP when the proxy is trusted (step 5).

## 8. Backup

The whole state is one SQLite file. If you created Hermes machines on the page, it contains their secrets in readable form, because the hub needs them to check signatures. Keep backups private; someone with a copy could send fake Hermes events until you revoke those machines. Restoring an older backup also brings back machines you revoked after it was made, so revoke them again. Either stop the hub and copy it out (the hub folds its write-ahead log into the file when it stops):

```sh
docker compose stop ngantor
docker compose cp ngantor:/data/ngantor.sqlite ./ngantor-backup.sqlite
docker compose start ngantor
```

or take a consistent copy while it runs, with SQLite's `VACUUM INTO` through the Bun inside the image (the image has no `sqlite3`; on the host, `sqlite3 <file> ".backup <copy>"` on the volume's file does the same):

```sh
docker compose exec ngantor bun -e 'import { Database } from "bun:sqlite"; new Database("/data/ngantor.sqlite").run("VACUUM INTO ?", ["/data/backup.sqlite"])'
docker compose cp ngantor:/data/backup.sqlite ./ngantor-backup.sqlite
docker compose exec ngantor rm /data/backup.sqlite
```

To restore, stop the hub, delete the old write-ahead log files, copy the file back, give it to the `bun` user, and start again. The `-wal` and `-shm` files belong to the old database: if the hub did not stop cleanly (killed, out of memory, host crash), SQLite would replay that log onto the restored file and mix old and restored state.

```sh
docker compose stop ngantor
docker compose run --rm --no-deps --user root --entrypoint rm ngantor -f /data/ngantor.sqlite-wal /data/ngantor.sqlite-shm
docker compose cp ./ngantor-backup.sqlite ngantor:/data/ngantor.sqlite
docker compose run --rm --no-deps --user root --entrypoint chown ngantor bun:bun /data/ngantor.sqlite
docker compose start ngantor
```

Back up `.env` too, separately and privately: without it, tokens and the login have to be created again.

## 9. Upgrade

```sh
git pull && docker compose up -d --build
```

The volume keeps the state. Changes to the map or `theme.json` in `packages/web/public` are picked up the same way, since the image builds the web client.

## Signing out everywhere

Replace `NGANTOR_SESSION_SECRET` in `.env` with a new random value of at least 32 characters (for example `openssl rand -base64 32`) and run `docker compose up -d`. The container restarts, every open socket closes, and existing cookies stop verifying.
