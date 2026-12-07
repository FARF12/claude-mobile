package dev.claudemobile.app;

import android.app.ActivityManager;
import android.app.Notification;
import android.app.NotificationManager;
import android.content.ClipData;
import android.content.ClipboardManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.net.ConnectivityManager;
import android.net.NetworkInfo;
import android.net.Uri;
import android.os.BatteryManager;
import android.os.Build;
import android.os.Environment;
import android.os.Handler;
import android.os.Looper;
import android.os.StatFs;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONObject;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.List;
import java.util.Locale;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;

/**
 * HTTP API на 127.0.0.1:8766 для моста внутри Ubuntu: «руки» агента в самом Android.
 * Доступ только с токеном, который служба передаёт мосту в переменной окружения.
 */
public final class AndroidApi extends Thread {
    public static final int PORT = 8766;
    private final Context ctx;
    private final String token;
    private final Handler main = new Handler(Looper.getMainLooper());
    private final ExecutorService pool = Executors.newCachedThreadPool();
    private ServerSocket ss;
    private volatile boolean running = true;

    public AndroidApi(Context ctx, String token) {
        this.ctx = ctx.getApplicationContext();
        this.token = token;
        setDaemon(true);
        setName("cm-android-api");
    }

    @Override
    public void run() {
        try {
            ss = new ServerSocket(PORT, 16, InetAddress.getByName("127.0.0.1"));
        } catch (IOException e) {
            // полное имя: внутри Thread «State» — это Thread.State
            dev.claudemobile.app.State.I.log("Android API: порт " + PORT + " занят: " + e.getMessage());
            return;
        }
        while (running) {
            try {
                Socket s = ss.accept();
                pool.execute(() -> handle(s));
            } catch (IOException e) {
                if (!running) break;
            }
        }
    }

    public void shutdown() {
        running = false;
        try { if (ss != null) ss.close(); } catch (IOException ignored) {}
        pool.shutdownNow();
    }

    private void handle(Socket s) {
        try (Socket sock = s) {
            sock.setSoTimeout(15000);
            InputStream in = new BufferedInputStream(sock.getInputStream());
            String reqLine = readLine(in);
            if (reqLine == null) return;
            String[] parts = reqLine.split(" ");
            String method = parts[0];
            String path = parts.length > 1 ? parts[1] : "/";
            int len = 0;
            String auth = "";
            String line;
            while ((line = readLine(in)) != null && !line.isEmpty()) {
                int c = line.indexOf(':');
                if (c < 0) continue;
                String k = line.substring(0, c).trim().toLowerCase(Locale.ROOT);
                String v = line.substring(c + 1).trim();
                if (k.equals("content-length")) len = Integer.parseInt(v);
                else if (k.equals("authorization")) auth = v;
            }
            byte[] body = new byte[Math.min(len, 1_000_000)];
            int off = 0;
            while (off < body.length) { int n = in.read(body, off, body.length - off); if (n < 0) break; off += n; }
            OutputStream out = sock.getOutputStream();
            if (!("Bearer " + token).equals(auth)) { reply(out, 401, err("нужен токен")); return; }
            JSONObject req = body.length > 0 ? new JSONObject(new String(body, StandardCharsets.UTF_8)) : new JSONObject();
            JSONObject res;
            try {
                sock.setSoTimeout(0);
                res = dispatch(method, path, req);
            } catch (Exception e) {
                res = err(e.getClass().getSimpleName() + ": " + e.getMessage());
            }
            reply(out, 200, res);
        } catch (Exception ignored) {
        }
    }

    private JSONObject dispatch(String method, String path, JSONObject q) throws Exception {
        switch (path) {
            case "/shell": return shell(q.optString("command"), Math.min(Math.max(q.optInt("timeout_sec", 60), 1), 600));
            case "/info": return info();
            case "/apps": return apps(q.optBoolean("system", false));
            case "/launch": return launch(q.optString("package"));
            case "/open": return open(q.optString("url"));
            case "/share": return share(q.optString("text"));
            case "/notify": return notify(q.optString("title", "Claude"), q.optString("text"));
            case "/toast": onMain(() -> Toast.makeText(ctx, q.optString("text"), Toast.LENGTH_LONG).show()); return ok();
            case "/clipboard_get": return clipboardGet();
            case "/clipboard_set": return clipboardSet(q.optString("text"));
            default: return err("нет такого действия: " + path);
        }
    }

    // ---------- действия ----------

    private JSONObject shell(String command, int timeoutSec) throws Exception {
        ProcessBuilder pb = new ProcessBuilder("/system/bin/sh", "-c", command);
        pb.directory(ctx.getFilesDir());
        pb.environment().remove("LD_LIBRARY_PATH");
        Process p = pb.start();
        p.getOutputStream().close();
        AtomicReference<String> out = new AtomicReference<>(""), errS = new AtomicReference<>("");
        Thread t1 = drain(p.getInputStream(), out), t2 = drain(p.getErrorStream(), errS);
        boolean done = p.waitFor(timeoutSec, TimeUnit.SECONDS);
        if (!done) p.destroyForcibly();
        t1.join(2000); t2.join(2000);
        JSONObject r = ok();
        r.put("exit", done ? p.exitValue() : -1);
        r.put("timed_out", !done);
        r.put("stdout", out.get());
        r.put("stderr", errS.get());
        return r;
    }

    private static Thread drain(InputStream in, AtomicReference<String> to) {
        Thread t = new Thread(() -> {
            try {
                ByteArrayOutputStream b = new ByteArrayOutputStream();
                byte[] buf = new byte[8192];
                int n;
                while ((n = in.read(buf)) > 0) { if (b.size() < 200_000) b.write(buf, 0, n); }
                to.set(b.toString("UTF-8"));
            } catch (IOException ignored) {}
        });
        t.start();
        return t;
    }

    private JSONObject info() throws Exception {
        JSONObject r = ok();
        r.put("manufacturer", Build.MANUFACTURER);
        r.put("model", Build.MODEL);
        r.put("device", Build.DEVICE);
        r.put("android", Build.VERSION.RELEASE);
        r.put("sdk", Build.VERSION.SDK_INT);
        r.put("abi", Build.SUPPORTED_ABIS[0]);
        Intent b = ctx.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        if (b != null) {
            int lvl = b.getIntExtra(BatteryManager.EXTRA_LEVEL, -1), sc = b.getIntExtra(BatteryManager.EXTRA_SCALE, 100);
            int status = b.getIntExtra(BatteryManager.EXTRA_STATUS, -1);
            JSONObject bat = new JSONObject();
            bat.put("percent", lvl * 100 / Math.max(sc, 1));
            bat.put("charging", status == BatteryManager.BATTERY_STATUS_CHARGING || status == BatteryManager.BATTERY_STATUS_FULL);
            bat.put("temperature_c", b.getIntExtra(BatteryManager.EXTRA_TEMPERATURE, 0) / 10.0);
            r.put("battery", bat);
        }
        ActivityManager am = (ActivityManager) ctx.getSystemService(Context.ACTIVITY_SERVICE);
        ActivityManager.MemoryInfo mi = new ActivityManager.MemoryInfo();
        am.getMemoryInfo(mi);
        JSONObject mem = new JSONObject();
        mem.put("total_mb", mi.totalMem / 1048576);
        mem.put("available_mb", mi.availMem / 1048576);
        r.put("memory", mem);
        r.put("storage_internal", stat(Environment.getDataDirectory().getPath()));
        r.put("storage_shared", stat(Environment.getExternalStorageDirectory().getPath()));
        r.put("shared_storage_access", new java.io.File("/storage/emulated/0").list() != null);
        ConnectivityManager cm = (ConnectivityManager) ctx.getSystemService(Context.CONNECTIVITY_SERVICE);
        NetworkInfo ni = cm == null ? null : cm.getActiveNetworkInfo();
        r.put("network", ni == null ? "нет" : ni.getTypeName() + (ni.isConnected() ? "" : " (не подключено)"));
        return r;
    }

    private static JSONObject stat(String path) throws Exception {
        JSONObject o = new JSONObject();
        try {
            StatFs s = new StatFs(path);
            o.put("total_gb", Math.round(s.getTotalBytes() / 1e8) / 10.0);
            o.put("free_gb", Math.round(s.getAvailableBytes() / 1e8) / 10.0);
        } catch (Exception e) {
            o.put("error", e.getMessage());
        }
        return o;
    }

    private JSONObject apps(boolean system) throws Exception {
        PackageManager pm = ctx.getPackageManager();
        List<PackageInfo> list = pm.getInstalledPackages(0);
        Collections.sort(list, (a, b) -> Long.compare(b.firstInstallTime, a.firstInstallTime));
        JSONArray arr = new JSONArray();
        for (PackageInfo pi : list) {
            ApplicationInfo ai = pi.applicationInfo;
            boolean sys = ai != null && (ai.flags & ApplicationInfo.FLAG_SYSTEM) != 0;
            if (sys && !system) continue;
            JSONObject o = new JSONObject();
            o.put("package", pi.packageName);
            o.put("label", ai == null ? pi.packageName : String.valueOf(pm.getApplicationLabel(ai)));
            o.put("version", pi.versionName);
            o.put("installed", pi.firstInstallTime);
            o.put("updated", pi.lastUpdateTime);
            o.put("launchable", pm.getLaunchIntentForPackage(pi.packageName) != null);
            arr.put(o);
        }
        JSONObject r = ok();
        r.put("apps", arr);
        return r;
    }

    private JSONObject launch(String pkg) throws Exception {
        Intent i = ctx.getPackageManager().getLaunchIntentForPackage(pkg);
        if (i == null) return err("у пакета нет запускаемого экрана: " + pkg);
        i.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        onMain(() -> ctx.startActivity(i));
        return ok();
    }

    private JSONObject open(String url) throws Exception {
        Uri u = Uri.parse(url);
        String sch = u.getScheme() == null ? "" : u.getScheme().toLowerCase(Locale.ROOT);
        if (!(sch.equals("http") || sch.equals("https") || sch.equals("geo") || sch.equals("tel") || sch.equals("mailto") || sch.equals("market")))
            return err("разрешены только http(s), geo, tel, mailto, market");
        Intent i = new Intent(Intent.ACTION_VIEW, u).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        onMain(() -> { try { ctx.startActivity(i); } catch (Exception e) { Toast.makeText(ctx, "Нечем открыть: " + url, Toast.LENGTH_SHORT).show(); } });
        return ok();
    }

    private JSONObject share(String text) throws Exception {
        Intent send = new Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, text);
        Intent ch = Intent.createChooser(send, "Поделиться").addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
        onMain(() -> ctx.startActivity(ch));
        return ok();
    }

    private JSONObject notify(String title, String text) throws Exception {
        NotificationManager nm = (NotificationManager) ctx.getSystemService(Context.NOTIFICATION_SERVICE);
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(ctx, BridgeService.CHANNEL_AGENT) : new Notification.Builder(ctx);
        b.setSmallIcon(R.drawable.ic_stat).setContentTitle(title).setContentText(text)
                .setStyle(new Notification.BigTextStyle().bigText(text)).setAutoCancel(true)
                .setContentIntent(BridgeService.openAppIntent(ctx));
        nm.notify((int) (System.currentTimeMillis() & 0xfffffff), b.build());
        return ok();
    }

    private JSONObject clipboardGet() throws Exception {
        AtomicReference<String> v = new AtomicReference<>("");
        onMainWait(() -> {
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null && cm.hasPrimaryClip() && cm.getPrimaryClip() != null && cm.getPrimaryClip().getItemCount() > 0) {
                CharSequence t = cm.getPrimaryClip().getItemAt(0).coerceToText(ctx);
                v.set(t == null ? "" : t.toString());
            }
        });
        JSONObject r = ok();
        r.put("text", v.get());
        if (v.get().isEmpty()) r.put("note", "пусто или Android не даёт читать буфер, пока приложение не на экране");
        return r;
    }

    private JSONObject clipboardSet(String text) throws Exception {
        onMainWait(() -> {
            ClipboardManager cm = (ClipboardManager) ctx.getSystemService(Context.CLIPBOARD_SERVICE);
            if (cm != null) cm.setPrimaryClip(ClipData.newPlainText("Claude", text));
        });
        return ok();
    }

    // ---------- служебное ----------

    private void onMain(Runnable r) { main.post(r); }

    private void onMainWait(Runnable r) throws InterruptedException {
        CountDownLatch l = new CountDownLatch(1);
        main.post(() -> { try { r.run(); } finally { l.countDown(); } });
        l.await(5, TimeUnit.SECONDS);
    }

    private static JSONObject ok() {
        try { return new JSONObject().put("ok", true); } catch (Exception e) { return new JSONObject(); }
    }

    private static JSONObject err(String m) {
        try { return new JSONObject().put("ok", false).put("error", m); } catch (Exception e) { return new JSONObject(); }
    }

    private static String readLine(InputStream in) throws IOException {
        ByteArrayOutputStream b = new ByteArrayOutputStream();
        int c;
        while ((c = in.read()) >= 0) {
            if (c == '\n') break;
            if (c != '\r') b.write(c);
            if (b.size() > 16384) break;
        }
        if (c < 0 && b.size() == 0) return null;
        return b.toString("UTF-8");
    }

    private static void reply(OutputStream out, int code, JSONObject body) throws IOException {
        byte[] b = body.toString().getBytes(StandardCharsets.UTF_8);
        String head = "HTTP/1.1 " + code + (code == 200 ? " OK" : " Error") + "\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: " + b.length + "\r\nConnection: close\r\n\r\n";
        out.write(head.getBytes(StandardCharsets.US_ASCII));
        out.write(b);
        out.flush();
    }
}
