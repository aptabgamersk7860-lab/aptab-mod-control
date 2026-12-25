package com.aptab.modcontrol.core;

import com.google.gson.GsonBuilder;
import com.google.gson.JsonObject;
import com.google.gson.JsonParser;

import java.io.IOException;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;

/** Player-editable settings stored in config/aptab-mod-control.json. */
public record Settings(boolean enabled, String serverUrl, String clientKey, boolean allowInsecureHttp) {

    public static Settings load(Path file) throws IOException {
        JsonObject json = new JsonObject();
        if (Files.exists(file)) {
            json = JsonParser.parseString(Files.readString(file, StandardCharsets.UTF_8)).getAsJsonObject();
        } else {
            json.addProperty("enabled", true);
            json.addProperty("serverUrl", "http://127.0.0.1:3000");
            json.addProperty("clientKey", "");
            json.addProperty("allowInsecureHttp", false);
            Files.createDirectories(file.toAbsolutePath().getParent());
            Files.writeString(file, new GsonBuilder().setPrettyPrinting().create().toJson(json), StandardCharsets.UTF_8);
        }
        String url = System.getProperty("aptab.control.url",
                json.has("serverUrl") ? json.get("serverUrl").getAsString() : "http://127.0.0.1:3000");
        return new Settings(
                !json.has("enabled") || json.get("enabled").getAsBoolean(),
                url.replaceAll("/+$", ""),
                json.has("clientKey") ? json.get("clientKey").getAsString() : "",
                json.has("allowInsecureHttp") && json.get("allowInsecureHttp").getAsBoolean());
    }

    /** HTTPS is required outside the local machine and home network. */
    public boolean urlAllowed() {
        try {
            URI uri = URI.create(serverUrl);
            String host = uri.getHost();
            if (host == null) return false;
            if ("https".equalsIgnoreCase(uri.getScheme())) return true;
            if (!"http".equalsIgnoreCase(uri.getScheme())) return false;
            return allowInsecureHttp || host.equals("localhost")
                    || host.matches("(127|10)(\\.\\d{1,3}){3}|192\\.168(\\.\\d{1,3}){2}|172\\.(1[6-9]|2\\d|3[01])(\\.\\d{1,3}){2}");
        } catch (IllegalArgumentException e) {
            return false;
        }
    }
}
