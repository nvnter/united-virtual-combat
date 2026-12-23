# United Virtual Combat — Beta Web App

Standalone, zero-dependency Node app (Node >= 18). No build step, no paid services required.
JSON-file database at `data/db.json` (atomic writes). Good for beta/founding class;
move to SQLite/Postgres before public scale.

## Run locally
```bash
cd uvc-web
ADMIN_EMAIL=you@example.com SESSION_SECRET=change-me-long-random npm start
# open http://localhost:3000  (health check: /health)
```
First account created becomes admin (Founder), or set `ADMIN_EMAIL` to Jay's email
before first signup so Jay's account is admin.

## What's in the beta
- Email/password beta accounts; Discord username mandatory and unique
  (one Discord = one fighter). Discord OAuth routes are wired (`/auth/discord`,
  `/auth/discord/callback`) and activate when OAuth env vars are set.
- One fighter per account: name, division (Flyweight/Lightweight/Heavyweight,
  Male/Female), style, height/reach. Starts OVR 43 at The Local Gym, Regional circuit.
- Daily practice (resets 5:00 AM America/Chicago), streak + FXP.
- Regional walk-on bouts vs journeymen: 3 rounds, 10 turns each, judges 10-9,
  10-8 for multiple knockdowns, eye poke warning then point deduction.
- Saturday Card page (approach lock Sat 6 PM CST, first bell 8 PM CST; matchmaking placeholder).
- Showdown info page linking Discord (drafts 11:30 AM & 6:00 PM CST).
- Simplified pixel-fighter presentation. Admin page lists accounts/fighters.

## Environment variables
| Var | Required | Notes |
|---|---|---|
| `PORT` | host sets | default 3000 |
| `SESSION_SECRET` | yes in prod | long random string |
| `ADMIN_EMAIL` | recommended | Jay's email = admin/Founder |
| `DISCORD_INVITE` | optional | default https://discord.gg/gUhCv7b8h |
| `DB_PATH` | optional | point at a persistent volume, e.g. `/data/db.json` |
| `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` / `DISCORD_REDIRECT_URI` | for OAuth | from Discord developer app; redirect = `https://YOUR-DOMAIN/auth/discord/callback` |

## Deploy options (free/cheap)
The app is one Node process + a JSON file. It needs a **persistent disk** for
`data/db.json` or accounts reset on redeploy.

1. **Render** (easiest): New → Web Service → connect repo/folder. Build command: none.
   Start command: `npm start`. Add a Persistent Disk mounted at `/data`,
   set `DB_PATH=/data/db.json`. Free tier sleeps when idle; ~$7/mo removes sleep.
2. **Railway**: New Project → deploy from repo. Start `npm start`. Add a Volume
   mounted at `/data`, `DB_PATH=/data/db.json`. Usage-based, small beta = a few $/mo.
3. **Fly.io**: `fly launch` (Node detected), add volume `fly volumes create data`,
   mount at `/data`, `DB_PATH=/data/db.json`. Cheap always-on small machine.
4. **VPS** (Hetzner/DigitalOcean ~$4-6/mo): install Node 20, clone files,
   `SESSION_SECRET=... ADMIN_EMAIL=... node server.js` under systemd/pm2,
   put Caddy or nginx in front for HTTPS. Most control, most upkeep.

Whichever host: set env vars above, deploy, confirm `https://YOUR-URL/health`
returns `{"ok":true,...}`, create Jay's account first (admin), then share the URL.

## Wix integration (marketing front door)
Wix cannot run this Node app or its database — Wix hosts Wix sites only.
Use Wix as the public front door and the deployed app as the game:

1. Build the Wix site from `wix-landing/` copy (hero, how it works, founding
   class, Showdown, FAQ).
2. Every **Play Beta / Join** button links to the deployed game URL
   (e.g. `https://play.unitedvirtualcombat.com` or the host URL).
3. **Join Discord** buttons link to https://discord.gg/gUhCv7b8h.
4. Optional embed: Wix "Embed a Site" iframe can show the game inside a Wix
   page, but logins/cookies inside iframes are unreliable on mobile and the
   game will feel cramped. A clean button to the real game URL is recommended;
   embed only a teaser/landing view if at all.
5. Custom domain: point `www.` at Wix and `play.` at the game host
   (Render/Railway/Fly all support custom domains with free HTTPS).

## Still needed from Jay
- A host account (Render/Railway/Fly/VPS) — Muse cannot create it or spend money.
- Domain decision (buy later; host URL works for beta).
- Discord OAuth client secret via secure entry if/when turning on Discord login
  (never paste it in chat).
- Wix account/site if Jay wants the Wix front door (copy is ready to paste).
