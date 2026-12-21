# dotplays-api

Minimal HTTP API wrapper around the reverse-engineered `POST /api/extract` endpoint of
<https://www.dotplays.com/video-downloader>. Send a public post URL, get back the title and direct
download links (video/audio formats). Ready to run locally, with Docker, on **Koyeb**, or on a **VPS**.

> **Heads-up:** this is an unofficial wrapper around a third-party site. dotplays can change its
> endpoints, payload/response shape, error codes or bot protection at any time, which will break
> `client.js` (you'll get `UPSTREAM_BAD_RESPONSE` / `UPSTREAM_ERROR`). Only download content you own
> or have permission to save, and respect the source platform's terms.

## Files

| File | Purpose |
|---|---|
| `server.js` | Express server: `POST /download`, `GET /health`, `GET /`. |
| `client.js` | Reverse-engineered dotplays client: `extract(url)`, error mapping, URL flattening. |
| `Dockerfile` | Multi-stage Node 24 Alpine image, non-root `node` user, built-in `HEALTHCHECK`. |
| `docker-compose.yml` | One-command deploy for a VPS. |
| `.env.example` | Config template (`cp .env.example .env`). |

## Requirements

- **Local:** Node.js >= 22.9 (built-in `fetch` + `--env-file-if-exists`; developed on Node 26).
- **Docker / Koyeb / VPS:** nothing else — the image bundles Node.
- Only production dependency: `express`.

## API

### `POST /download`

```bash
curl -X POST http://localhost:3000/download \
  -H "Content-Type: application/json" \
  -d '{"url":"https://www.tiktok.com/@aguyandagolden/video/7515426576280980766"}'
```

Response `200` (URLs shortened):

```json
{
  "title": "Our #3 most viral video with 286.9 million views…”knocked out!” #dog #goldenretriever ",
  "author": null,
  "platform": "tiktok",
  "expiresAt": "2026-12-19T20:35:48.000Z",
  "downloads": [
    {
      "item": 1,
      "quality": "HD",
      "type": "video",
      "ext": "mp4",
      "size": 11325626,
      "url": "https://www.dotplays.com/dl?k=eyJ1IjoiaHR0cHM6Ly92MTZt…"
    },
    {
      "item": 1,
      "quality": "MP3",
      "type": "audio",
      "ext": "mp3",
      "size": null,
      "url": "https://www.dotplays.com/dl?k=eyJ1IjoiaHR0cHM6Ly92MTktaWVz…"
    }
  ]
}
```

- `downloads[].url` is a ready-to-use direct download link (dotplays streams it as an attachment;
  verified with `Range: bytes=0-1023` → `206`, `video/mp4` / `audio/mpeg`).
- `item` is the 1-based media index in the post (multi-video posts return several items).
- `size` is bytes when dotplays knows it, otherwise `null`.
- Links expire at `expiresAt` (~1 hour). Call `POST /download` again for fresh links.

### `GET /health`

`200 {"ok": true}` — use this for Docker / Koyeb / load-balancer health checks.

### Errors

All errors are JSON: `{ "error": { "code", "message", "retryAfter"?, "upstreamCode"? } }`.

| HTTP | `code` | When |
|---|---|---|
| 400 | `INVALID_URL` | Body missing / not `{ "url": "https://..." }` / not http(s). |
| 400 | `INVALID_JSON` | Malformed JSON body. |
| 413 | `BODY_TOO_LARGE` | Body over 16 KB. |
| 422 | `UNSUPPORTED_PLATFORM` | Platform dotplays doesn't support (e.g. YouTube). |
| 422 | `UNSUPPORTED_CONTENT_TYPE`, `SHORT_URL_RESOLVE_FAILED`, `VIDEO_PRIVATE`, `VIDEO_NOT_FOUND`, `NO_MEDIA`, `LOGIN_REQUIRED`, `LIVE_STREAM_UNAVAILABLE`, `GEO_RESTRICTED`, `URL_VALIDATION_FAILED` | dotplays rejected the link/content. |
| 429 | `RATE_LIMITED` | dotplays rate limit hit (20 requests / 60 s). `Retry-After` header + `retryAfter` (seconds) are set. |
| 502 | `PLATFORM_ADAPTER_ERROR`, `EXTRACTION_TIMEOUT`, `UPSTREAM_UNREACHABLE`, `UPSTREAM_BAD_RESPONSE`, `UPSTREAM_ERROR` | dotplays failed to fetch the post, is unreachable, or its response changed (site changed). |
| 503 | `PLATFORM_MAINTENANCE` | dotplays reports maintenance for that platform. |
| 504 | `UPSTREAM_TIMEOUT` | dotplays did not respond within `UPSTREAM_TIMEOUT_MS`. |
| 404 / 500 | `NOT_FOUND` / `INTERNAL_ERROR` | Unknown route / unexpected bug. |

## Configuration

Environment variables (`.env` locally, compose `env_file`, Koyeb env vars, `docker run -e`):

| Variable | Default | Notes |
|---|---|---|
| `PORT` | `3000` | Port the server listens on (`0.0.0.0`). Koyeb and Compose inject their own. |
| `DOTPLAYS_BASE_URL` | `https://www.dotplays.com` | Upstream root, no trailing slash. |
| `DOTPLAYS_COOKIE` | _(empty)_ | Optional `Cookie:` header. Not needed today; use if dotplays starts requiring `connect.sid`. |
| `DOTPLAYS_USER_AGENT` | Chrome 120 UA | Sent to dotplays. |
| `UPSTREAM_TIMEOUT_MS` | `45000` | Timeout for the upstream extract call. |

## Run locally

```bash
npm install
cp .env.example .env        # Windows: copy .env.example .env
npm start                   # -> http://localhost:3000
curl http://localhost:3000/health
```

## Run with Docker

```bash
docker build -t dotplays-api .
docker run -d --name dotplays-api --restart unless-stopped \
  -p 3000:3000 --env-file .env dotplays-api
curl http://localhost:3000/health
```

`--env-file` is optional — the app works with defaults (pass `-e DOTPLAYS_COOKIE=...` etc. to override).
To change the port the app listens on inside the container, pass `-e PORT=8000 -p 8000:8000`.

## Deploy on Koyeb

Koyeb web services always receive a `PORT` variable (auto-set to the lowest exposed port; the
default exposed port is `8000`). The app reads `PORT` and listens on `0.0.0.0`, so no code change is
needed.

### Option A — GitHub + Dockerfile (recommended)

1. Push this folder to a GitHub repository.
2. In Koyeb: **Create Service** → **GitHub** → pick the repo and branch.
3. **Builder:** `Dockerfile` (leave the Dockerfile location as default).
4. **Exposed ports:** port `8000`, protocol `HTTP`, path `/` (or `3000` — whichever you expose, Koyeb
   sets `PORT` to it automatically).
5. **Health check:** `HTTP`, method `GET`, path `/health`, on that same port. (Koyeb's default TCP
   check also works, but the HTTP check is better.)
6. **Environment variables** (optional): `DOTPLAYS_BASE_URL`, `DOTPLAYS_COOKIE`, `DOTPLAYS_USER_AGENT`,
   `UPSTREAM_TIMEOUT_MS`. Leave `PORT` unset so Koyeb manages it (or set `PORT` to match the exposed port).
7. Choose instance size and **Deploy**. Your API is at `https://<service>-<org>.koyeb.app/download`.

Same thing from the Koyeb CLI:

```bash
koyeb app init dotplays-api \
  --git github.com/<your-user>/dotplays-api \
  --git-builder docker \
  --ports 8000:http \
  --routes /:8000 \
  --checks 8000:http:/health
```

### Option B — Docker image

Push the image to any registry (Docker Hub, GHCR), then in Koyeb choose **Docker image**, enter the
image, expose port `8000` with HTTP health check `GET /health`.

## Deploy on a VPS

Requires Docker with the Compose plugin (`docker --version`, `docker compose version`).

```bash
# on the VPS, inside the project folder
cp .env.example .env         # edit if needed
docker compose up -d --build
curl http://localhost:3000/health
docker compose logs -f
```

- The service restarts automatically (`restart: unless-stopped`).
- `docker-compose.yml` always listens on `3000` inside the container and publishes it on the host as
  `${API_PORT:-3000}` (set `API_PORT=8080` in `.env` or the shell to change the host port).
- Update after a git pull: `docker compose up -d --build`.
- Without Compose:

  ```bash
  docker build -t dotplays-api .
  docker run -d --name dotplays-api --restart unless-stopped -p 3000:3000 --env-file .env dotplays-api
  ```

- For a public domain with HTTPS, put Caddy/Nginx in front of `127.0.0.1:3000` (or add the Caddy
  labels for automatic TLS to the compose service). Keep the API port closed in the firewall if
  you use a reverse proxy.

## How it works

1. `POST {DOTPLAYS_BASE_URL}/api/extract` with `Content-Type: application/json`,
   `Accept: application/json` and body `{"url":"<post url>"}`. The dotplays frontend uses no CSRF
   token, signature, nonce or auth header — just this plain JSON request.
2. dotplays answers `{ success: true, metadata: { title, author }, items: [{ formats: [{ label, type, ext, size, url }] }], expiresAt }`.
   Format URLs are relative (`/dl?k=<opaque signed token>`); `client.js` prefixes them with the base URL.
3. The frontend's separate `POST /api/prepare` step (server-side merge/transcode) is not needed for
   a URL-returning API: the raw `/dl?k=...` links work directly (verified for TikTok mp4/mp3 and X
   2160p/mp3, including on-the-fly MP3 transcoding).
4. dotplays rate-limits at 20 requests / 60 s per endpoint (`ratelimit` headers); a 429 is passed
   through with `Retry-After`.

## Limitations

- Public content only; private, login-required, geo-restricted and live posts are rejected upstream.
- Upstream failures surface as `422` codes or `502 PLATFORM_ADAPTER_ERROR` / `EXTRACTION_TIMEOUT`.
- dotplays is Cloudflare-fronted (no challenge observed during testing on 2026-12-19). If Cloudflare
  starts challenging `/api/extract` (HTML instead of JSON, or 403), do not bypass it — the client
  reports `UPSTREAM_BAD_RESPONSE` and the wrapper needs rework.
- No authentication on this API — add a reverse-proxy auth / API key if you expose it publicly.
