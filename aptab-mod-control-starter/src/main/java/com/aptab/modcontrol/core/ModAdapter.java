package com.aptab.modcontrol.core;

/** Applies the dashboard switch to one mod. All calls happen on the game thread. */
public interface ModAdapter {
    /** Dashboard ID, for example {@code aptabgamer}. */
    String modId();

    /** The ID inside the mod's own fabric.mod.json. */
    String fabricModId();

    Outcome apply(boolean enabled);

    /**
     * @param ready           the adapter can control the mod right now
     * @param applied         the state confirmed in game, or null when unknown
     * @param restartRequired something stays active until Minecraft restarts
     */
    record Outcome(boolean ready, Boolean applied, boolean restartRequired, String detail, boolean error) {
    }
}
