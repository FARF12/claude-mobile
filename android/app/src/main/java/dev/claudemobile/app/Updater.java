package dev.claudemobile.app;

import android.app.Activity;
import android.app.AlertDialog;
import android.content.Intent;
import android.content.SharedPreferences;
import android.content.pm.PackageInfo;
import android.net.Uri;
import android.os.Build;
import android.provider.Settings;
import android.widget.ProgressBar;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;

/**
 * Обновление приложения из GitHub Releases: последний релиз репозитория REPO,
 * в нём APK (собирает .github/workflows/release.yml). Тег vX.Y.Z → versionCode X*10000+Y*100+Z.
 * Ставит сам Android (окно «Установить»), подпись у сборок CI та же, поэтому Ubuntu и чаты сохраняются.
 */
final class Updater {
    static final String REPO = "FARF12/claude-mobile";
    static final long AUTO_EVERY_MS = 6L * 3600 * 1000;

    private static volatile boolean busy;
    private static File pendingApk;

    private Updater() {}

    static int code(String version) {
        String[] p = version.replaceFirst("^v", "").split("[.\\-+]");
        int c = 0;
        for (int i = 0; i < 3; i++) {
            int n = 0;
            if (i < p.length) try { n = Integer.parseInt(p[i]); } catch (NumberFormatException ignored) {}
            c = c * 100 + Math.min(n, 99);
        }
        return c;
    }

    static PackageInfo self(Activity a) {
        try { return a.getPackageManager().getPackageInfo(a.getPackageName(), 0); } catch (Exception e) { return null; }
    }

    static String versionName(Activity a) {
        PackageInfo p = self(a);
        return p == null ? "?" : p.versionName;
    }

    /** Автопроверка при открытии приложения — не чаще раза в 6 часов, молча. */
    static void autoCheck(Activity a) {
        SharedPreferences p = a.getSharedPreferences("cm", Activity.MODE_PRIVATE);
        if (System.currentTimeMillis() - p.getLong("updCheckedAt", 0) < AUTO_EVERY_MS) return;
        check(a, false);
    }

    /** manual = нажали «Проверить обновления»: тогда сообщаем и про «новее нет», и про ошибки. */
    static void check(Activity a, boolean manual) {
        if (busy) { if (manual) toast(a, "Уже проверяю…"); return; }
        busy = true;
        if (manual) toast(a, "Проверяю обновления…");
        new Thread(() -> {
            try {
                JSONObject rel = new JSONObject(get("https://api.github.com/repos/" + REPO + "/releases/latest"));
                SharedPreferences p = a.getSharedPreferences("cm", Activity.MODE_PRIVATE);
                p.edit().putLong("updCheckedAt", System.currentTimeMillis()).apply();
                String tag = rel.getString("tag_name");
                PackageInfo me = self(a);
                int mine = me == null ? 0 : me.versionCode;
                if (code(tag) <= mine) {
                    if (manual) toast(a, "Стоит последняя версия (" + versionName(a) + ")");
                    return;
                }
                if (!manual && tag.equals(p.getString("updSkip", ""))) return;
                JSONObject apk = null;
                JSONArray assets = rel.optJSONArray("assets");
                for (int i = 0; assets != null && i < assets.length(); i++) {
                    JSONObject o = assets.getJSONObject(i);
                    if (o.optString("name").endsWith(".apk")) { apk = o; break; }
                }
                if (apk == null) { if (manual) toast(a, "В релизе " + tag + " нет APK"); return; }
                JSONObject asset = apk;
                String notes = rel.optString("body", "").trim();
                if (notes.length() > 1500) notes = notes.substring(0, 1500) + "…";
                String msg = "Сейчас " + versionName(a) + ", доступна " + tag.replaceFirst("^v", "") + " ("
                        + (asset.optLong("size") / (1024 * 1024)) + " МБ)." + (notes.isEmpty() ? "" : "\n\n" + notes)
                        + "\n\nUbuntu, Claude Code, токен и чаты сохранятся.";
                a.runOnUiThread(() -> {
                    if (a.isFinishing()) return;
                    AlertDialog.Builder b = new AlertDialog.Builder(a)
                            .setTitle("Обновление Claude Mobile")
                            .setMessage(msg)
                            .setPositiveButton("Обновить", (d, w) -> download(a, asset, tag))
                            .setNegativeButton("Позже", null);
                    if (!manual) b.setNeutralButton("Пропустить версию", (d, w) -> p.edit().putString("updSkip", tag).apply());
                    b.show();
                });
            } catch (Exception e) {
                if (manual) toast(a, "Не удалось проверить: " + e.getMessage());
            } finally {
                busy = false;
            }
        }, "cm-update-check").start();
    }

    static void download(Activity a, JSONObject asset, String tag) {
        ProgressBar bar = new ProgressBar(a, null, android.R.attr.progressBarStyleHorizontal);
        bar.setMax(100);
        bar.setPadding(48, 24, 48, 8);
        AlertDialog dlg = new AlertDialog.Builder(a).setTitle("Скачиваю " + tag).setView(bar).setCancelable(false).show();
        new Thread(() -> {
            File dir = new File(a.getCacheDir(), "updates");
            Installer.deleteTree(dir);
            dir.mkdirs();
            File out = new File(dir, "ClaudeMobile-" + tag.replaceAll("[^A-Za-z0-9._-]", "") + ".apk");
            try {
                String url = asset.getString("browser_download_url");
                long total = asset.optLong("size");
                HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
                c.setConnectTimeout(20000);
                c.setReadTimeout(60000);
                c.setRequestProperty("User-Agent", "ClaudeMobile");
                MessageDigest md = MessageDigest.getInstance("SHA-256");
                try (InputStream in = c.getInputStream(); OutputStream o = new FileOutputStream(out)) {
                    if (c.getResponseCode() != 200) throw new IOException("HTTP " + c.getResponseCode());
                    byte[] buf = new byte[1 << 16];
                    long got = 0;
                    int n;
                    while ((n = in.read(buf)) > 0) {
                        o.write(buf, 0, n);
                        md.update(buf, 0, n);
                        got += n;
                        if (total > 0) { int pct = (int) (got * 100 / total); a.runOnUiThread(() -> bar.setProgress(pct)); }
                    }
                } finally {
                    c.disconnect();
                }
                // GitHub отдаёт sha256 файла в поле digest — сверяем, если есть
                String digest = asset.optString("digest", "");
                if (digest.startsWith("sha256:")) {
                    StringBuilder sb = new StringBuilder();
                    for (byte x : md.digest()) sb.append(String.format("%02x", x));
                    if (!digest.substring(7).equalsIgnoreCase(sb.toString())) throw new IOException("контрольная сумма не совпала");
                }
                a.runOnUiThread(() -> { dlg.dismiss(); install(a, out); });
            } catch (Exception e) {
                out.delete();
                a.runOnUiThread(() -> { dlg.dismiss(); toast(a, "Не скачалось: " + e.getMessage()); });
            }
        }, "cm-update-download").start();
    }

    static void install(Activity a, File apk) {
        if (Build.VERSION.SDK_INT >= 26 && !a.getPackageManager().canRequestPackageInstalls()) {
            pendingApk = apk;
            toast(a, "Разреши установку из этого приложения и вернись назад");
            try {
                a.startActivity(new Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:" + a.getPackageName())));
            } catch (Exception e) {
                toast(a, "Открой настройки: Установка неизвестных приложений → Claude Mobile");
            }
            return;
        }
        pendingApk = null;
        Intent i = new Intent(Intent.ACTION_VIEW)
                .setDataAndType(Uri.parse("content://" + ApkProvider.AUTHORITY + "/" + apk.getName()), "application/vnd.android.package-archive")
                .addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION | Intent.FLAG_ACTIVITY_NEW_TASK);
        try { a.startActivity(i); } catch (Exception e) { toast(a, "Не удалось открыть установщик: " + e.getMessage()); }
    }

    /** Вернулись из настроек «неизвестные источники» — продолжаем установку. */
    static void resume(Activity a) {
        File f = pendingApk;
        if (f != null && f.exists() && (Build.VERSION.SDK_INT < 26 || a.getPackageManager().canRequestPackageInstalls())) install(a, f);
    }

    static String get(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(15000);
        c.setReadTimeout(20000);
        c.setRequestProperty("Accept", "application/vnd.github+json");
        c.setRequestProperty("User-Agent", "ClaudeMobile");
        try {
            int code = c.getResponseCode();
            if (code == 404) throw new IOException("релизов пока нет");
            if (code != 200) throw new IOException("GitHub ответил " + code);
            try (InputStream in = c.getInputStream()) { return new String(Installer.readAll(in), StandardCharsets.UTF_8); }
        } finally {
            c.disconnect();
        }
    }

    static void toast(Activity a, String t) { a.runOnUiThread(() -> Toast.makeText(a, t, Toast.LENGTH_LONG).show()); }
}
