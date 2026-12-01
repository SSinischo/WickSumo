# WickSumo

A modern, browser-based take on **Sumo** from *Fusion Frenzy*. Roll a faceted low-poly ball around a floating polygon arena and knock everyone else into the void. It's built for **phones in landscape** and plays just as well on PC.

- **Play instantly** against easy, medium or hard bots, which run entirely in the browser.
- **Host an online room** and share the 4-letter code or invite link. Friends join from any device.
- **2–6 players** per match, any mix of humans and bots.

![](public/assets/icon.svg)

---

## Quick start

```bash
npm install
npm start
```

Open `http://localhost:3000`. The server also prints your LAN address, e.g. `http://192.168.1.20:3000`. Open that on phones on the same Wi-Fi to play together.

Set the port with `PORT=8080 npm start`. Node 18 or newer is required.

Choose **Customize** on the home screen (or **Edit** in a lobby) to select a preset ball color or use **Custom** to pick any color. Your selection is saved on your device. In a lobby, colors already used by another player or bot cannot be selected.

## Controls

| Platform | Move | Baba Yaga (hold to aim, release to fire) | Dash | Dodge | Menu |
| --- | --- | --- | --- | --- | --- |
| Touch | Drag on the left 65% for a floating joystick | Golden button (drag it to aim, or aim with the joystick) | Touch bottom-right (tap, or hold to charge) | Touch top-right | ☰ |
| Mouse + keyboard | Ball rolls toward the cursor, or WASD / arrows | Space (hold to aim, release to fire) | Left click, Shift or J (hold to charge) | Right click, Q or K | Esc / P |
| Gamepad | Left stick | A / RT | X / RB (hold to charge) | B / LB | Start |

Dash and Dodge go in the direction you're steering or aiming (the cursor in mouse mode). On touch devices, the rightmost 35% of the screen is split into invisible zones: upper half for Dodge, lower half for Dash. Keep steering with one finger while tapping or holding with another; moving across the boundary does not change a held gesture's action. Menu, Emotes and Baba Yaga take priority over the zones.

Ghost tips mark both zones during the countdown and first 6 seconds of active play. If a mechanic hasn't been successfully used after 20 seconds of active touch play, its tip returns and stays until it is used. The reminders track each mechanic independently, pause during menus or respawns, and reset each match. Desktop/gamepad play and spectating hide the tips.

The on-screen Dash/Dodge buttons still show their cooldown on PC, and the Dash button fills up while you charge. The Baba Yaga button appears when you're holding one, centred vertically on the right on touch devices.

Directions are corrected for the camera tilt, so pushing "up" rolls toward the top of the screen.

## Rules and mechanics

- **Last ball rolling wins.** Fall off and you lose a life. By default you re-enter **with momentum**, launching in from outside the rim like in the original. With **Respawn: Drop in**, you instead fall from above for 1s: a big circle in your colour closes in on your landing spot, and you can steer it (slowly, so you may not reach exactly where you want). Landing sends out a **shockwave** that knocks nearby players back. Either way, after landing you get a brief hex shield, and for 1.5s your landing momentum can't carry you over the edge: you halt right at the rim instead.
- **Contact bounce**: colliding balls always get a small push apart, so two players can't just stay pressed together rolling around.
- **Smash-style damage %**: getting hit raises your %, and knockback grows with it (0% = 0.6×, 50% = 1×, 150% = 1.8×). Everyone's % is shown above their ball and in the HUD chips.
  - **Only the rammer deals damage.** In every collision the ball that is clearly closing faster is the attacker: it takes no damage and the other ball takes the hit. Near-equal closing speeds (within 0.5) are a clash and both balls just bounce. Dash rams and Baba Yaga hits follow the same rule.
  - **Standing in the middle heals.** Damage drops while you're near the centre of the floor (up to 7.5% per second dead centre, fading to nothing 40% of the way out; in a Hole arena the middle of the ring counts). This replaces the old heal-on-hit bonus.
  - **Edge camping** (hugging the outer rim for more than 2.5s) adds damage every second until you move inward.
  - If the host turns damage off, everyone stays at 50% (1× knockback) all match.
  - The **damage multiplier** beside the damage toggle scales damage from all hits from 0.25× to 3× (default 1×). It does not change centre healing or edge-camping damage, and is disabled when damage is off.
  - **No damage from dribbling.** Rolling someone along with constant light bumps doesn't hurt them: once two balls touch, rolling into each other only deals damage again after they've stayed apart for the **re-hit delay** (default 1s). Dashes and Baba Yaga always hurt. A hit also never counts for more than the actual closing speed, so catching a ball that is still flying away is a light tap.
- **Weight classes** run along a 7-step scale: Feather, Swift, Nimble, Balanced, Sturdy, Heavy, Titan. Light balls are faster and more agile. Heavy balls hit harder, are harder to move and crumble hex tiles faster. The classes were balanced by simulation (see below).
- **Baba Yaga** is a rare golden bullet that floats point-up in the arena and appears every ~20–35s by default, with only one in play at a time. Its **frequency** slider scales that up to 4×, where a new one shows up roughly every 7 seconds; select 0 (**Off**) to disable it.
  - Pick it up, then hold to aim. Everyone can see your aim line, and you brake while aiming.
  - Release to transform into a bullet (drawn pointing along its flight path) and dash in a straight line at **3× your top speed**.
  - Hit a player and you stop instantly while they're launched with **2.5× the impact of a fully charged Dash** from the same ball (it follows the max charge power setting, mass ratio and the victim's damage knockback, and doesn't depend on arena size), plus 30% damage.
  - **Miss and you stop at the edge** instead of flying off: the bullet halts at the rim (or at any gap in the floor) and you carry on rolling.
  - It auto-fires after 3s of aiming and fades if you hold it unused for 15s.
- **Dash**: **tap** for a boost after a **200ms delay** in the direction you're steering or aiming, or **hold** to charge. While charging you're frozen in place and a short carat in front of your ball shows everyone the aim (it doesn't show distance; it starts 40% opaque and is fully opaque at full charge). Your ball gets a thin outline that fills in as the charge builds, following the power curve rather than the clock, and **glows at full charge**. Release to launch.
  - **Charge power** climbs on an exponential curve: 100% for a tap, about **150% after 1s** and **300% at a full 2s charge** by default. It multiplies the ram's damage and knockback, and it also lengthens the boost: each extra 1× of power adds 2.5× to its duration, so a default full charge lasts **6×** as long as a tap (1.8s instead of 0.3s) and travels about **6× as far** before easing back to normal speed. The 200ms tap delay counts toward the charge time, and a full charge that is never released launches by itself after 2 more seconds.
  - **Aim while charging**, but slowly (about 126°/s, unlike the instant Baba Yaga aim), so a charge can be sidestepped.
  - **Getting hit cancels a held charge** and normal physics resume (the dash goes on cooldown). A tapped dash that's hit during its 200ms delay is only bounced back (no steering) and still launches.
  - Dash speed, damage, charge time, max charge power and cooldown are host settings; heavier balls dash with a smaller speed boost and longer cooldown, and dash damage ignores the usual mass ratio.
- **Dodge** instantly **cancels your momentum** and sidesteps you quickly (default 2× top speed for 0.16s) in the direction you're steering, or perpendicular to your motion (toward the safer side) if you aren't steering. It's fast enough to slip out of a Dash or Baba Yaga shot, and works as an emergency brake at the rim. A dodge carries **no momentum**: a dodging ball doesn't push or damage whoever it touches, so it can't be used to bully lighter players. Getting hit interrupts it.
- **Results screen** lists, per player: KOs, falls, **damage dealt**, **damage taken**, peak damage %, **distance travelled** and Baba Yaga hits/shots (damage columns show a dash when damage is off).
- **Knock-out call-outs**: when someone knocks you out, big text announces "<name> RIPPED YOUR RAG"; when you knock someone out, smaller text reads "YOU RIPPED <name>'s RAG".
- **Sudden death**: after the arena has fully shrunk (plus 20s), the floor keeps shrinking until nobody is left. When the arena is gone, remaining players are ranked by lives, then who fell last, then lowest damage.

### Arenas (host settings)

The host settings screen groups related options under headings: Map, Rules, Power-ups, Hazards, Dash, and Dodge & contact.

| Setting | Options |
| --- | --- |
| Arena | **Classic**: the octagon shrinks from its edges. **Hole**: a hole opens in the centre and grows outward. **Hex**: tiles crumble under your weight (heavier = faster), vanish, then respawn. |
| Collapse | **Zones**: rings drop away after a 3s cracked warning. **Continuous**: the edge erodes smoothly. On Hex, outer rings decay ring-by-ring, or tile-by-tile in continuous mode. |
| Size | 0.25× to 3× the original Sumo ring, in 0.05 steps. On big arenas the camera follows you, with edge arrows pointing to offscreen rivals. |
| Lives | 1–9 |
| Respawn | **Roll in** (launch in from the rim with momentum) / **Drop in** (fall from above for 1s, steering the landing spot) |
| Landing shockwave | Off–3× (default 1×, Drop in only): how hard a drop-in landing knocks nearby players back |
| Shrink time | 15s–5:00 in 5s steps (default 1:00), or **∞** at the far right of the slider (the arena never shrinks and the match is capped at 30 minutes). The exact time until the arena is fully shrunk: the last zone drops (or the edge reaches its final size) right at that time, and sudden death follows 20s later. |
| Tile respawn | 2–30s (Hex only) |
| Obstacles | Frequency slider (0–4×: how many and how often; 0 = **Off**, the default), plus **size** (0.5×–3×, default 1.5×), **duration** (3–60s before sinking, default 8s) and **bounce** (0×–3×, default 0.5×: how much of a player's momentum an obstacle reflects). Polygon pillars telegraph, rise (popping anyone standing there), stay up, then sink. |
| Damage % | On / Off (off = fixed 50%), with a hit-damage multiplier slider beside the toggle (0.25×–3×, default 1×; enabled only when damage is on) |
| Re-hit delay | 0–3s (default 1s; 0 = **Off**, shown only when damage is on): how long two balls must stay apart before rolling into each other deals damage again. Stops damage from dribbling someone along; dashes always hurt. |
| Baba Yaga | Frequency slider (0–4×, default 1×; 0 = **Off**, 4× is roughly one every 7s) |
| Dash speed | 1.25×–3.5× (default 1.75× displayed; 1.6× raw) |
| Dash damage | 1×–4.33× damage on a dash ram (default 1.33× displayed; 1.2× raw) |
| Dash charge time | 0.5–4s (default 2s): how long to hold for a full charge |
| Max charge power | 100%–400% (default 300%): damage, knockback and duration (distance) of a full charge; a tap is always 100% |
| Dash cooldown | 0.5–10s (default 1.75s), starts when the dash launches or a held charge is cancelled |
| Dodge speed | 1×–3× (default 2×) |
| Dodge cooldown | 0.5–10s (default 1s) |
| Contact bounce | Off–3× (default 1×): extra push-apart on every ball-vs-ball collision |

All lobby sliders move in fine steps (0.05; 0.02 for dash speed and damage), and the sound sliders step by 0.01.

Dash speed and damage are shown on a player-facing scale. Internally the settings keep their raw values (`dashSpeed` 1.2–3, default 1.6; `dashDamage` 1–3, default 1.2), and the lobby shows `1 + (v − 1) × 1.25` and `1 + (v − 1) × 5/3` respectively (`DISPLAY_SCALE` in `public/shared/config.js`).

## Multiplayer

- **Server-authoritative.** The same simulation that runs offline (`public/shared/engine.js`) runs on the server at 60 Hz. Snapshots go out at 30 Hz.
- **Clients** send inputs and render with adaptive snapshot interpolation. Events like hits and KOs are time-aligned to the interpolated timeline.
- **Rooms** use 4-letter codes. Invite links (`/?join=CODE`) open straight into the lobby.
- **Lobby:** the host controls settings, bots and kicks; players toggle Ready. Names and colors are made unique automatically.
- **Disconnects:** a dropped player's ball is driven by a medium bot until they come back. Refreshing the page reconnects to the same seat via a per-tab session token. The host role passes on if the host leaves or stays gone for more than 10s.
- **Late joiners** spectate the current match and get a seat in the next one if there's room (6 players + 6 spectators max).
- **Safeguards:** inputs are validated and clamped, messages are rate-limited, payloads are size-capped, and static file serving blocks path traversal.

### Deploying

The client is fully static (`public/`), so it can be hosted anywhere for bot play. It is published by AWS Amplify (app `sumo`) at **https://sumo.sinischo.com**: every push to `main` deploys `public/` as it is, with no build step (see `amplify.jsonc`).

Online play needs the Node server, which also serves the client:

```bash
docker build -t wicksumo .
docker run -p 3000:3000 -e ALLOWED_ORIGINS=https://sumo.sinischo.com wicksumo
```

Any Node host that supports WebSockets works (Render, Fly.io, Railway, a VPS…). Run **exactly one** instance: rooms live in that server's memory. Behind HTTPS the client automatically uses `wss://`. `/healthz` reports room and player counts.

| Server setting (environment variable) | Meaning |
| --- | --- |
| `PORT` | Port to listen on (default 3000; most hosts set it for you) |
| `ALLOWED_ORIGINS` | Comma-separated sites whose pages may open game connections, e.g. `https://sumo.sinischo.com`. The page the server serves itself is always allowed. Empty = any site. |

The client looks for its server when it loads (`public/js/online.js`). Served by the Node server, it finds it automatically. On a static host it uses `SERVER_URL` from that file, after checking the server's `/healthz` (which also wakes a sleeping free-plan server). With no `SERVER_URL`, or a server that doesn't answer, "Host Online" reads "Unavailable right now" and Join explains that online play is unavailable.

### Turning on online play

`render.yaml` is ready for [Render](https://render.com) (free plan, WebSockets, redeploys on every push):

1. On Render, sign in with GitHub, then **New → Blueprint** and pick this repository. Render reads `render.yaml`, builds the `Dockerfile` and starts one server.
2. When it is live, open `https://<service>.onrender.com/healthz`. It should show `{"ok":true,…}`. (`https://<service>.onrender.com` also plays the full game, online rooms included.)
3. In `public/js/online.js`, set `SERVER_URL = 'wss://<service>.onrender.com/ws'`, commit and push. Amplify redeploys sumo.sinischo.com with online play on.
4. Test: open sumo.sinischo.com, **Host Online**, and join the room code from a second device.

Good to know:

- The free plan sleeps after about 15 minutes without traffic. The first visitor after that waits up to about a minute while it wakes (the game shows "Creating room…" meanwhile). A paid plan stays awake.
- Every push to `main` redeploys the server too, which ends any rooms in progress.
- Optional: a custom address such as `play.sinischo.com` for the server (add it in Render, then a CNAME in Route 53) and use it in `SERVER_URL`.
- If the game is ever served from another site, add that site to `ALLOWED_ORIGINS` (in `render.yaml` or the Render dashboard).

## Bots

Bots use a **rollout planner** (`public/shared/bot.js`):

1. Each think step, the bot simulates ~13–37 candidate inputs (by difficulty) a fraction of a second ahead. The rollout uses the real knockback physics, the **future** arena shrink and tile collapse, and predicted opponent motion estimated from observed accelerations.
2. Each outcome is scored on survival margin (including stopping distance), pushing rivals toward the edge, ramming setups, avoiding being lined up against the rim, power-up pickup, dodging visible aim lines and charging-dash lanes, crumbling tiles, edge camping, and (when damaged) standing in the middle where damage heals.
3. Baba Yaga shots use intercept math with a hit-probability and KO-probability estimate. Hard bots only fire when the shot is likely to land and KO.
4. Difficulty changes reaction time, perception noise, the number of candidates considered, lapses and aim error, not the rules.
5. Bots tap Dash at nearby targets, and the harder ones sometimes **hold a charge** (up to ~1.9s for hard) when no rival is close enough to cancel it, tracking their target while they build power and releasing once charged and lined up (or early if somebody rushes them). They treat any charging player's lane as a threat and step out of it, and they know that standing near the middle heals damage.
6. **Avoiding combat attracts attention.** With at least three players alive and damage enabled, attention grows smoothly with time out of combat (half its time-based strength at eight seconds), lower damage, and the gap from other living players' average damage. Neither 15% damage nor a 25-point gap is a cutoff: these are scales for gradually changing interest. Target scores influence selection probabilities, with a preference for continuing the current fight. Once a bot pursues someone, that interest fades over roughly ten seconds rather than vanishing on the first hit; continued contact sustains it. Nearby, high-damage opponents close to the rim get a strong finishing-opportunity bonus. These preferences affect pursuit, Dash and Baba Yaga without overriding safety checks, and apply equally to humans and bots. Meaningful collisions (including damage-free clashes), Baba Yaga hits and landing shockwaves reset time out of combat, while protection and respawning also clear it.

## Simulations, balance and tuning

All tuning was done with headless, multi-threaded simulations (worker threads, thousands of full matches):

```bash
npm run sim:modes                 # every arena/collapse/size/obstacle combo: crashes, timeouts, match length
npm run sim:ladder                # difficulty ladder (FFA + 1v1 duels)
npm run sim -- --mode weights --diff hard --n 1600   # weight-class win ratios
npm run sim:autobal               # iterative per-class speed balancing
npm run sim:tune -- --params structure               # self-play coordinate search for bot parameters
```

Every simulation command accepts `--bal '{"speedLight":13}'` style overrides for experiments.

What the simulations changed:

- **Bot self-play tuning** (440 games per candidate, fixed seeds) showed the original planner was looking too far ahead with a weak fallback policy. A shorter horizon (0.57s) with the candidate committed for the whole rollout won **78%** of games against the previous version. Further scoring-weight changes were within noise.
- **Difficulty ladder** (final): hard beats medium **~90%** in 1v1 duels and wins ~75% of mixed 6-player matches. Medium beats easy ~96%. Hard bots rarely fall off by themselves outside of sudden death.
- **Weight balance**: the first version favoured the middle classes. Heavy balls slid too far and Feathers flew too easily. Grip and mass were adjusted, then an auto-balancer set per-class speed multipliers. In a 1,600-match validation with hard bots, every class landed within about ±15% of a fair win share. Falls per game are nearly identical across classes; light balls score more KOs, heavy balls survive hits.
- **Original Dash and Dodge defaults** were chosen by simulation (1,500 six-player hard-bot matches; bots dash at nearby targets and dodge incoming dashes and Baba Yaga shots). Uncompensated, Dash strongly favoured heavy balls (Feather ~6% of wins vs Titan ~25%) because momentum scales with mass. Making dash damage mass-neutral, scaling dash speed down for heavy balls and up for light ones, and giving heavy balls a longer cooldown brought every class to roughly 14–19%. The per-class values live in `BAL` (`dashAdj*`, `dashCd*`, `dashMassBlend`).
- **Sim-found bugs fixed**: hex bots didn't foresee the tile under them cracking; respawn entries could fly in sideways; sudden death drained lives into a missing floor; results ordering broke when the winner rolled off after the match was decided; and simultaneous final falls ended in draws.

## Tests

```bash
npm test
```

Tests cover engine rules (every arena mode finishes, entry momentum, respawn rim guard, dash tap timing, hold-to-charge power curve, slow aim swing, cancel-on-hit vs tap bounce, overhold safety launch, charged ram damage and knockback, cooldown, dodge momentum and no-shove behaviour, rammer-only damage and clashes, damage given / taken / distance stats, centre healing and camping, no damage from dribbling (re-hit delay, closing-speed impacts), damage off = 50%, Baba Yaga momentum transfer, KO rate across arena sizes and miss, lives and respawn, hex crumble and respawn timing, weight vs crumble rate, size and shrink curves, fine-grained slider settings, bot dash charging and threat lanes, network encoding), custom color validation, rendering of the dash charge lane for every viewer, plus server integration over real WebSockets (create/join by code, unique names and colors, host-only actions, bots, start, snapshots, inputs including held dash charges, host migration, reconnect with token, room full → spectators, static serving and traversal protection).

## Project layout

```
public/
  index.html, css/style.css, manifest.webmanifest, assets/icon.svg
  shared/         # runs in browser AND server
    config.js     # balance table, settings schema, weight classes
    arena.js      # octagon/hole/hex geometry, zones & continuous shrink, tile states
    engine.js     # physics, damage %, lives, Baba Yaga, obstacles, power-ups, snapshots
    bot.js        # rollout-planner AI + difficulty profiles
    rng.js
  js/             # client only
    main.js       # screens, lobbies, match lifecycle
    renderer.js   # 2.5D canvas renderer (perspective camera, platforms, hex tiles, FX)
    mesh.js       # low-poly icosphere balls, octahedron, previews
    bg.js         # rotating tesseract / 24-cell backdrop
    session.js    # LocalSession (in-browser engine) / NetSession (snapshot interpolation)
    input.js, hud.js, lobby.js, net.js, audio.js (procedural WebAudio sfx + music)
    online.js     # where the multiplayer server is (auto-detected, or SERVER_URL)
server/
  server.js       # static files + WebSocket endpoint (/ws)
  rooms.js        # rooms, lobby, host controls, reconnects, game loop
sim/              # headless simulations, auto-balancer, bot tuner
test/             # node:test suites
```
