package com.aptab.modcontrol.core;

import com.google.gson.JsonArray;
import com.google.gson.JsonElement;
import com.google.gson.JsonNull;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.IOException;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.net.http.WebSocket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import java.util.concurrent.CompletionStage;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.function.Consumer;
import java.util.function.Predicate;
import java.util.function.Supplier;

/**
 * Keeps one Minecraft client in sync with the control server. Has no Minecraft
 * imports, so it can be tested on its own.
 */
public final class ControlClient {
    private final Settings settings;
    private final Path identityFile;
    private final Supplier<String> username;
    private final String minecraftVersion;
    private final Executor gameThread;
    private final Predicate<String> installed;
    private final Map<String, ModAdapter> adapters = new LinkedHashMap<>();
    private final Consumer<String> log;

    // HTTP/1.1 only: the default sends an h2c Upgrade header that the server would treat as a WebSocket.
    private final HttpClient http = HttpClient.newBuilder()
            .version(HttpClient.Version.HTTP_1_1)
            .connectTimeout(Duration.ofSeconds(5)).build();
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor(r -> {
        Thread t = new Thread(r, "Aptab-Mod-Control");
        t.setDaemon(true);
        return t;
    });
    private final Map<String, JsonObject> results = new ConcurrentHashMap<>();
    private final AtomicBoolean applying = new AtomicBoolean();

    private volatile JsonObject desired;
    private volatile WebSocket socket;
    private volatile boolean connecting;
    private String clientId;
    private String secret = "";
    private boolean registered;
    private String lastError = "";

    public ControlClient(Settings settings, Path identityFile, Supplier<String> username, String minecraftVersion,
                         Executor gameThread, Predicate<String> installed, List<ModAdapter> adapterList,
                         Consumer<String> log) {
        this.settings = settings;
        this.identityFile = identityFile;
        this.username = username;
        this.minecraftVersion = minecraftVersion;
        this.gameThread = gameThread;
        this.installed = installed;
        this.log = log;
        adapterList.forEach(a -> adapters.put(a.modId(), a));
    }

    public void start() {
        loadIdentity();
        worker.scheduleWithFixedDelay(this::heartbeat, 0, 10, TimeUnit.SECONDS);
        // Re-applied every second so a keybind cannot silently turn a module back on.
        worker.scheduleWithFixedDelay(this::enforce, 1, 1, TimeUnit.SECONDS);
    }

    public void stop() {
        worker.shutdownNow();
        try {
            if (registered) send(request("/api/client/" + clientId + "/disconnect", secret)
                    .POST(HttpRequest.BodyPublishers.noBody()));
        } catch (IOException ignored) {
            // The server times the player out instead.
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
        WebSocket current = socket;
        if (current != null) current.abort();
    }

    private void heartbeat() {
        try {
            if (!registered) {
                register();
            } else {
                HttpResponse<String> response = send(request("/api/client/" + clientId + "/config", secret).GET());
                if (response.statusCode() == 200) {
                    desired = JsonParser.parseString(response.body()).getAsJsonObject();
                } else if (response.statusCode() == 404 || response.statusCode() == 401) {
                    registered = false; // Server restarted or the record was removed.
                    register();
                } else {
                    throw new IOException("HTTP " + response.statusCode());
                }
            }
            report();
            connectSocket();
            lastError = "";
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        } catch (Exception e) {
            // Never crash the game for a network problem; log each new problem once.
            String message = e.getClass().getSimpleName() + ": " + e.getMessage();
            if (!message.equals(lastError)) log.accept("Control server unavailable (" + message + ")");
            lastError = message;
        }
    }

    private void register() throws IOException, InterruptedException {
        JsonObject body = new JsonObject();
        body.addProperty("clientId", clientId);
        body.addProperty("username", username.get());
        body.addProperty("minecraft", minecraftVersion);
        body.addProperty("adapterReady", false);
        HttpResponse<String> response = post("/api/client/register", secret, body);
        if (response.statusCode() == 401) {
            newIdentity();
            body.addProperty("clientId", clientId);
            response = post("/api/client/register", secret, body);
        }
        if (response.statusCode() != 200) throw new IOException("registration refused, HTTP " + response.statusCode());
        JsonObject json = JsonParser.parseString(response.body()).getAsJsonObject();
        secret = json.get("secret").getAsString();
        desired = json.getAsJsonObject("desired");
        registered = true;
        saveIdentity();
        log.accept("Connected to " + settings.serverUrl());
    }

    private void enforce() {
        JsonObject snapshot = desired;
        if (snapshot == null || !applying.compareAndSet(false, true)) return;
        gameThread.execute(() -> {
            boolean changed = false;
            try {
                int revision = snapshot.get("revision").getAsInt();
                for (JsonElement element : snapshot.getAsJsonArray("mods")) {
                    JsonObject mod = element.getAsJsonObject();
                    JsonObject result = applyOne(mod, revision);
                    changed |= !result.equals(results.put(mod.get("id").getAsString(), result));
                }
            } finally {
                applying.set(false);
            }
            if (changed) {
                try {
                    worker.execute(this::reportQuietly);
                } catch (RejectedExecutionException ignored) {
                    // Shutting down.
                }
            }
        });
    }

    private JsonObject applyOne(JsonObject mod, int revision) {
        String id = mod.get("id").getAsString();
        String fabricId = mod.get("fabricModId").getAsString();
        boolean present = installed.test(fabricId);
        ModAdapter adapter = adapters.get(id);
        ModAdapter.Outcome outcome;
        if (!present) {
            outcome = new ModAdapter.Outcome(false, null, false, "Not installed.", false);
        } else if (adapter == null || !adapter.fabricModId().equals(fabricId)) {
            outcome = new ModAdapter.Outcome(false, null, false, "No adapter for this mod.", false);
        } else {
            outcome = adapter.apply(mod.get("enabled").getAsBoolean());
        }
        JsonObject result = new JsonObject();
        result.addProperty("id", id);
        result.addProperty("present", present);
        result.addProperty("adapterReady", outcome.ready());
        result.add("applied", outcome.applied() == null ? JsonNull.INSTANCE : new com.google.gson.JsonPrimitive(outcome.applied()));
        result.addProperty("restartRequired", outcome.restartRequired());
        result.addProperty("detail", outcome.detail());
        result.addProperty("error", outcome.error());
        result.addProperty("revision", revision);
        return result;
    }

    private void reportQuietly() {
        try {
            if (registered) report();
        } catch (IOException e) {
            // The next heartbeat retries.
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
        }
    }

    private void report() throws IOException, InterruptedException {
        JsonArray mods = new JsonArray();
        boolean ready = false;
        for (JsonObject result : results.values()) {
            mods.add(result);
            ready |= result.get("adapterReady").getAsBoolean();
        }
        JsonObject body = new JsonObject();
        body.addProperty("adapterReady", ready);
        body.addProperty("result", ready ? "adapter_active" : "adapter_unavailable");
        body.add("mods", mods);
        post("/api/client/" + clientId + "/report", secret, body);
    }

    private void connectSocket() {
        if (socket != null || connecting) return;
        connecting = true;
        URI uri = URI.create(settings.serverUrl().replaceFirst("^http", "ws") + "/ws");
        JsonObject auth = new JsonObject();
        auth.addProperty("type", "auth");
        auth.addProperty("role", "client");
        auth.addProperty("clientId", clientId);
        auth.addProperty("secret", secret);
        http.newWebSocketBuilder().connectTimeout(Duration.ofSeconds(5))
                .buildAsync(uri, new Listener(auth.toString()))
                .whenComplete((ws, error) -> connecting = false);
    }

    /** Receives pushed configuration so switches apply within about a second. */
    private final class Listener implements WebSocket.Listener {
        private final String auth;
        private final StringBuilder buffer = new StringBuilder();

        private Listener(String auth) {
            this.auth = auth;
        }

        @Override
        public void onOpen(WebSocket ws) {
            socket = ws; // Set here so a later close cannot be overwritten by the connect callback.
            ws.sendText(auth, true);
            ws.request(1);
        }

        @Override
        public CompletionStage<?> onText(WebSocket ws, CharSequence data, boolean last) {
            buffer.append(data);
            if (last) {
                try {
                    JsonObject message = JsonParser.parseString(buffer.toString()).getAsJsonObject();
                    if ("config".equals(message.get("type").getAsString())) {
                        desired = message.getAsJsonObject("desired");
                    }
                } catch (RuntimeException ignored) {
                    // Ignore malformed messages; polling still works.
                }
                buffer.setLength(0);
            }
            ws.request(1);
            return null;
        }

        @Override
        public CompletionStage<?> onClose(WebSocket ws, int status, String reason) {
            socket = null;
            return null;
        }

        @Override
        public void onError(WebSocket ws, Throwable error) {
            socket = null;
        }
    }

    private HttpRequest.Builder request(String path, String token) {
        HttpRequest.Builder builder = HttpRequest.newBuilder(URI.create(settings.serverUrl() + path))
                .timeout(Duration.ofSeconds(5))
                .header("Content-Type", "application/json");
        if (!token.isEmpty()) builder.header("Authorization", "Bearer " + token);
        if (!settings.clientKey().isEmpty()) builder.header("X-Client-Key", settings.clientKey());
        return builder;
    }

    private HttpResponse<String> send(HttpRequest.Builder builder) throws IOException, InterruptedException {
        return http.send(builder.build(), HttpResponse.BodyHandlers.ofString());
    }

    private HttpResponse<String> post(String path, String token, JsonObject body) throws IOException, InterruptedException {
        return send(request(path, token).POST(HttpRequest.BodyPublishers.ofString(body.toString())));
    }

    private void newIdentity() {
        clientId = UUID.randomUUID().toString();
        secret = "";
    }

    private void loadIdentity() {
        try {
            JsonObject json = JsonParser.parseString(Files.readString(identityFile, StandardCharsets.UTF_8)).getAsJsonObject();
            clientId = json.get("clientId").getAsString();
            secret = json.get("secret").getAsString();
        } catch (IOException | RuntimeException e) {
            newIdentity();
        }
    }

    private void saveIdentity() {
        JsonObject json = new JsonObject();
        json.addProperty("clientId", clientId);
        json.addProperty("secret", secret);
        try {
            Files.writeString(identityFile, json.toString(), StandardCharsets.UTF_8);
        } catch (IOException e) {
            log.accept("Could not save the client identity: " + e.getMessage());
        }
    }
}
