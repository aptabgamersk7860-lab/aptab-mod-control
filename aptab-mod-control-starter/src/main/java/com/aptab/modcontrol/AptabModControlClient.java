
package com.aptab.modcontrol;

import net.fabricmc.api.ClientModInitializer;
import net.minecraft.client.Minecraft;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.time.Duration;
import java.util.UUID;
import java.util.concurrent.Executors;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;

/**
 * Safe companion scaffold. It reports the global desired state but does not
 * pretend to toggle Stable FPS internals. Implement a verified adapter first.
 */
public final class AptabModControlClient implements ClientModInitializer {
    private static final String BASE_URL = System.getProperty("aptab.control.url", "http://127.0.0.1:3000");
    private static final HttpClient HTTP = HttpClient.newBuilder()
            .connectTimeout(Duration.ofSeconds(5)).build();
    private static final ScheduledExecutorService EXEC =
            Executors.newSingleThreadScheduledExecutor(r -> {
                Thread t = new Thread(r, "Aptab-Mod-Control"); t.setDaemon(true); return t;
            });
    private static final String CLIENT_ID = UUID.randomUUID().toString();

    @Override public void onInitializeClient() {
        EXEC.scheduleWithFixedDelay(this::sync, 3, 20, TimeUnit.SECONDS);
    }

    private void sync() {
        try {
            Minecraft mc = Minecraft.getInstance();
            String username = mc.getUser() == null ? "Unknown" : mc.getUser().getName();
            String payload = "{\\"clientId\\":\\"" + CLIENT_ID + "\\",\\"username\\":\\"" +
                    escape(username) + "\\",\\"minecraft\\":\\"26.2\\",\\"adapterReady\\":false}";
            post("/api/client/register", payload);
            HttpRequest get = HttpRequest.newBuilder(URI.create(BASE_URL + "/api/client/" + CLIENT_ID + "/config"))
                    .timeout(Duration.ofSeconds(5)).GET().build();
            HttpResponse<String> response = HTTP.send(get, HttpResponse.BodyHandlers.ofString());
            if (response.statusCode() == 200) {
                // TODO: Parse desired settings and pass them to verified mod adapters.
                // Stable FPS adapter is intentionally not marked applied yet.
                post("/api/client/" + CLIENT_ID + "/report",
                        "{\\"adapterReady\\":false,\\"appliedGlobalEnabled\\":null,\\"result\\":\\"adapter_pending\\"}");
            }
        } catch (Exception ignored) {
            // Retry on the next scheduled sync; never crash Minecraft for network failure.
        }
    }
    private static void post(String path, String json) throws Exception {
        HttpRequest request = HttpRequest.newBuilder(URI.create(BASE_URL + path))
                .timeout(Duration.ofSeconds(5))
                .header("Content-Type", "application/json")
                .POST(HttpRequest.BodyPublishers.ofString(json)).build();
        HTTP.send(request, HttpResponse.BodyHandlers.discarding());
    }
    private static String escape(String s) { return s.replace("\\\\", "\\\\\\\\").replace("\\"", "\\\\\\""); }
}
