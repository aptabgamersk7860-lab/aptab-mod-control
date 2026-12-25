# Aptab Mod Control

Web dashboard, control server and Fabric companion mod for switching supported mods on connected Minecraft clients.
Created by Arthur Aptabgamer.

| Folder | What it is |
|---|---|
| `web/` | Dashboard (HTML, CSS, JavaScript) |
| `server/` | Node.js + Express + WebSocket API, JSON storage |
| `aptab-mod-control-starter/` | Fabric companion mod for Minecraft 26.2, Java 25 |

## Aptabgamer and `stablefps`
The dashboard mod is **Aptabgamer** (ID `aptabgamer`). The JAR's own `fabric.mod.json` still says
**`stablefps`** ("Stable FPS", 26.2-22); the JAR has not been modified. The registry stores both, and
old `stablefps` API calls and `data.json` files still work.

## What the switches really do
- **Aptabgamer OFF:** active modules and the HUD are disabled live and remembered. The mod itself (always-on
  patches, menus, commands) stays loaded until the player removes the JAR and restarts. The dashboard shows
  "Modules off, mod still loaded", not "Applied".
- **Aptabgamer ON:** the remembered modules and HUD are restored.
- **Global OFF:** every mod is treated as OFF; individual switches keep their settings.
- **Other registered mods:** no adapter exists, so the dashboard shows "No adapter" and nothing changes in game.
- A mod shows "Applied" only after every online client confirms the current setting.

## Run locally (Node.js 20+)
```bash
cd server
npm install
export ADMIN_TOKEN=$(node -e "console.log(require('crypto').randomBytes(32).toString('hex'))")
echo $ADMIN_TOKEN          # you sign in with this
npm start                  # http://localhost:3000
npm test
```
PowerShell: `$env:ADMIN_TOKEN = "<random text, 32+ characters>"; npm start`

| Variable | Meaning |
|---|---|
| `ADMIN_TOKEN` | Required, 32+ characters |
| `CLIENT_KEY` | Recommended. Players need it to register |
| `PORT` | Default 3000 |
| `DATA_DIR` | Folder for `data.json` |
| `TRUST_PROXY` | `1` behind a hosting provider's HTTPS proxy |

## Deploy free on Render
1. Push this repository to GitHub.
2. On render.com choose **New > Blueprint** and pick the repository (`render.yaml` is used).
3. In the service's **Environment** page, copy `ADMIN_TOKEN` and `CLIENT_KEY`.
4. Open the service URL and sign in.

**Free plan limits** ([Render docs](https://render.com/docs/free)): the service sleeps after 15 minutes without traffic
(about a minute to wake), has 750 instance hours a month, and **loses local files on every restart, redeploy or sleep**.
That resets all switches to ON, removes mods you registered and clears logs. For settings that last, run the server on
your own PC or a VPS with a permanent disk and set `DATA_DIR`.

## Build the companion mod
- **GitHub:** push, open **Actions > Build and test**, download the `aptab-mod-control-client` artifact.
- **Locally:** install JDK 25, then `cd aptab-mod-control-starter && ./gradlew build` (Windows: `gradlew.bat build`).
  The JAR is in `build/libs/` (use the one without `-sources`).

## Install for a player
1. Put the companion JAR in `.minecraft/mods` next to the Aptabgamer (`stablefps`) JAR. Fabric Loader 0.19.3+.
2. Start Minecraft once and close it.
3. Edit `.minecraft/config/aptab-mod-control.json`:
```json
{ "enabled": true, "serverUrl": "https://your-app.onrender.com", "clientKey": "YOUR_CLIENT_KEY", "allowInsecureHttp": false }
```
4. Start Minecraft. The player appears under **Players**.

**Tell players before they install it:** it sends their Minecraft username to your server and lets you switch their
Aptabgamer modules on and off. `"enabled": false` or removing the JAR opts out.

## API
| Method and path | Auth | Purpose |
|---|---|---|
| `GET /api/health` | none | Server status |
| `GET /api/state` | optional admin | Summary; with auth also the player list |
| `POST /api/admin/login` / `logout` | token / session | Sessions last 12 hours |
| `POST /api/admin/global` | admin | `{enabled}` |
| `POST /api/admin/mods` | admin | Register `{id,name,version}` |
| `POST` / `DELETE /api/admin/mods/:id` | admin | Switch `{enabled}` / remove |
| `DELETE /api/admin/clients/:clientId` | admin | Forget a player record |
| `GET /api/admin/logs?limit=100` | admin | Errors and activity (last 500) |
| `POST /api/client/register` | client key | Returns a per-client secret |
| `GET /api/client/:id/config` | client secret | Desired state |
| `POST /api/client/:id/report` / `disconnect` | client secret | Status / goodbye |
| `WS /ws` | first message `{type:"auth",...}` | Live updates |

Admin and client credentials go in `Authorization: Bearer <value>`.

## Breaking changes from version 0.1
- Player names are no longer public on `/api/state`.
- Client endpoints need the per-client secret.
- Client IDs are no longer exposed to anonymous visitors.
