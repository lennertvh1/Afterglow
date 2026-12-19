package app.afterglow.tv;

import android.content.Context;
import android.os.Handler;
import android.os.Looper;
import android.view.SurfaceView;
import android.view.View;
import android.widget.FrameLayout;

import androidx.annotation.NonNull;
import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.MediaItem;
import androidx.media3.common.PlaybackException;
import androidx.media3.common.Player;
import androidx.media3.common.TrackSelectionOverride;
import androidx.media3.common.Tracks;
import androidx.media3.common.VideoSize;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.datasource.DefaultHttpDataSource;
import androidx.media3.exoplayer.DefaultRenderersFactory;
import androidx.media3.exoplayer.ExoPlayer;
import androidx.media3.exoplayer.SeekParameters;
import androidx.media3.exoplayer.hls.HlsMediaSource;
import androidx.media3.exoplayer.source.ProgressiveMediaSource;

import org.json.JSONException;
import org.json.JSONObject;

import java.util.HashMap;
import java.util.Map;
import java.util.function.Consumer;

/** Plays one video at a time and tells the page how it is going. The page draws the controls and subtitles. */
@OptIn(markerClass = UnstableApi.class)
final class TvPlayer implements Player.Listener {
    private final Context context;
    private final Consumer<JSONObject> tell;
    private final SurfaceView surface;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final Runnable tick = this::tick;
    private ExoPlayer exo;
    private int audio, width, height;
    private VideoSize size = VideoSize.UNKNOWN;

    TvPlayer(Context c, Consumer<JSONObject> tell) { context = c; this.tell = tell; surface = new SurfaceView(c); }
    View view() { return surface; }

    void play(String url, boolean hls, double at, int audioTrack, String cookie, String agent) {
        stop();
        audio = audioTrack;
        exo = new ExoPlayer.Builder(context, new DefaultRenderersFactory(context).setEnableDecoderFallback(true)).setSeekParameters(SeekParameters.CLOSEST_SYNC).build();
        exo.setAudioAttributes(new AudioAttributes.Builder().setUsage(C.USAGE_MEDIA).setContentType(C.AUDIO_CONTENT_TYPE_MOVIE).build(), true);
        exo.setHandleAudioBecomingNoisy(true);
        exo.setTrackSelectionParameters(exo.getTrackSelectionParameters().buildUpon().setTrackTypeDisabled(C.TRACK_TYPE_TEXT, true).build()); // the page draws the subtitles
        exo.addListener(this);
        exo.setVideoSurfaceView(surface);
        Map<String, String> headers = new HashMap<>();
        if (cookie != null) headers.put("Cookie", cookie);
        DefaultHttpDataSource.Factory http = new DefaultHttpDataSource.Factory().setUserAgent(agent).setConnectTimeoutMs(15000).setReadTimeoutMs(40000).setDefaultRequestProperties(headers);
        MediaItem item = MediaItem.fromUri(url);
        long start = Math.round(at * 1000);
        exo.setMediaSource(hls ? new HlsMediaSource.Factory(http).setAllowChunklessPreparation(true).createMediaSource(item) : new ProgressiveMediaSource.Factory(http).createMediaSource(item), start);
        exo.prepare();
        exo.setPlayWhenReady(true);
        tick();
    }
    void pause() { if (exo != null) { exo.setPlayWhenReady(false); tick(); } }
    void resume() { if (exo != null) { exo.setPlayWhenReady(true); tick(); } }
    void seek(double to) { if (exo != null) { exo.seekTo(Math.max(0, Math.round(to * 1000))); tick(); } }
    void stop() { main.removeCallbacks(tick); if (exo != null) { exo.removeListener(this); exo.release(); exo = null; } size = VideoSize.UNKNOWN; surface.setLayoutParams(new FrameLayout.LayoutParams(1, 1, android.view.Gravity.CENTER)); }
    void release() { stop(); }

    /** The picture as large as possible without stretching it. */
    void fit(int w, int h) {
        width = w; height = h;
        if (exo == null || w == 0 || h == 0 || size.width == 0 || size.height == 0) return;
        double ratio = size.width * (double) size.pixelWidthHeightRatio / size.height;
        int pw = w, ph = (int) Math.round(w / ratio);
        if (ph > h) { ph = h; pw = (int) Math.round(h * ratio); }
        surface.setLayoutParams(new FrameLayout.LayoutParams(pw, ph, android.view.Gravity.CENTER));
    }
    @Override public void onVideoSizeChanged(@NonNull VideoSize v) { size = v; View p = (View) surface.getParent(); fit(p == null ? width : p.getWidth(), p == null ? height : p.getHeight()); }
    @Override public void onTracksChanged(@NonNull Tracks tracks) {
        if (audio < 0 || exo == null) return;
        int n = 0;
        for (Tracks.Group g : tracks.getGroups()) if (g.getType() == C.TRACK_TYPE_AUDIO && n++ == audio) {
            audio = -1; // once is enough
            if (g.isSupported() && !g.isSelected()) exo.setTrackSelectionParameters(exo.getTrackSelectionParameters().buildUpon().setOverrideForType(new TrackSelectionOverride(g.getMediaTrackGroup(), 0)).build());
            else if (!g.isSupported()) error("The sound of this file does not play here.");
            return;
        }
    }
    @Override public void onPlaybackStateChanged(int state) { if (state == Player.STATE_ENDED) send(event("ended")); else tick(); }
    @Override public void onIsPlayingChanged(boolean on) { tick(); }
    @Override public void onPlayerError(@NonNull PlaybackException e) { error(e.getErrorCodeName()); }

    private void error(String why) { JSONObject o = event("error"); try { o.put("message", why); } catch (JSONException ignored) { } stop(); send(o); }
    private void tick() {
        main.removeCallbacks(tick);
        if (exo == null) return;
        try { send(event("time").put("pos", exo.getCurrentPosition() / 1000.0).put("playing", exo.isPlaying()).put("waiting", exo.getPlaybackState() == Player.STATE_BUFFERING)); } catch (JSONException ignored) { }
        main.postDelayed(tick, 500);
    }
    private JSONObject event(String type) { try { return new JSONObject().put("type", type); } catch (JSONException e) { throw new IllegalStateException(e); } }
    private void send(JSONObject o) { tell.accept(o); }
}
