package dev.claudemobile.app;

import android.Manifest;
import android.app.Activity;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.os.Environment;
import android.os.PowerManager;
import android.provider.Settings;
import android.webkit.CookieManager;
import android.webkit.JavascriptInterface;
import android.webkit.WebChromeClient;
import android.webkit.WebResourceError;
import android.webkit.WebResourceRequest;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import java.io.File;
import java.io.RandomAccessFile;
import java.nio.charset.StandardCharsets;

/**
 * Окно приложения. Пока Ubuntu и Claude Code ставятся или мост стартует — экран установки (assets/setup.html),
 * потом — интерфейс моста с http://127.0.0.1:8765.
 */
public class MainActivity extends Activity {
    static final int REQ_STORAGE = 7;
    static final int REQ_FILES = 8;
    private android.webkit.ValueCallback<Uri[]> fileCallback;
    private WebView web;
    private boolean onSetupPage;

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        getWindow().setStatusBarColor(Color.parseColor("#262624"));
        getWindow().setNavigationBarColor(Color.parseColor("#262624"));

        web = new WebView(this);
        web.setBackgroundColor(Color.parseColor("#262624"));
        setContentView(web);

        WebSettings s = web.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setAllowFileAccess(false);
        // content:// нужен для загрузки выбранных файлов в <input type=file>; чужие сайты в WebView не открываются
        s.setAllowContentAccess(true);
        s.setTextZoom(100);
        CookieManager.getInstance().setAcceptCookie(true);

        web.addJavascriptInterface(new Js(), "CMAndroid");
        web.setWebChromeClient(new WebChromeClient() {
            // <input type=file> в интерфейсе — системный выбор файлов (можно несколько)
            @Override
            public boolean onShowFileChooser(WebView view, android.webkit.ValueCallback<Uri[]> cb, FileChooserParams params) {
                if (fileCallback != null) fileCallback.onReceiveValue(null);
                fileCallback = cb;
                Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*")
                        .putExtra(Intent.EXTRA_ALLOW_MULTIPLE, params.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
                try {
                    startActivityForResult(Intent.createChooser(i, "Прикрепить файл"), REQ_FILES);
                } catch (Exception e) {
                    fileCallback = null;
                    toast("Нечем выбрать файл");
                    return false;
                }
                return true;
            }
        });
        web.setWebViewClient(new WebViewClient() {
            @Override
            public boolean shouldOverrideUrlLoading(WebView view, WebResourceRequest req) {
                Uri u = req.getUrl();
                if (isLocal(u)) return false;
                try { startActivity(new Intent(Intent.ACTION_VIEW, u)); } catch (Exception e) { toast("Нечем открыть ссылку"); }
                return true;
            }

            @Override
            public void onReceivedError(WebView view, WebResourceRequest req, WebResourceError err) {
                if (req.isForMainFrame() && !"file".equals(req.getUrl().getScheme())) showSetup();
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                onSetupPage = url != null && url.startsWith("file:");
            }
        });

        BridgeService.send(this, BridgeService.ACTION_START);
        if ("running".equals(State.I.phase)) openBridge(); else showSetup();
        Updater.autoCheck(this);
    }

    private Boolean lastStorage;

    @Override
    protected void onResume() {
        super.onResume();
        String ph = State.I.phase;
        if (!"running".equals(ph) && !"installing".equals(ph) && !"starting".equals(ph)) {
            BridgeService.send(this, BridgeService.ACTION_START);
        }
        // вернулись из настроек с доступом к файлам — мост надо перезапустить, чтобы proot примонтировал /sdcard
        boolean st = hasStorage();
        if (lastStorage != null && !lastStorage && st && "running".equals(ph)) {
            toast("Доступ к файлам есть — перезапускаю мост");
            BridgeService.send(this, BridgeService.ACTION_RESTART);
        }
        lastStorage = st;
        Updater.resume(this);
    }

    @Override
    protected void onDestroy() {
        if (web != null) web.destroy();
        super.onDestroy();
    }

    boolean isLocal(Uri u) {
        if ("file".equals(u.getScheme())) return true;
        String h = u.getHost();
        return "http".equals(u.getScheme()) && ("127.0.0.1".equals(h) || "localhost".equals(h));
    }

    void openBridge() {
        onSetupPage = false;
        web.loadUrl("http://127.0.0.1:" + State.I.bridgePort + "/?key=" + BridgeService.key(this));
    }

    void showSetup() {
        onSetupPage = true;
        web.loadUrl("file:///android_asset/setup.html");
    }

    @Override
    public void onBackPressed() {
        web.evaluateJavascript("(window.cmBack ? cmBack() : false)", v -> {
            if ("true".equals(v)) return;
            if (!onSetupPage && web.canGoBack()) web.goBack();
            else moveTaskToBack(true);
        });
    }

    void toast(String t) { runOnUiThread(() -> Toast.makeText(this, t, Toast.LENGTH_SHORT).show()); }

    boolean hasStorage() {
        if (Build.VERSION.SDK_INT >= 30) return Environment.isExternalStorageManager();
        return checkSelfPermission(Manifest.permission.WRITE_EXTERNAL_STORAGE) == PackageManager.PERMISSION_GRANTED;
    }

    void requestStorage() {
        if (hasStorage()) { toast("Доступ к файлам уже есть"); return; }
        if (Build.VERSION.SDK_INT >= 30) {
            try {
                startActivity(new Intent(Settings.ACTION_MANAGE_APP_ALL_FILES_ACCESS_PERMISSION, Uri.parse("package:" + getPackageName())));
            } catch (Exception e) {
                startActivity(new Intent(Settings.ACTION_MANAGE_ALL_FILES_ACCESS_PERMISSION));
            }
        } else {
            requestPermissions(new String[]{Manifest.permission.READ_EXTERNAL_STORAGE, Manifest.permission.WRITE_EXTERNAL_STORAGE}, REQ_STORAGE);
        }
    }

    @Override
    protected void onActivityResult(int code, int result, Intent data) {
        super.onActivityResult(code, result, data);
        if (code != REQ_FILES || fileCallback == null) return;
        Uri[] uris = null;
        if (result == RESULT_OK && data != null) {
            if (data.getClipData() != null) {
                uris = new Uri[data.getClipData().getItemCount()];
                for (int k = 0; k < uris.length; k++) uris[k] = data.getClipData().getItemAt(k).getUri();
            } else if (data.getData() != null) {
                uris = new Uri[]{data.getData()};
            }
        }
        fileCallback.onReceiveValue(uris);
        fileCallback = null;
    }

    @Override
    public void onRequestPermissionsResult(int code, String[] perms, int[] res) {
        if (code == REQ_STORAGE && hasStorage()) {
            toast("Доступ к файлам есть — перезапускаю мост, чтобы увидел /sdcard");
            BridgeService.send(this, BridgeService.ACTION_RESTART);
        }
    }

    boolean batteryUnrestricted() {
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        return Build.VERSION.SDK_INT < 23 || pm.isIgnoringBatteryOptimizations(getPackageName());
    }

    /** window.CMAndroid */
    class Js {
        @JavascriptInterface public String state() { return State.I.json(80); }
        @JavascriptInterface public void openBridge() { runOnUiThread(MainActivity.this::openBridge); }
        @JavascriptInterface public void showSetup() { runOnUiThread(MainActivity.this::showSetup); }
        @JavascriptInterface public void retry() { BridgeService.send(MainActivity.this, BridgeService.ACTION_START); }
        @JavascriptInterface public void restart() { BridgeService.send(MainActivity.this, BridgeService.ACTION_RESTART); }
        @JavascriptInterface public void updateClaude() { BridgeService.send(MainActivity.this, BridgeService.ACTION_UPDATE_CLAUDE); runOnUiThread(MainActivity.this::showSetup); }
        @JavascriptInterface public void reinstall() { BridgeService.send(MainActivity.this, BridgeService.ACTION_REINSTALL); runOnUiThread(MainActivity.this::showSetup); }
        @JavascriptInterface public void stop() { BridgeService.send(MainActivity.this, BridgeService.ACTION_STOP); }
        @JavascriptInterface public boolean hasStorage() { return MainActivity.this.hasStorage(); }
        @JavascriptInterface public void requestStorage() { runOnUiThread(MainActivity.this::requestStorage); }
        @JavascriptInterface public String appVersion() { return Updater.versionName(MainActivity.this); }
        @JavascriptInterface public void checkUpdate() { Updater.check(MainActivity.this, true); }
        @JavascriptInterface public boolean batteryUnrestricted() { return MainActivity.this.batteryUnrestricted(); }

        @JavascriptInterface
        public void requestBattery() {
            runOnUiThread(() -> {
                try {
                    startActivity(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
                } catch (Exception e) {
                    toast("Открой настройки батареи вручную");
                }
            });
        }

        @JavascriptInterface
        public String bridgeLog() {
            File f = new File(new Env(MainActivity.this).logs, "bridge.log");
            if (!f.exists()) return "";
            try (RandomAccessFile r = new RandomAccessFile(f, "r")) {
                long len = r.length(), from = Math.max(0, len - 20000);
                byte[] b = new byte[(int) (len - from)];
                r.seek(from);
                r.readFully(b);
                return new String(b, StandardCharsets.UTF_8);
            } catch (Exception e) {
                return e.getMessage();
            }
        }

        @JavascriptInterface
        public String getClipboard() {
            ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm == null || !cm.hasPrimaryClip() || cm.getPrimaryClip() == null || cm.getPrimaryClip().getItemCount() == 0) return "";
            CharSequence t = cm.getPrimaryClip().getItemAt(0).coerceToText(MainActivity.this);
            return t == null ? "" : t.toString();
        }

        @JavascriptInterface
        public void copy(String text) {
            runOnUiThread(() -> {
                ClipboardManager cm = (ClipboardManager) getSystemService(Context.CLIPBOARD_SERVICE);
                if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("Claude Mobile", text));
            });
        }

        @JavascriptInterface
        public void openUrl(String url) {
            runOnUiThread(() -> { try { startActivity(new Intent(Intent.ACTION_VIEW, Uri.parse(url))); } catch (Exception ignored) {} });
        }
    }
}
