package app.afterglow.tv;

import android.app.Activity;
import android.media.MediaCodecInfo;
import android.media.MediaCodecList;
import android.os.Build;
import android.view.Display;

import androidx.annotation.OptIn;
import androidx.media3.common.AudioAttributes;
import androidx.media3.common.C;
import androidx.media3.common.util.UnstableApi;
import androidx.media3.exoplayer.audio.AudioCapabilities;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

/** What this device, its screen and its sound system can really play. */
final class Caps {
    private Caps() { }

    @OptIn(markerClass = UnstableApi.class)
    static JSONObject read(Activity a) {
        JSONArray video = new JSONArray(), audio = new JSONArray(), hdr = new JSONArray();
        boolean ten = false, eac3 = false, ac3 = false, av1 = false, vp9 = false, hevc = false; int wide = 1920;
        for (MediaCodecInfo c : new MediaCodecList(MediaCodecList.REGULAR_CODECS).getCodecInfos()) {
            if (c.isEncoder()) continue;
            String n = c.getName().toLowerCase(java.util.Locale.ROOT);
            boolean hard = Build.VERSION.SDK_INT >= 29 ? c.isHardwareAccelerated() : !(n.startsWith("omx.google.") || n.startsWith("c2.android."));
            for (String t : c.getSupportedTypes()) {
                if (t.equalsIgnoreCase("audio/eac3") || t.equalsIgnoreCase("audio/eac3-joc")) eac3 = true;
                if (t.equalsIgnoreCase("audio/ac3")) ac3 = true;
                if (!hard) continue; // video on the processor stutters; the server does that better
                try {
                    MediaCodecInfo.CodecCapabilities k = c.getCapabilitiesForType(t);
                    boolean main = t.equalsIgnoreCase("video/avc") || t.equalsIgnoreCase("video/hevc");
                    if (main && k.getVideoCapabilities() != null && k.getVideoCapabilities().isSizeSupported(3840, 2160)) wide = 3840;
                    if (t.equalsIgnoreCase("video/hevc")) { hevc = true; for (MediaCodecInfo.CodecProfileLevel p : k.profileLevels) if (p.profile == MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10 || p.profile == MediaCodecInfo.CodecProfileLevel.HEVCProfileMain10HDR10) ten = true; }
                    if (t.equalsIgnoreCase("video/av01")) av1 = true;
                    if (t.equalsIgnoreCase("video/x-vnd.on2.vp9")) vp9 = true;
                } catch (IllegalArgumentException ignored) { }
            }
        }
        video.put("h264"); if (hevc) video.put("hevc"); if (av1) video.put("av1"); if (vp9) video.put("vp9");
        AudioCapabilities out = AudioCapabilities.getCapabilities(a, AudioAttributes.DEFAULT, null);
        audio.put("aac").put("mp3").put("opus").put("flac").put("vorbis");
        if (ac3 || out.supportsEncoding(C.ENCODING_AC3)) audio.put("ac3");
        if (eac3 || out.supportsEncoding(C.ENCODING_E_AC3)) audio.put("eac3");
        if (out.supportsEncoding(C.ENCODING_DTS)) audio.put("dts");
        if (out.supportsEncoding(C.ENCODING_DOLBY_TRUEHD)) audio.put("truehd");
        Display d = a.getWindowManager().getDefaultDisplay();
        if (Build.VERSION.SDK_INT >= 24 && d.getHdrCapabilities() != null) for (int t : d.getHdrCapabilities().getSupportedHdrTypes()) { if (t == Display.HdrCapabilities.HDR_TYPE_DOLBY_VISION) hdr.put("dv"); if (t == Display.HdrCapabilities.HDR_TYPE_HDR10) hdr.put("hdr10"); if (t == Display.HdrCapabilities.HDR_TYPE_HLG) hdr.put("hlg"); }
        try { return new JSONObject().put("video", video).put("audio", audio).put("hdr", hdr).put("tenBit", ten).put("maxWidth", wide); } catch (JSONException e) { throw new IllegalStateException(e); }
    }
}
