package app.lacuna;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.ActivityNotFoundException;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;
import android.speech.tts.TextToSpeech;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.util.Locale;
import java.util.Map;

/**
 * Hosts the bundled web app (the repository's web/ folder, packaged as assets) in a WebView.
 * Assets are served from a private https origin so fetch() and localStorage behave as on the web,
 * and Android's text-to-speech engine is exposed to the page because WebView has no speech synthesis.
 */
public final class MainActivity extends Activity implements TextToSpeech.OnInitListener {
    private static final String HOST = "appassets.androidplatform.net";
    private static final String UTTERANCE_ID = "lacuna";
    private static final Map<String, String> MIME = Map.of(
            "html", "text/html", "css", "text/css", "js", "text/javascript",
            "json", "application/json", "svg", "image/svg+xml", "woff2", "font/woff2");

    private WebView web;
    private TextToSpeech tts;
    private volatile boolean ttsReady;
    private volatile Runnable pendingSpeech;

    @Override
    @SuppressLint("SetJavaScriptEnabled")
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        tts = new TextToSpeech(getApplicationContext(), this);
        web = new WebView(this);
        setContentView(web);

        WebSettings settings = web.getSettings();
        settings.setJavaScriptEnabled(true);
        settings.setDomStorageEnabled(true);
        settings.setMediaPlaybackRequiresUserGesture(false);
        settings.setAllowFileAccess(false);
        settings.setAllowContentAccess(false);

        web.addJavascriptInterface(new SpeechBridge(), "LacunaNative");
        web.setWebViewClient(new AssetClient());
        if (savedInstanceState == null || web.restoreState(savedInstanceState) == null) {
            web.loadUrl("https://" + HOST + "/index.html");
        }
    }

    @Override
    public void onInit(int status) {
        ttsReady = status == TextToSpeech.SUCCESS;
        Runnable speech = pendingSpeech;
        pendingSpeech = null;
        if (ttsReady && speech != null) speech.run();
    }

    @Override
    protected void onSaveInstanceState(Bundle outState) {
        super.onSaveInstanceState(outState);
        web.saveState(outState);
    }

    @Override
    protected void onPause() {
        tts.stop();
        super.onPause();
    }

    @Override
    @SuppressWarnings("deprecation")
    public void onBackPressed() {
        if (web.canGoBack()) web.goBack(); else super.onBackPressed();
    }

    @Override
    protected void onDestroy() {
        tts.shutdown();
        web.destroy();
        super.onDestroy();
    }

    /** Called from page script as window.LacunaNative; methods run on a WebView binder thread. */
    private final class SpeechBridge {
        /** Returns false when the engine has no voice for the language, so the page can say so. */
        @JavascriptInterface
        public boolean speak(String text, String languageTag, double rate) {
            if (ttsReady) return say(text, languageTag, rate);
            pendingSpeech = () -> say(text, languageTag, rate);
            return true;
        }

        private boolean say(String text, String languageTag, double rate) {
            int support = tts.setLanguage(Locale.forLanguageTag(languageTag));
            if (support == TextToSpeech.LANG_MISSING_DATA || support == TextToSpeech.LANG_NOT_SUPPORTED) return false;
            tts.setSpeechRate((float) rate);
            tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, UTTERANCE_ID);
            return true;
        }

        @JavascriptInterface
        public void stop() {
            pendingSpeech = null;
            if (ttsReady) tts.stop();
        }
    }

    private final class AssetClient extends WebViewClient {
        @Override
        public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
            Uri uri = request.getUrl();
            if (!HOST.equals(uri.getHost())) return null; // e.g. Tatoeba audio: let the network handle it
            String path = uri.getPath() == null ? "" : uri.getPath().substring(1);
            String mime = MIME.getOrDefault(path.substring(path.lastIndexOf('.') + 1), "application/octet-stream");
            try {
                return new WebResourceResponse(mime, "utf-8", getAssets().open(path));
            } catch (IOException e) {
                return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", Map.of(),
                        new ByteArrayInputStream(new byte[0]));
            }
        }

        @Override
        public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest request) {
            if (HOST.equals(request.getUrl().getHost())) return false;
            try {
                startActivity(new Intent(Intent.ACTION_VIEW, request.getUrl()));
            } catch (ActivityNotFoundException ignored) {
                // No browser installed: stay on the current page.
            }
            return true;
        }
    }
}
