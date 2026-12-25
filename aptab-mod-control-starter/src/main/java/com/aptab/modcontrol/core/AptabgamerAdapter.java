package com.aptab.modcontrol.core;

import java.io.IOException;
import java.lang.reflect.Field;
import java.lang.reflect.Method;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collection;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;

/**
 * Controls the modules of the Aptabgamer mod (Fabric ID {@code stablefps}).
 *
 * <p>OFF disables every active module and the HUD, remembering what was on. ON restores
 * exactly that. Mixins that are not tied to a module cannot be unloaded, so a full
 * disable needs the JAR removed and a restart.
 */
public final class AptabgamerAdapter implements ModAdapter {
    private static final String PACKAGE = "stablefps.stablefpsclient.systems.modules.";
    private static final String HUD_CLASS = "stablefps.stablefpsclient.systems.hud.Hud";
    private static final String HUD = "@hud";

    private final Path snapshot;

    public AptabgamerAdapter(Path snapshot) {
        this.snapshot = snapshot;
    }

    @Override
    public String modId() {
        return "aptabgamer";
    }

    @Override
    public String fabricModId() {
        return "stablefps";
    }

    @Override
    public Outcome apply(boolean enabled) {
        try {
            ClassLoader loader = getClass().getClassLoader();
            Class<?> modulesClass = Class.forName(PACKAGE + "Modules", true, loader);
            Class<?> moduleClass = Class.forName(PACKAGE + "Module", true, loader);
            Object modules = modulesClass.getMethod("get").invoke(null);
            if (modules == null) {
                return new Outcome(false, null, false, "Waiting for the mod to finish loading.", false);
            }
            return enabled ? restore(modules, modulesClass, moduleClass) : disable(modules, modulesClass, moduleClass);
        } catch (ReflectiveOperationException | IOException | RuntimeException | LinkageError e) {
            Throwable cause = e.getCause() == null ? e : e.getCause();
            return new Outcome(false, null, false, "Adapter failed: " + cause.getClass().getSimpleName(), true);
        }
    }

    private Outcome disable(Object modules, Class<?> modulesClass, Class<?> moduleClass)
            throws ReflectiveOperationException, IOException {
        Method getActive = modulesClass.getMethod("getActive");
        List<Object> active = new ArrayList<>((Collection<?>) getActive.invoke(modules));
        Object hud = hud();
        Field hudActive = hud.getClass().getField("active");
        // The snapshot is taken once, when OFF begins. Anything switched on later is not remembered.
        if (!Files.exists(snapshot)) {
            Set<String> remembered = new LinkedHashSet<>();
            for (Object module : active) {
                remembered.add((String) moduleClass.getField("name").get(module));
            }
            if (hudActive.getBoolean(hud)) remembered.add(HUD);
            // Saved before touching anything, so a crash cannot lose the player's setup.
            Files.write(snapshot, remembered, StandardCharsets.UTF_8);
        }
        for (Object module : active) {
            try {
                moduleClass.getMethod("disable").invoke(module);
            } catch (ReflectiveOperationException ignored) {
                // Verified below.
            }
        }
        hudActive.setBoolean(hud, false);
        int left = ((Collection<?>) getActive.invoke(modules)).size();
        if (left > 0) {
            return new Outcome(true, true, false, left + " module(s) could not be disabled.", true);
        }
        return new Outcome(true, false, true,
                "Modules and HUD are off. The mod is still loaded: remove its JAR and restart for a full disable.", false);
    }

    private Outcome restore(Object modules, Class<?> modulesClass, Class<?> moduleClass)
            throws ReflectiveOperationException, IOException {
        Set<String> failed = new LinkedHashSet<>();
        for (String name : readSnapshot()) {
            if (name.equals(HUD)) {
                Object hud = hud();
                hud.getClass().getField("active").setBoolean(hud, true);
                continue;
            }
            Object module = modulesClass.getMethod("get", String.class).invoke(modules, name);
            if (module == null) continue; // Removed in a newer build of the mod.
            try {
                moduleClass.getMethod("enable").invoke(module);
                if (!(boolean) moduleClass.getMethod("isActive").invoke(module)) failed.add(name);
            } catch (ReflectiveOperationException e) {
                failed.add(name);
            }
        }
        if (!failed.isEmpty()) {
            return new Outcome(true, null, false, "Could not restore: " + String.join(", ", failed), true);
        }
        Files.deleteIfExists(snapshot);
        return new Outcome(true, true, false, "Running normally.", false);
    }

    private Object hud() throws ReflectiveOperationException {
        Class<?> hudClass = Class.forName(HUD_CLASS, true, getClass().getClassLoader());
        Object hud = hudClass.getMethod("get").invoke(null);
        if (hud == null) throw new IllegalStateException("HUD not loaded yet");
        return hud;
    }

    private Set<String> readSnapshot() throws IOException {
        Set<String> names = new LinkedHashSet<>();
        if (Files.exists(snapshot)) {
            for (String line : Files.readAllLines(snapshot, StandardCharsets.UTF_8)) {
                if (!line.isBlank()) names.add(line.trim());
            }
        }
        return names;
    }
}
