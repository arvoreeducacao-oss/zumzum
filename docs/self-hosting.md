# Self-hosting

The image (`Dockerfile`) runs two processes: the app on port 3000 and the `ext-guard` on 3001. On boot it applies the migrations and packages the extension for `AVEIA_PUBLIC_URL`. The health check is `/healthz`, which queries the database.

ZumZum trusts a login proxy in front of it. The proxy signs the person in and sends the e-mail in the `X-Auth-Request-Email` header.

## With oauth2-proxy

`deploy/docker-compose.yml` starts Postgres, the app and [oauth2-proxy](https://oauth2-proxy.github.io/oauth2-proxy/) with Google sign-in.

```bash
cd deploy
cat > .env <<EOF
POSTGRES_PASSWORD=$(openssl rand -hex 16)
ALLOWED_DOMAINS=example.com
AVEIA_PUBLIC_URL=https://zumzum.example.com
GOOGLE_CLIENT_ID=...
GOOGLE_CLIENT_SECRET=...
OAUTH2_PROXY_COOKIE_SECRET=$(openssl rand -base64 32 | tr -- '+/' '-_')
AI_GATEWAY_API_KEY=...
EOF
docker compose up -d --build
```

Put TLS in front of port `AVEIA_PORT` (default 8080). The Google redirect URI is `<AVEIA_PUBLIC_URL>/oauth2/callback`, and the same credential serves the calendar.

`deploy/oauth2-proxy.alpha.yaml.tpl` is what writes the e-mail into the request (`injectRequestHeaders`). In proxy mode, `set_xauthrequest` only writes it into the response.

## With another login proxy

Any proxy works if it does three things:

1. Signs people in on every route and sends the verified e-mail in `X-Auth-Request-Email` (and, if you want, the name in `X-Auth-Request-Preferred-Username`).
2. Lets `/api/ext/*`, `/api/app/*`, `/api/mcp` and the assistant login routes through without a login. Keep the final slash (`/api/app/`), or the rule also matches `/api/app-tokens`, which needs the login. If the proxy cannot skip a route, send these paths to port 3001: the `ext-guard` forwards only them, answers 404 to the rest and removes every `X-Auth-Request-*` header.
3. Keeps a persistent volume at `DATA_DIR`.

Do not put a proxy that cuts long requests in front of it. Separating the voices of a long call can keep one request open for minutes.

## The app door

To show the site inside the desktop app, the server needs a second address that skips the login.

1. Set `AVEIA_APP_URL` to that address, for example `https://app.zumzum.example.com`.
2. Point it to port 3002, with no login proxy in front.

Port 3002 removes the identity headers. There, identity comes only from a signed cookie that the server gives in exchange for the key of the app. Disconnecting the app in Settings cuts the access at once. On the main address that cookie is worth nothing.

## Upgrades

Migrations only add things, so the old version keeps working on the new database while a deploy is in progress. If one fails, the process exits and the app does not start. Editing a migration that was already applied also stops the boot.

## Backup, export and purge

Back up the database and the `DATA_DIR` volume together: audio that is not text yet lives only on disk.

```bash
node scripts/export.mjs --out backup.json
node scripts/export.mjs --user you@example.com --out you.json
node scripts/restore-check.mjs --dump backup.json --target postgres://user:password@host:5432/empty_database
node scripts/purge.mjs --older-than-days 90
node scripts/purge.mjs --older-than-days 90 --confirm
```

- `export.mjs` writes every table to JSON in one read transaction. With `--user`, only what belongs to that person, without token hashes.
- `restore-check.mjs` needs a full export and an empty database. It restores and compares the count of every table.
- `purge.mjs` is the only thing that really deletes, and only meetings that have been in the trash for more than N days. Without `--confirm` it lists them. It never runs by itself.

## Other scripts

| Script | What it does |
| --- | --- |
| `scripts/encrypt-content.mjs` | Encrypts content written before encryption was on. See [encryption](encryption.md). |
| `scripts/reseal-token-key.mjs` | Changes `AVEIA_TOKEN_KEY` without disconnecting anyone. |
| `scripts/import-aliases.mjs` | Loads nicknames from a JSON file (`{"person@example.com": "Nickname"}`), to match voices to people. Without `--confirm` it only counts. |
| `scripts/ios-shortcut/build.py` | Builds the iPhone shortcut that sends a recording. |
