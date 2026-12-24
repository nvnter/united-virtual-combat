# United Virtual Combat — Full-Game Launch Candidate

Standalone Node app (Node >= 18), zero required dependencies, no build step.
Live beta: https://united-virtual-combat.onrender.com/ (Render free tier).
Repo: https://github.com/nvnter/united-virtual-combat

## Run locally
```bash
cd uvc-web
ADMIN_EMAIL=itsjayspacely1@gmail.com SESSION_SECRET=change-me npm start
# http://localhost:3000 · health: /health
```
First account (or `ADMIN_EMAIL`) is Admin/Founder. Create Jay's account first.

## What's in the full game now
- **Visual identity:** dark arena, gold/red, premium 2D 8-bit pixel fighters
  (canvas Fighter Studio preview + SVG cards), hero versus card, mobile-first.
- **Accounts:** email/password (scrypt), Discord username mandatory + unique
  (one Discord = one active fighter). Discord OAuth wired
  (`/auth/discord` + callback with token exchange) — activates with env vars.
- **Fighter creation wizard:** division (Fly/Light/Heavy, M/F), style
  archetypes with boosts/caps, realistic frame limits per division with
  height/weight attribute tradeoffs, build, Fighter Studio look (skin, hair
  style/color, kit, gloves, tattoo), 25-attribute allocation (base 30,
  60 points, +/- steppers, no sliders). Founding class 30, 5 per group.
- **Loop:** Local Gym start → daily practice (5 AM CST reset, streak, FXP) →
  3 training sessions/day + recovery block, dev credits (free 1/6h) →
  Regional walk-ons → Saturday card page (lock 6 PM, bell 8 PM CST) →
  invitational (admin-run, $20k/$20k, top 4 per gender earn gyms) →
  gym ownership at $75,000 earned gate (apply → founder approve → $50k
  treasury stake + $25k league fee) → gym reputation 0.5–5.0 stars,
  specialties, facilities → five founding sponsors battle on tendencies,
  3-fight terms → draft auction lots (2 pts/open spot, +1 bids) →
  Elo rankings, six divisions → retirement/remake on same Discord,
  career phases The Climb/Peak/Craft/Farewell.
- **Scoring (professional MMA judging):** 1v1, 3 rounds, 10 turns each.
  Per round tracked: effective striking, effective grappling, damage
  (knockdowns/wobbles/sub threats), control time (mm:ss), aggression,
  defense. Judge points = 1.0*(striking+grappling) + 0.9*damage +
  min(controlSec,300)/30 + 0.25*aggression + 0.2*defense — effective
  offense primary, damage next, control breaks close rounds and can
  outweigh a flash knockdown, aggression/defense last. A knockdown is a
  major damage event: usually wins a CLOSE round, NOT automatic 10-8,
  does not steal a round dominated by offense+control. 10-8 only: 2+
  knockdowns, KD + sustained dominance, or overwhelming damage/control
  with opponent offering little offense. 10-10 rare even. Eye poke
  warning, then point deduction. Bout page shows criteria breakdown.
  Sim distribution (bot engine, 2400 rounds, even ratings): 85.6% 10-9,
  8.2% 10-8, 6.1% 10-10, knockdown in 7.0% of rounds.
- **Showdown:** Discord bot game (drafts 11:30 AM & 6 PM CST, 3 one-vs-one
  fights, FXP). Site links Discord; pool status on dashboard.
- **Control Room (Jay):** league stats, gym application approval,
  invitational runner, sponsor battle, draft lots, League Wire posts,
  purse awards (testing), beta wipe (typed WIPE BETA), audit log.

## Persistence — read before launch
Default: atomic JSON file (`DB_PATH`, default `data/db.json`).
**Render free tier has no persistent disk: data resets on restart/redeploy.**
For real launch pick ONE:
0. **Google Drive snapshot (free workaround, built):** state is stored as
   `uvc-state.json` in Jay's Drive app folder and survives Render
   restarts/redeploys at $0. Snapshot-based, last-write-wins, single
   instance only — fine for founding class, not a real database.
   Setup: log in as admin → Control Room → **Drive connect / setup**
   (`/admin/drive-connect`) and follow the page: Google Cloud project →
   enable Drive API → OAuth consent (External, add Jay as test user,
   scope `drive.appdata`; `drive.file` fallback works) → Web OAuth client
   with redirect `https://united-virtual-combat.onrender.com/auth/google-drive/callback`
   → authorize on the connect page → it shows the refresh token **once**
   → paste `GOOGLE_DRIVE_CLIENT_ID`, `GOOGLE_DRIVE_CLIENT_SECRET`,
   `GOOGLE_DRIVE_REFRESH_TOKEN` into Render Environment → deploy.
   Verify `/health` = `"db":"drive"` with `driveSync.lastOk` updating
   after a save. Every `saveDB()` debounce-uploads a multipart snapshot
   (retry/backoff; local JSON cache still written). If Drive can't be
   read at boot, uploads are **blocked** (`driveSync.blocked:true`) so an
   empty state never overwrites Drive; fix creds and restart.
   ⚠️ OAuth app left in **Testing** mode: Google refresh tokens can
   expire after 7 days. Publish consent screen **In production** for a
   durable token. Never put the refresh token in chat/repo/screenshots.
1. **Postgres (recommended at scale) — exact Render steps:**
   a. Render Dashboard → New → Postgres. Name `uvc-db`, region Oregon
      (same as web service), plan: **Free expires after 30 days** (Render
      free Postgres is deleted/expires — founding records would be lost);
      paid Basic is the production choice (check current price in Render
      before creating; do not launch founding class on free Postgres).
   b. Create, wait Available, copy **Internal Database URL**.
   c. Web service → Environment → add `DATABASE_URL` = that URL,
      `BOT_SYNC_SECRET` = long random secret (same value in bot env,
      secure entry only, never chat/repo). Save → deploy.
   d. Verify `/health` returns `"db":"postgres"`, create test fighter,
      Manual Deploy again, confirm fighter survives.
   e. App auto-creates `uvc_state` (JSONB state, schemaVersion 2
      migration fills new fields) + `uvc_backups`. Admin Control Room →
      **Export backup** downloads JSON and snapshots to `uvc_backups`;
      do it before every deploy/wipe and weekly.
2. **Persistent disk:** paid Render instance + disk mounted at `/data`,
   set `DB_PATH=/data/db.json`. Verify `/health` after a redeploy that
   fighter count survives.
State is one JSON document by design for launch speed; split into relational
tables when concurrency/scale demands it.

## Environment variables
| Var | Required | Notes |
|---|---|---|
| `PORT` | host sets | default 3000 |
| `SESSION_SECRET` | yes in prod | long random string |
| `ADMIN_EMAIL` | recommended | Jay's email = Admin/Founder |
| `DATABASE_URL` | production | Postgres connection string (wins over Drive) |
| `GOOGLE_DRIVE_CLIENT_ID` / `GOOGLE_DRIVE_CLIENT_SECRET` / `GOOGLE_DRIVE_REFRESH_TOKEN` | free persistence | Drive snapshot; get refresh token via `/admin/drive-connect` (admin only, shown once) |
| `GOOGLE_DRIVE_REDIRECT_URI` | optional | default `https://YOUR-DOMAIN/auth/google-drive/callback` |
| `GOOGLE_DRIVE_FILE_NAME` | optional | default `uvc-state.json` |
| `DB_PATH` | disk option | e.g. `/data/db.json` |
| `DISCORD_INVITE` | optional | default https://discord.gg/gUhCv7b8h (expires ~Jan 21, 2027 — replace with non-expiring) |
| `BOT_SYNC_SECRET` | bot sync | bearer secret for `/api/bot/*`; same value in bot env |
| `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` / `DISCORD_REDIRECT_URI` | OAuth | redirect = `https://YOUR-DOMAIN/auth/discord/callback`; secret via secure entry, never chat |

## Launch checklist
- [ ] **Persistent hosting:** Google Drive env vars set via
      `/admin/drive-connect` (free) **or** Postgres `DATABASE_URL` / paid
      disk; redeploy; `/health` shows `db:drive` (or `postgres`) with
      `driveSync.lastOk`; test fighter survives restart/redeploy.
      Free tier also sleeps (~50s first load) — paid instance removes sleep.
- [ ] **Push code:** commit `uvc-web/` to github.com/nvnter/united-virtual-combat
      `main` (server.js, public/style.css, public/app.js, package.json,
      render.yaml, README). Render public-repo deploys need manual deploy or
      connect GitHub in Render for auto-deploy.
- [ ] **Discord OAuth:** add redirect URI in Discord developer app, set the
      three env vars on Render (secret through secure entry).
- [ ] **Non-expiring Discord invite** before public posting; update
      `DISCORD_INVITE` env var.
- [ ] **Domain + Wix front door:** Wix cannot run the game. Wix = marketing
      (`www.`), game on Render (`play.` subdomain). Copy in `wix-landing/`.
      Play buttons link to game URL; no iframe embed (mobile login breaks).
- [x] **Bot sync API built:** `GET /api/bot/pool`, `POST /api/bot/fxp`
      (idempotent key), `POST /api/bot/announce`, `GET /api/bot/roles`,
      all `Authorization: Bearer $BOT_SYNC_SECRET` (503 until set, 401 bad
      secret). Bot fetches pool (local walk-on padding/fallback), credits
      weekly FXP idempotently, queues earned roles. Remaining: set
      `BOT_SYNC_SECRET` on Render + `UVC_API_URL`/`BOT_SYNC_SECRET` in bot
      env, restart bot, verify `!sd pool` shows real fighters.
- [ ] **Beta wipe:** Control Room → type `WIPE BETA` before founding invite
      so test fighters/bouts don't eat founding slots. Accounts survive.
- [ ] **Jay first:** create Jay's account + Fighter #1 (Men's Lightweight)
      before sending invites, so founding slot 1 is his.
- [ ] **Founding invite:** send game link + Discord invite together;
      30 slots, 5 per division/gender; first steps: join Discord → create
      account with exact Discord username → create fighter → Showdown
      `!sd next`.
- [ ] **Legal/moderation before public scale:** terms/privacy, anti-multi-
      account rules, callout moderation, Premium billing (never sells wins).

## Known gaps (honest)
- Saturday card matchmaking/approach-lock enforcement is page + approach
  settings; sequential card runner is admin/invitational-side, not yet a
  timed Saturday auto-runner.
- Draft auction: lots open and track bids; live bidding UI for gym owners
  and protections deadline are next.
- Sponsor boosts display + treasury grant; camp boost math is light.
- Premium is described, not billed. No payments integrated.
- Single-document JSON state (even in Postgres JSONB) — fine for founding
  class, refactor before hundreds of concurrent players.
