# Aptab Mod Control

Starter project for a global control dashboard and Fabric companion client.

## Important integration boundary
The uploaded `stablefps` JAR is a client-side Fabric mod. A website cannot safely unload or disable an arbitrary mod in a running Minecraft client. This project registers `stablefps` as the first managed mod and provides a secure control channel, but its **runtime feature adapter is intentionally pending** until Stable FPS exposes safe configuration hooks or its source is integrated. The companion reports `adapter_ready: false`; the dashboard must not claim that Stable FPS has been switched off until an adapter actually applies the change.

For mods without runtime toggles, use a restart-required policy (e.g. update a managed config for the next launch) rather than pretending to hot-unload them.

## Contents
- `web/`: lightweight dashboard UI
- `server/`: Node.js REST + WebSocket service with JSON persistence
- `fabric-companion/`: Fabric 26.2 / Java 25 companion mod scaffold

## Run the server locally
1. Install Node.js 20+.
2. In `server/`, run `npm install`.
3. Set `ADMIN_TOKEN` to a long random secret.
4. Run `npm start`.
5. Open `http://localhost:3000`.

The server binds to `0.0.0.0`; put it behind HTTPS when deployed. Do not expose the admin token in frontend code. This starter uses bearer-token admin authentication for API calls; for a public production deployment, add proper user accounts, hashed passwords, rate limiting, CSRF protections where applicable, audit retention, and managed secrets.

## Registering Stable FPS
The backend seeds:
- display name: Stable FPS Plus
- mod ID: `stablefps`
- version: `26.2-22`
- Minecraft: `26.2`
- status: `registered_adapter_pending`

The uploaded JAR is not modified by this starter. The companion mod connects to the control server and receives desired global state. It does not yet change Stable FPS internals. Implement a verified `StableFpsAdapter` against the actual mod's supported config/API before enabling real feature control.

## Build the Fabric companion
The Gradle project targets Java 25 and Minecraft 26.2. Confirm the Fabric Loom and Fabric API versions against the versions you install before building. The companion currently demonstrates registration, polling/WebSocket-ready architecture, and status reporting; adapter execution is deliberately a safe stub.
