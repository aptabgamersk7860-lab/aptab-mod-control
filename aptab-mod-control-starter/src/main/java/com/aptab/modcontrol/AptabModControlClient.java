package com.aptab.modcontrol;

import com.aptab.modcontrol.core.AptabgamerAdapter;
import com.aptab.modcontrol.core.ControlClient;
import com.aptab.modcontrol.core.Settings;
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.loader.api.FabricLoader;
import net.minecraft.client.Minecraft;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

import java.nio.file.Path;
import java.util.List;

/** Fabric entry point. All logic lives in {@link ControlClient}. */
public final class AptabModControlClient implements ClientModInitializer {
    private static final Logger LOG = LoggerFactory.getLogger("Aptab Mod Control");

    @Override
    public void onInitializeClient() {
        FabricLoader loader = FabricLoader.getInstance();
        Path config = loader.getConfigDir();
        try {
            Settings settings = Settings.load(config.resolve("aptab-mod-control.json"));
            if (!settings.enabled()) return;
            if (!settings.urlAllowed()) {
                LOG.warn("Not connecting: serverUrl must use https outside your local network.");
                return;
            }
            Minecraft client = Minecraft.getInstance();
            LOG.info("Your username will be sent to {}", settings.serverUrl());
            ControlClient control = new ControlClient(
                    settings,
                    config.resolve("aptab-mod-control-identity.json"),
                    () -> client.getUser().getName(),
                    "26.2",
                    client::execute,
                    loader::isModLoaded,
                    List.of(new AptabgamerAdapter(config.resolve("aptab-mod-control-disabled-modules.txt"))),
                    LOG::info);
            control.start();
            Runtime.getRuntime().addShutdownHook(new Thread(control::stop, "Aptab-Mod-Control-Stop"));
        } catch (Exception e) {
            LOG.error("Could not start", e);
        }
    }
}
