# AI briefing: make homelab-startside your own

Paste this file into your own AI coding assistant (Claude Code, Antigravity, Cursor, ChatGPT and so on), then tell it what you want to change. It gives the assistant enough context to work safely on this project.

---

## What this project is

A self-hosted start page for a homelab, made to look like a terminal (`tmux`/`htop`).

- **Sidebar:** link folders that the admin edits in the browser.
- **Live cards:** a main area of cards, each one also a link to its service.
- **Live sources:**
  - Home Assistant, Plex, Jellyfin, Overseerr, Sonarr, Radarr, qBittorrent, Jackett and Portainer (read-only)
  - server CPU, RAM and disk from `/proc` and `statfs`
  - Norwegian electricity price (hvakosterstrommen.no, zones NO1–NO5)
  - MET Norway/Yr weather
- **Admin:** one admin user. Everything is configured at `/admin`.
- **Languages:** English (default) and Norwegian.

## Stack and layout

- **Runtime:** Node.js 24, ES modules, zero npm dependencies. Only built-ins: `http`, `crypto`, `fs` and `fetch`.
- **Container:** Docker (`node:24-alpine`) running as user `node`, with a read-only root filesystem, `cap_drop: ALL` and no Docker socket.
- **Storage:** all state lives in one volume at `/data`: `auth.json`, `sessions.json`, `settings.json`, `links.json` and `ha.json`. Each file is `chmod 600` and written atomically.
- **Files:**
  - `server.js`: the HTTP server, routing and static files
  - `lib/security.js`: headers, CSP, CSRF, rate limits and client IP
  - `lib/auth.js`: scrypt password hashing and sessions
  - `lib/settings.js`: settings, write-only secrets and the `.env` fallback
  - `lib/links.js`: CRUD for sidebar links and groups
  - `lib/ha.js`: Home Assistant config and the light allowlist
  - `lib/widgets.js`: every live data source, with caching, timeouts and demo data
  - `public/`: plain HTML, CSS and JS, with no framework and no build step
  - `public/i18n/{en,no}.json`: all UI text
  - `set-password.js`: a CLI that sets the admin password
- `DEMO=1` shows fake data for every card. Use it for screenshots and UI work.

## Rules the assistant must keep

These were tested hard during development. Do not weaken them.

1. **Secrets are write-only.** API keys, tokens and passwords never go to the browser. That covers API responses, HTML, exports, logs and error messages.
2. **Keys are bound to their origin.** A stored key is only sent to the scheme, host and port it was saved with. If the URL changes, clear the key. Outgoing requests use `redirect: 'error'`.
3. **Login is required everywhere.** Every page and every `/api` route needs a login, except the login and setup pages.
4. **CSRF protection.** Every change (POST, PUT or DELETE) needs the CSRF token plus a same-origin check.
5. **Strict CSP.** No `innerHTML` with data, no inline scripts and no inline styles. Build the DOM with `textContent` and CSS classes.
6. **Validate input.** URLs must be `http` or `https` only. Enforce length limits. Strip control characters.
7. **Rate limits.**
   - Login: 5 tries per 15 minutes per IP.
   - Password change: 5 tries per 15 minutes.
   - Test connection: 10 per minute.
   - Never trust `X-Forwarded-For` unless `TRUST_PROXY=true`.
8. **Home Assistant control.** The light switch can only control `light.*` entities that are listed in `ha.json`.
9. **No SSRF.** The server only fetches URLs that the admin configured or that are hard-coded (prices and weather). It never fetches user links.
10. **Fail softly.** If a service is down or not set up, its card says "down" or "not connected". The page never crashes, and raw error bodies are never passed on.
11. **No personal data in the repo.** No real IPs, names, addresses, keys or locations. Use example values such as `192.168.1.10` and `100.64.0.10`.

## How to add a new service card

1. Add the service definition in `lib/settings.js`: key, label, the env names for URL and secret, and whether it needs a user.
2. Add a fetcher in `lib/widgets.js`. Give it a 4–5 s timeout and a cache. Return only the numbers the card needs, plus a `status` of ok, down or off. Add matching demo data.
3. Render the card in `public/app.js` with `textContent` and CSS classes. Make the card a link to the service, using `target="_blank" rel="noopener noreferrer"`.
4. Add the text keys to both `public/i18n/en.json` and `public/i18n/no.json`.
5. Test without login (expect 401), with a wrong CSRF token (expect 403), with the service down, and in `DEMO=1`, on desktop and at 390 px mobile width.

## Good first changes

- Change the colours in `public/app.css`. Colours are CSS variables at the top of the file.
- Add a language: copy `en.json` and translate it.
- Add a card for a service you run, such as Pi-hole, AdGuard, Uptime Kuma or Immich.
- Swap the electricity price source for your country.

## How this was built

The project was built in one day by three AI agents working together, with one human deciding what to build:

- **Claude** (Claude Code, Anthropic), nicknamed "Klaus", was the lead. It planned, split the work, kept secrets out of the other agents' reach, reviewed every phase and published.
- **Google Antigravity agent 1** ("agu") was the builder. It wrote the server, the UI, the admin page and the integrations.
- **Google Antigravity agent 2** ("agu2") did quality and security testing. It reviewed the code and tested each phase in isolated containers before the next phase could start. It found real bugs that were fixed before release, among them a way to leak a stored key to a new URL.

The work went in phases: skeleton and login, links, live data, mascot and polish, admin page, then release prep. A phase did not move on until the tester approved it.
