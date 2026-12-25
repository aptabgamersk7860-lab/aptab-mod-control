package com.aptab.modcontrol;

import com.aptab.modcontrol.core.AptabgamerAdapter;
import com.aptab.modcontrol.core.ControlClient;
import com.aptab.modcontrol.core.Settings;
import stablefps.stablefpsclient.systems.hud.Hud;
import stablefps.stablefpsclient.systems.modules.Modules;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.concurrent.Executors;
import java.util.function.BooleanSupplier;

/** Runs the companion's core against a real control server. Args: server URL, admin token, client key. */
public final class CoreTest {
    private static final HttpClient HTTP = HttpClient.newBuilder().version(HttpClient.Version.HTTP_1_1).build();
    private static String base;
    private static String token;

    public static void main(String[] args) throws Exception {
        base = args[0];
        token = args[1];
        Path dir = Files.createTempDirectory("amc");
        Settings settings = new Settings(true, base, args[2], false);
        check(settings.urlAllowed(), "local http allowed");
        check(!new Settings(true, "http://example.com", "", false).urlAllowed(), "public http refused");
        check(!new Settings(true, "http://10.evil.com", "", false).urlAllowed(), "look-alike host refused");

        Modules modules = Modules.get();
        modules.get("auto-totem").enable();
        modules.get("optimizer").enable();
        Hud.get().active = true;

        var game = Executors.newSingleThreadExecutor();
        Path snapshot = dir.resolve("disabled.txt");
        ControlClient client = new ControlClient(settings, dir.resolve("id.json"), () -> "TestPlayer", "26.2",
                game, "stablefps"::equals, List.of(new AptabgamerAdapter(snapshot)), System.out::println);
        client.start();

        await(() -> state().contains("\"status\":\"applied\""), "registered and reported");
        check(state().contains("\"username\":\"TestPlayer\""), "player listed");

        post("/api/admin/global", "{\"enabled\":false}");
        await(() -> modules.getActive().isEmpty(), "modules disabled");
        await(() -> !Hud.get().active, "HUD off");
        await(() -> state().contains("\"status\":\"partially_disabled\""), "OFF confirmed");

        modules.get("crystal-plus").toggle(); // player presses a keybind while OFF
        await(() -> modules.getActive().isEmpty(), "OFF enforced");

        post("/api/admin/global", "{\"enabled\":true}");
        await(() -> modules.getActive().size() == 2 && !modules.get("crystal-plus").isActive(), "exactly the earlier modules restored");
        await(() -> !Files.exists(snapshot), "snapshot cleared");
        check(Hud.get().active, "HUD restored");

        post("/api/admin/mods/aptabgamer", "{\"enabled\":false}");
        await(() -> modules.getActive().isEmpty(), "individual switch");

        client.stop();
        await(() -> state().contains("\"connectedPlayers\":0"), "disconnect noticed");
        game.shutdown();
        System.out.println("Core tests passed.");
        System.exit(0);
    }

    private static String state() {
        return call(HttpRequest.newBuilder(URI.create(base + "/api/state")).header("Authorization", "Bearer " + token));
    }

    private static void post(String path, String json) {
        call(HttpRequest.newBuilder(URI.create(base + path)).header("Authorization", "Bearer " + token)
                .header("Content-Type", "application/json").POST(HttpRequest.BodyPublishers.ofString(json)));
    }

    private static String call(HttpRequest.Builder request) {
        try {
            HttpResponse<String> response = HTTP.send(request.build(), HttpResponse.BodyHandlers.ofString());
            check(response.statusCode() == 200, "HTTP " + response.statusCode());
            return response.body();
        } catch (Exception e) {
            throw new IllegalStateException(e);
        }
    }

    private static void await(BooleanSupplier condition, String what) throws InterruptedException {
        for (int i = 0; i < 150; i++) {
            if (condition.getAsBoolean()) {
                System.out.println("ok - " + what);
                return;
            }
            Thread.sleep(100);
        }
        throw new AssertionError("Timed out: " + what);
    }

    private static void check(boolean condition, String what) {
        if (!condition) throw new AssertionError(what);
    }
}
