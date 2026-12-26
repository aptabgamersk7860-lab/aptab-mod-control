# Aptabgamer adapter

Status: implemented in `src/main/java/com/aptab/modcontrol/core/AptabgamerAdapter.java`.
**Not yet verified inside a running game.**

## What was checked against the JAR (stable-fps-v34, version 26.2-22)
- Fabric mod ID is `stablefps` (the JAR is unchanged; `aptabgamer` is the dashboard ID).
- `Modules.get()`, `Modules.getActive()`, `Modules.get(String)`
- `Module.enable()`, `Module.disable()`, `Module.isActive()`, `Module.name`
- `Hud.get()`, `Hud.active`

## Limits
- Only modules and the HUD can be switched live. Always-on mixins stay loaded until the JAR is removed and Minecraft restarts.
- A new build of the mod that renames these members makes the adapter report an error instead of success.

## In-game checklist
1. Enable two or three modules and the HUD.
2. Switch Aptabgamer OFF in the dashboard: they turn off within a couple of seconds.
3. Press a module keybind: it turns off again.
4. Switch ON: exactly the earlier modules return.
5. Switch OFF, quit, start again, switch ON: the earlier modules still return.
