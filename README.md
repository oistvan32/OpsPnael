# LiveOps Panel – Roblox live-ops dashboard

A self-hosted website for running your Roblox experience without opening Studio:

| Tab | What it does | Roblox API used |
|---|---|---|
| **Countdown** | Icon counts down by itself before an update (24 HOURS → … → NOW!), plus an in-game countdown bar | Image rendering (sharp) + game icon upload (unofficial, cookie) + DataStore/MessagingService |
| **Events** | Create/cancel Roblox Events (game page + player calendars) | Open Cloud `virtual-events/v3` |
| **Game page** | Edit name + description with a live preview | Open Cloud Places `PATCH` |
| **Sale** | Discount dev products for a time window; prices are restored automatically | Open Cloud Developer Products v2 |
| **Gifts** | Give a player a pet/egg/potion/currency, delivered live or on next join | DataStore queue + MessagingService |
| **Player data** | View/edit a player's saved data as JSON | Open Cloud DataStores v2 |
| **Servers** | Global announcement, restart servers, push live state | MessagingService, `restartServers` |

```
Browser ──► Node server (this project) ──► Roblox Open Cloud (API key)
                                   │
                                   └─ MessagingService "LiveOps" / DataStores ──► your game
                                                                                (LiveOpsBridge script)
```

---

## 1. Create the Open Cloud API key

Creator Hub → **Open Cloud → API Keys → Create API Key**

Add these API systems, each restricted to **your experience**:

- **universe-datastores** – read, create, update, delete, list entries (gifts, player data, live state)
- **universe-messaging-service** – publish
- **universe** – write (restart servers) and **universe.place** – write (name/description)
- **developer-product** – read + write (sales)
- **Events** / virtual-events – read + write (if listed for your account)

Set **Accepted IP addresses** to your server IP (or `0.0.0.0/0` while testing). Copy the key.

You also need the **Universe ID** and the **root Place ID** (Creator Hub → your experience → `⋯` → *Copy Universe ID* / *Copy Start Place ID*).

## 2. Run the panel

Requires **Node.js 20+**.

```bash
npm install
cp .env.example .env      # Windows: copy .env.example .env
# edit .env → ROBLOX_API_KEY, UNIVERSE_ID, PLACE_ID, ADMIN_PASSWORD
npm start
```

Open http://localhost:3000 and log in with `ADMIN_PASSWORD`.

All panel state (planned sales, countdown, gift history, settings) is in `data/db.json`.
**The server must stay running** for scheduled sales and countdown steps to fire – see *Hosting*.

## 3. Install the bridge in your game (Roblox Studio)

Copy the files from the `roblox/` folder:

| File | Put it in | Type |
|---|---|---|
| `LiveOpsBridge.server.lua` | ServerScriptService | **Script** named `LiveOpsBridge` |
| `LiveOpsHandlers.lua` | ServerScriptService | **ModuleScript** named `LiveOpsHandlers` |
| `LiveOpsUI.client.lua` | StarterPlayer → StarterPlayerScripts | **LocalScript** named `LiveOpsUI` |

Then:

1. Game Settings → Security → turn on **Enable Studio Access to API Services** (for testing in Studio).
2. Open `LiveOpsHandlers` and connect `GiveGift` to **your** inventory/data system (examples are in the comments). Until you do, gifts are only printed to the output (Currency gifts go to `leaderstats` if a stat with that name exists).
3. Publish the game.

In the panel, go to **Settings** and set the player data DataStore name and key format your game uses (for example `PlayerData` + `Player_{userId}`), plus your own gift catalog.

### How gifts work
1. The panel writes `LiveOps_Gifts / <userId>_<giftId>` and publishes `{type:"gift"}` on the `LiveOps` topic.
2. Any server with that player online claims the entry (`UpdateAsync`), calls `Handlers.GiveGift`, then deletes it.
3. If the player is offline, the gift waits and is delivered on their next join, with a re-check every 5 minutes.
4. In the panel, ↻ checks the status: an entry that is gone means *delivered*. **Revoke** deletes an entry that hasn't been delivered yet.

### How sales work
At the start time the server reads each product's current price, saves it, and sets `price × (1 − discount)` (minimum R$1). At the end it restores the saved prices. Active sales are also written to `LiveOps_State` so the in-game UI can show a **SALE −50%** bar.
Note: if *regional pricing* or *managed pricing* is on for a product, Roblox may show players a price other than the default.

## 4. Countdown icon

1. Upload your normal icon as the base image (512×512).
2. Set the update time and the steps (minutes before the update). The default is `1440,720,360,180,60,45,30,15,0`.
3. Choose **Upload as game icon** and/or **Show countdown inside the game**, then click **Arm countdown**.

> ⚠️ Roblox has **no official Open Cloud endpoint for the experience icon** yet. Icon upload uses the same web endpoint Creator Hub uses, authenticated with `ROBLOX_COOKIE` (`.ROBLOSECURITY`). It's optional, and it may break whenever Roblox changes that endpoint. **Anyone with the cookie can act as your account**, so use an alt account that only has edit access to the game, and never share the `.env` file. Without the cookie, everything else still works: the in-game countdown, previews, and Run-now.

If the server was offline when several steps were due, only the most recent overdue step runs; the others are marked *skipped*.

## 5. Player data – important
If your game autosaves the in-memory profile, it will **overwrite** edits made in the panel while the player is online. The panel sends a `reloadPlayer` message after saving. By default `Handlers.ReloadPlayer` kicks the player so their data reloads on rejoin. Replace that with a proper reload if your data system supports one (ProfileService/ProfileStore, etc.).

## Hosting (so it runs "in the cloud")
Any always-on Node host works: a small VPS (Hetzner, DigitalOcean), Railway, Render (paid instance, because free tiers sleep), or Fly.io.
- Set the `.env` values as environment variables on the host.
- Keep `data/` on a persistent disk or volume.
- Put it behind HTTPS (most hosts do this automatically; on a VPS use Caddy or nginx). The login cookie is marked `Secure` automatically behind HTTPS.
- Example with pm2 on a VPS: `npm i -g pm2 && pm2 start server.js --name liveops && pm2 save`.

## Security notes
- The panel has full write access to your game. Use a long `ADMIN_PASSWORD`, and set `SESSION_SECRET` so restarts don't log you out.
- Login is rate-limited (10 tries per 15 minutes per IP).
- Restrict the API key to your experience and, ideally, to your server's IP.

## Project layout
```
server.js          Express API + auth + static files
src/roblox.js      Open Cloud / public Roblox API client
src/scheduler.js   20-second loop: sales start/end, countdown steps, live state
src/icon.js        countdown icon renderer (sharp + SVG)
src/db.js          JSON file store (data/db.json)
public/            dashboard (vanilla HTML/CSS/JS, no build step)
roblox/            Luau scripts for your game
```

Testing tip: `RBX_MOCK=http://localhost:4100` rewrites every Roblox host to a local mock server, so you can develop without touching your live game.
