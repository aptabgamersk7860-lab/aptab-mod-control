# Stable FPS adapter work

The uploaded JAR metadata confirms `stablefps` is a client-only Fabric mod for Minecraft 26.2 and Java 25+. It does not establish a supported runtime API for enabling/disabling the whole mod.

Before marking the integration as ready:
1. Identify the specific Stable FPS features that are safe to toggle.
2. Find their configuration keys or public API in the exact installed JAR/source.
3. Implement a `StableFpsAdapter` that changes only those supported settings.
4. Verify whether changes apply live or require a client restart.
5. Report `appliedGlobalEnabled` only after the adapter confirms success.

Do not attempt to unload the mod classloader or dynamically remove mixins.
