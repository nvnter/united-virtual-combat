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
- **Scoring:** 1v1, 3 rounds, 10 attribute-tied turns per fighter per round,
  10-point must: 10-9 average, 10-8 multiple knockdowns (or KD + dominance),
  10-10 dead even, eye poke warning first then point deduction.
- **Showdown:** Discord bot game (drafts 11:30 AM & 6 PM CST, 3 one-vs-one
  fights, FXP). Site links Discord; pool status on dashboard.
- **Control Room (Jay):** league stats, gym application approval,
  invitational runner, sponsor battle, draft lots, League Wire posts,
  purse awards (testing), beta wipe (typed WIPE BETA), audit log.

## Persistence — read before launch
Default: atomic JSON file (`DB_PATH`, default `data/db.json`).
**Render free tier has no persistent disk: data resets on restart/redeploy.**
For real launch pick ONE:
1. **Postgres (recommended):** create Render Postgres (or Neon/Supabase),
   set `DATABASE_URL`. App auto-creates `uvc_state` table and stores state
   as JSONB. `pg` is an optionalDependency — `npm install` pulls it.
   Verify `/health` returns `"db":"postgres"`.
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
| `DATABASE_URL` | production | Postgres connection string |
| `DB_PATH` | disk option | e.g. `/data/db.json` |
| `DISCORD_INVITE` | optional | default https://discord.gg/gUhCv7b8h (expires ~Jan 21, 2027 — replace with non-expiring) |
| `DISCORD_CLIENT_ID` / `DISCORD_CLIENT_SECRET` / `DISCORD_REDIRECT_URI` | OAuth | redirect = `https://YOUR-DOMAIN/auth/discord/callback`; secret via secure entry, never chat |

## Launch checklist
- [ ] **Persistent hosting:** Postgres `DATABASE_URL` (or paid disk) set;
      redeploy; `/health` shows `db:postgres`; test fighter survives restart.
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
- [ ] **Bot sync:** Showdown bot currently runs its own pool/state. Next:
      bot reads fighter pool + writes FXP via a shared API/DB; role sync
      queue (Fighter, Founding Class, division, Gym Owner) automated.
      Until then roles are verified manually by Admin/Founder.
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
