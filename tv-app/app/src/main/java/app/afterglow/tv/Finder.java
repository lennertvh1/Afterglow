package app.afterglow.tv;

import android.content.Context;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.Socket;
import java.net.URL;
import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.function.Consumer;

/** Looks for Afterglow on the home network, so nobody has to type an address with a remote. */
final class Finder {
    private static final int[] PORTS = {8420, 8421};
    private Finder() { }

    static void scan(Context c, Consumer<List<String>> done) {
        new Thread(() -> {
            List<String> found = Collections.synchronizedList(new ArrayList<>());
            ExecutorService pool = Executors.newFixedThreadPool(48);
            for (String prefix : networks()) for (int i = 1; i < 255; i++) for (int port : PORTS) {
                String host = prefix + i;
                pool.execute(() -> {
                    try (Socket s = new Socket()) { s.connect(new InetSocketAddress(host, port), 500); } catch (Exception e) { return; }
                    String origin = "http://" + host + ":" + port;
                    if (isAfterglow(origin)) found.add(origin);
                });
            }
            pool.shutdown();
            try { if (!pool.awaitTermination(25, TimeUnit.SECONDS)) pool.shutdownNow(); } catch (InterruptedException ignored) { }
            List<String> list = new ArrayList<>(found);
            Collections.sort(list);
            done.accept(list);
        }).start();
    }

    private static Set<String> networks() {
        Set<String> out = new LinkedHashSet<>();
        try {
            for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) {
                if (!n.isUp() || n.isLoopback()) continue;
                for (InterfaceAddress a : n.getInterfaceAddresses()) {
                    InetAddress ip = a.getAddress();
                    if (ip instanceof Inet4Address && ip.isSiteLocalAddress()) { String s = ip.getHostAddress(); if (s != null) out.add(s.substring(0, s.lastIndexOf('.') + 1)); }
                }
            }
        } catch (Exception ignored) { }
        return out;
    }

    /** Accepts "10.0.0.5", "10.0.0.5:8421" and full addresses. Gives the origin, or null when Afterglow is not there. */
    static void check(String typed, Consumer<String> done) {
        new Thread(() -> {
            String t = typed == null ? "" : typed.trim().replaceAll("\\s+", "");
            List<String> tries = new ArrayList<>();
            if (t.matches("(?i)https?://.*")) tries.add(t);
            else if (!t.isEmpty()) { if (t.matches(".*:\\d+(/.*)?")) tries.add("http://" + t); else { for (int p : PORTS) tries.add("http://" + t.replaceAll("/.*", "") + ":" + p); } tries.add("https://" + t); }
            for (String u : tries) { String o = MainActivity.originOf(u); if (o != null && isAfterglow(o)) { done.accept(o); return; } }
            done.accept(null);
        }).start();
    }

    private static boolean isAfterglow(String origin) {
        HttpURLConnection c = null;
        try {
            c = (HttpURLConnection) new URL(origin + "/api/health").openConnection();
            c.setConnectTimeout(3000); c.setReadTimeout(3000); c.setInstanceFollowRedirects(false);
            if (c.getResponseCode() != 200) return false;
            try (InputStream in = c.getInputStream()) {
                ByteArrayOutputStream b = new ByteArrayOutputStream(); byte[] buf = new byte[1024]; int n;
                while ((n = in.read(buf)) > 0 && b.size() < 4096) b.write(buf, 0, n);
                JSONObject o = new JSONObject(b.toString("UTF-8"));
                return "afterglow".equals(o.optString("app")) && o.optInt("tv") >= 1;
            }
        } catch (Exception e) { return false; } finally { if (c != null) c.disconnect(); }
    }
}
