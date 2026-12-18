# homelab-startside

A self-hosted, terminal-style start page for your homelab. Think `tmux` + `htop`, with a sidebar of links and live cards for the services you already run.

*Norsk versjon lenger ned.*

*THIS IS AI 100%. I have just helped it along the way. Do not credit me or claim this. I have spent maybe 5$ on tokens. So just enjoy!*

![screenshot](docs/screenshot.png)

## Features

- **Sidebar of links** in folders. Add, edit, move and delete links in the browser.
- **LAN / Tailscale switch.** Links follow the address you opened the page with, so one link works both at home and away.
- **Live cards** (every card is also a link to the service):
  - Home Assistant: who is home, indoor/outdoor temperature, power use, light switches
  - Plex and Jellyfin: active streams and library size
  - Overseerr: pending requests
  - Sonarr and Radarr: queue, missing, upcoming
  - qBittorrent: speed and active torrents
  - Jackett: indexer status
  - Portainer: container status (read-only)
  - Server: CPU, RAM, disk and uptime
  - Electricity price (Norwegian zones NO1–NO5, via hvakosterstrommen.no)
  - Weather forecast (MET Norway / Yr)
- **Wall panel** (`/panel`) for old tablets. It works on an iPad 4 (iOS 10, Safari 10) and covers: alarm (Alarmo) with an on-screen keypad, locks, all lights off, toggles, a media player, scripts, buttons and lights. Pair a device once with a one-time code from the admin page. It is LAN only and runs actions from a server-side allowlist.
- **Admin page** for all settings. API keys are write-only: once saved, they are never sent back to the browser.
- **English and Norwegian.**
- **Zero npm dependencies.** Plain Node.js 24 in a small, read-only container.

## Quick start

```sh
git clone https://github.com/tindelan/homelab-startside.git
cd homelab-startside
docker compose up -d --build
```

Open `http://<your-server>:8088`. The page tells you to set an admin password first:

```sh
docker compose exec -it startside node set-password.js
```

Then log in, go to **Admin** and turn on the services you have. Each service has a **Test connection** button.

Want to see it with fake data first? Start it with `DEMO=1`.

### Configuration with `.env` (optional)

Everything can be set in the admin page. If you prefer files, copy `.env.example` to `.env` (`chmod 600 .env`) and fill it in. Values saved in the admin page win over `.env`.

## Where to find the keys

| Service | Where |
|---|---|
| Home Assistant | Profile → Security → Long-lived access tokens |
| Plex | `X-Plex-Token` ([how to find it](https://support.plex.tv/articles/204059436)) |
| Jellyfin | Dashboard → API Keys |
| Overseerr | Settings → General → API Key |
| Sonarr / Radarr | Settings → General → API Key |
| Jackett | API Key at the top of the dashboard |
| qBittorrent | Web UI username and password |
| Portainer | My account → Access tokens (read-only use) |

## Security

- One admin user. The password is stored as a salted scrypt hash, never in plain text.
- The whole page and every `/api` route require login.
- **Login:** limited to 5 failed attempts per 15 minutes per IP.
- **Sessions:** `HttpOnly` + `SameSite=Strict` cookies, and every change needs a CSRF token.
- **Browser protection:** a strict Content Security Policy (no inline scripts or styles), `X-Frame-Options: DENY`, `nosniff` and `no-referrer`.
- **Server-side only:** the server talks to your services, and the browser only gets finished numbers. A key is tied to the address it was saved for, so if a service URL changes, the key must be entered again.
- **Light switches** only control lights you have picked in the settings.
- **Container:** no Docker socket, read-only filesystem, all capabilities dropped, runs as a non-root user.
- **Exposure:** keep it on your LAN or behind a VPN such as Tailscale. If you put it behind a reverse proxy with HTTPS, set `TRUST_PROXY=true`.

## Data and backup

Everything lives in one Docker volume (named `<folder>_startside_data`, e.g. `homelab-startside_startside_data`): `auth.json`, `settings.json`, `links.json` and `ha.json`.

```sh
docker run --rm -v homelab-startside_startside_data:/data:ro -v "$PWD":/backup alpine tar czf /backup/startside-data.tar.gz -C /data .
```

Check the exact volume name with `docker volume ls`.

## Built by AI

This project was built entirely by three AI agents working together:

- **Claude** (Claude Code by Anthropic), the lead. It planned the work, reviewed it and published it.
- **Google Antigravity agent 1**, the builder.
- **Google Antigravity agent 2**, which did quality and security testing.

A human only decided what to build and said yes or no along the way.

**Want to make it your own?** Paste [`AI-BRIEFING.md`](AI-BRIEFING.md) into your own AI assistant. It explains how the project is put together, the security rules to keep, and how to add your own services.

## License

Public domain ([The Unlicense](LICENSE)). Do whatever you want with it.

---

## Norsk

En selvhostet startside for hjemmeserveren, med terminal-utseende:

- **Sidemeny:** dine egne lenker.
- **Veggpanel** (`/panel`) for gamle nettbrett, for eksempel en iPad 4: alarm, lys, låser og musikk.
- **Live-kort:** Home Assistant, Plex, Jellyfin, Sonarr, Radarr, qBittorrent, Portainer og mer.
- **Strøm og vær:** strømpris (NO1–NO5) og værmelding fra Yr.

**Slik kommer du i gang:**
1. Kjør `docker compose up -d --build`.
2. Sett passord med `docker compose exec -it startside node set-password.js`.
3. Logg inn på `http://<server>:8088` og sett opp tjenestene under **Admin**.
4. Velg norsk språk under **Admin → Generelt**.

Nøkler lagres bare på serveren og vises aldri igjen i nettleseren.

Bygget 100 % av AI (Claude Code + to Google Antigravity-agenter). Vil du tilpasse den? Lim inn `AI-BRIEFING.md` i din egen AI-assistent.

Lisens: offentlig eiendom (Unlicense). Gjør hva du vil med den.
