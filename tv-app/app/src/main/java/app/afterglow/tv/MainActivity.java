package app.afterglow.tv;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.content.SharedPreferences;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.view.KeyEvent;
import android.view.SurfaceView;
import android.view.View;
import android.view.ViewGroup;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.RenderProcessGoneDetail;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.FrameLayout;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** The screens come from the server and are shown in a web view. Video plays underneath, in a real player. */
public class MainActivity extends Activity {
    private static final String START = "file:///android_asset/start.html";
    private final Handler main = new Handler(Looper.getMainLooper());
    private FrameLayout root;
    private WebView web;
    private TvPlayer player;
    private SharedPreferences prefs;
    private String origin;
    private boolean failed;

    @Override protected void onCreate(Bundle state) {
        super.onCreate(state);
        prefs = getSharedPreferences("app", MODE_PRIVATE);
        origin = prefs.getString("server", null);
        root = new FrameLayout(this);
        root.setBackgroundColor(Color.BLACK);
        player = new TvPlayer(this, this::tell);
        root.addView(player.view(), new FrameLayout.LayoutParams(1, 1, android.view.Gravity.CENTER));
        root.addOnLayoutChangeListener((v, l, t, r, b, ol, ot, or, ob) -> { if (r - l != or - ol || b - t != ob - ot) main.post(() -> player.fit(v.getWidth(), v.getHeight())); });
        setContentView(root);
        makeWeb();
        open();
    }

    @SuppressLint({"SetJavaScriptEnabled", "AddJavascriptInterface"})
    private void makeWeb() {
        web = new WebView(this);
        web.setBackgroundColor(Color.TRANSPARENT); // the video shows through where the page is empty
        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setUseWideViewPort(true);
        s.setLoadWithOverviewMode(true);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        s.setTextZoom(100);
        String model = (Build.MODEL + "").replaceAll("[^A-Za-z0-9 .+-]", "").trim();
        if (model.isEmpty()) model = "Android TV";
        if (model.length() > 40) model = model.substring(0, 40).trim();
        s.setUserAgentString(s.getUserAgentString() + " AfterglowTV/" + BuildConfig.VERSION_NAME + " (" + model + ")");
        CookieManager.getInstance().setAcceptCookie(true);
        WebView.setWebContentsDebuggingEnabled(BuildConfig.DEBUG);
        web.addJavascriptInterface(new Bridge(), "AfterglowTV");
        web.setWebViewClient(new WebViewClient() {
            // Only the chosen server may use the link to the player; everything else stays closed.
            @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) { return r.isForMainFrame() && !mine(r.getUrl().toString()); }
            @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) { if (r.isForMainFrame() && mine(r.getUrl().toString())) { failed = true; player.stop(); v.loadUrl(START); } }
            @Override public void onPageFinished(WebView v, String url) { if (mine(url)) CookieManager.getInstance().flush(); v.requestFocus(); }
            @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) { player.stop(); root.removeView(v); v.destroy(); makeWeb(); open(); return true; }
        });
        root.addView(web, new FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT));
        web.requestFocus();
    }

    static String originOf(String url) {
        Uri u = Uri.parse(url);
        String scheme = u.getScheme(), host = u.getHost();
        if (host == null || host.isEmpty() || !("http".equals(scheme) || "https".equals(scheme)) || u.getUserInfo() != null) return null;
        int port = u.getPort();
        boolean usual = port < 0 || ("http".equals(scheme) ? port == 80 : port == 443);
        return scheme + "://" + (host.contains(":") ? "[" + host.replace("[", "").replace("]", "") + "]" : host.toLowerCase(java.util.Locale.ROOT)) + (usual ? "" : ":" + port);
    }
    private boolean mine(String url) { return origin != null && origin.equals(originOf(url)); }
    private boolean onStart_() { String u = web.getUrl(); return u != null && u.startsWith(START); }
    private void open() { web.loadUrl(origin == null ? START : origin + "/"); }

    private void tell(JSONObject e) { if (web != null) web.evaluateJavascript("window.afterglowTV&&afterglowTV(" + e + ")", null); }
    private void key(String name) { try { tell(new JSONObject().put("type", "key").put("key", name)); } catch (JSONException ignored) { } }

    @Override public boolean dispatchKeyEvent(KeyEvent e) {
        String name = switch (e.getKeyCode()) {
            case KeyEvent.KEYCODE_MEDIA_PLAY_PAUSE, KeyEvent.KEYCODE_HEADSETHOOK -> "playpause";
            case KeyEvent.KEYCODE_MEDIA_PLAY -> "play";
            case KeyEvent.KEYCODE_MEDIA_PAUSE -> "pause";
            case KeyEvent.KEYCODE_MEDIA_STOP -> "stop";
            case KeyEvent.KEYCODE_MEDIA_NEXT -> "next";
            case KeyEvent.KEYCODE_MEDIA_FAST_FORWARD -> "forward";
            case KeyEvent.KEYCODE_MEDIA_REWIND, KeyEvent.KEYCODE_MEDIA_PREVIOUS -> "rewind";
            default -> null;
        };
        if (name != null) { if (e.getAction() == KeyEvent.ACTION_DOWN && (e.getRepeatCount() == 0 || name.equals("forward") || name.equals("rewind"))) key(name); return true; }
        if (e.getKeyCode() == KeyEvent.KEYCODE_BACK) {
            if (e.getAction() == KeyEvent.ACTION_UP && !e.isCanceled()) web.evaluateJavascript("!!(window.afterglowBack&&afterglowBack())", r -> { if (!"true".equals(r)) { if (onStart_() && origin != null && !failed) open(); else moveTaskToBack(true); } });
            return true;
        }
        return super.dispatchKeyEvent(e);
    }
    @Override protected void onStop() { super.onStop(); player.pause(); CookieManager.getInstance().flush(); }
    @Override protected void onDestroy() { player.release(); web.destroy(); super.onDestroy(); }
    @Override protected void onNewIntent(Intent i) { super.onNewIntent(i); web.requestFocus(); }

    private class Bridge {
        // The web view calls these on its own thread. Pages of other addresses never get here, and this checks it again.
        private void trusted(Runnable r) { main.post(() -> { if (mine(web.getUrl())) r.run(); }); }
        private void atStart(Runnable r) { main.post(() -> { if (onStart_()) r.run(); }); }

        @JavascriptInterface public String caps() { return Caps.read(MainActivity.this).toString(); }
        @JavascriptInterface public void play(String json) {
            trusted(() -> {
                try {
                    JSONObject o = new JSONObject(json);
                    String url = o.getString("url");
                    if (!mine(url)) return; // the sign-in cookie goes along, so only to our own server
                    getWindow().addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON);
                    player.play(url, o.optBoolean("hls"), o.optDouble("at", 0), o.optInt("audio", -1), CookieManager.getInstance().getCookie(url), web.getSettings().getUserAgentString());
                } catch (JSONException ignored) { }
            });
        }
        @JavascriptInterface public void control(String name, String value) {
            trusted(() -> {
                switch (name) {
                    case "pause" -> player.pause();
                    case "resume" -> player.resume();
                    case "seek" -> { try { player.seek(Double.parseDouble(value)); } catch (NumberFormatException ignored) { } }
                    case "stop" -> { player.stop(); getWindow().clearFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON); }
                    default -> { }
                }
            });
        }
        @JavascriptInterface public void keyboard() { main.post(() -> { web.requestFocus(); InputMethodManager m = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE); if (m != null) m.showSoftInput(web, InputMethodManager.SHOW_FORCED); }); }
        @JavascriptInterface public void server() { trusted(() -> { failed = false; player.stop(); web.loadUrl(START); }); }

        // Only for the start page inside the app.
        @JavascriptInterface public void state() { atStart(() -> { try { tell(new JSONObject().put("type", "start").put("server", origin == null ? "" : origin).put("failed", failed).put("version", BuildConfig.VERSION_NAME)); } catch (JSONException ignored) { } }); }
        @JavascriptInterface public void scan() { atStart(() -> Finder.scan(MainActivity.this, list -> main.post(() -> { try { tell(new JSONObject().put("type", "servers").put("list", new JSONArray(list))); } catch (JSONException ignored) { } }))); }
        @JavascriptInterface public void connect(String address) {
            atStart(() -> Finder.check(address, found -> main.post(() -> {
                if (!onStart_()) return;
                if (found == null) { try { tell(new JSONObject().put("type", "refused")); } catch (JSONException ignored) { } return; }
                origin = found; failed = false; prefs.edit().putString("server", origin).apply(); web.clearHistory(); open();
            })));
        }
    }
}
