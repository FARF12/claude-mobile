package dev.claudemobile.app;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.os.Build;
import android.os.IBinder;
import android.os.PowerManager;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.SecureRandom;
import java.util.Arrays;
import java.util.HashMap;
import java.util.Map;

/**
 * Фоновая служба: ставит Ubuntu + Claude Code (один раз), затем держит мост node внутри proot.
 */
public class BridgeService extends Service {
    public static final String CHANNEL_RUN = "run";
    public static final String CHANNEL_AGENT = "agent";
    public static final String ACTION_START = "start";
    public static final String ACTION_STOP = "stop";
    public static final String ACTION_RESTART = "restart";
    public static final String ACTION_REINSTALL = "reinstall";
    public static final String ACTION_UPDATE_CLAUDE = "update-claude";
    static final int NOTIF_ID = 1;

    private volatile Thread worker;
    private volatile Process bridge;
    private volatile boolean stopping;
    private AndroidApi api;
    private PowerManager.WakeLock wake;
    private Env env;

    public static void send(Context c, String action) {
        Intent i = new Intent(c, BridgeService.class).setAction(action);
        if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
    }

    public static String key(Context c) {
        SharedPreferences p = c.getSharedPreferences("cm", MODE_PRIVATE);
        String k = p.getString("key", null);
        if (k == null || !k.matches("[a-f0-9]{48}")) {
            k = randomHex(24);
            p.edit().putString("key", k).apply();
        }
        return k;
    }

    static String randomHex(int bytes) {
        byte[] b = new byte[bytes];
        new SecureRandom().nextBytes(b);
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x));
        return sb.toString();
    }

    static PendingIntent openAppIntent(Context c) {
        Intent i = new Intent(c, MainActivity.class).addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
        return PendingIntent.getActivity(c, 0, i, PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0));
    }

    @Override
    public void onCreate() {
        super.onCreate();
        env = new Env(this);
        NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            nm.createNotificationChannel(new NotificationChannel(CHANNEL_RUN, "Работа Claude Code", NotificationManager.IMPORTANCE_LOW));
            nm.createNotificationChannel(new NotificationChannel(CHANNEL_AGENT, "Сообщения агента", NotificationManager.IMPORTANCE_DEFAULT));
        }
        startForeground(NOTIF_ID, notification("Запуск…"));
        PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
        wake = pm.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "claudemobile:bridge");
        wake.setReferenceCounted(false);
    }

    Notification notification(String text) {
        Notification.Builder b = Build.VERSION.SDK_INT >= 26 ? new Notification.Builder(this, CHANNEL_RUN) : new Notification.Builder(this);
        Intent stop = new Intent(this, BridgeService.class).setAction(ACTION_STOP);
        PendingIntent stopPi = PendingIntent.getService(this, 1, stop, PendingIntent.FLAG_UPDATE_CURRENT | (Build.VERSION.SDK_INT >= 23 ? PendingIntent.FLAG_IMMUTABLE : 0));
        return b.setSmallIcon(R.drawable.ic_stat)
                .setContentTitle("Claude Mobile")
                .setContentText(text)
                .setOngoing(true)
                .setContentIntent(openAppIntent(this))
                .addAction(new Notification.Action.Builder(null, "Остановить", stopPi).build())
                .build();
    }

    void status(String text) {
        ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(NOTIF_ID, notification(text));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String a = intent == null || intent.getAction() == null ? ACTION_START : intent.getAction();
        switch (a) {
            case ACTION_STOP:
                stopAll();
                State.I.set("stopped", "Остановлено", -1);
                stopForeground(true);
                stopSelf();
                return START_NOT_STICKY;
            case ACTION_RESTART:
                // цикл в worker сам поднимет мост заново
                killBridge();
                ensureWorker(false, false);
                break;
            case ACTION_REINSTALL:
                stopAll();
                ensureWorker(true, false);
                break;
            case ACTION_UPDATE_CLAUDE:
                stopping = true;
                killBridge();
                ensureWorker(false, true);
                break;
            default:
                ensureWorker(false, false);
        }
        return START_STICKY;
    }

    private synchronized void ensureWorker(boolean reinstall, boolean updateClaude) {
        if (worker != null && worker.isAlive() && !reinstall && !updateClaude) return;
        Thread old = worker;
        worker = new Thread(() -> {
            // сначала дожидаемся, пока старый цикл увидит stopping и выйдет
            if (old != null) try { old.join(15000); } catch (InterruptedException ignored) {}
            stopping = false;
            work(reinstall, updateClaude);
        }, "cm-worker");
        worker.start();
    }

    private void work(boolean reinstall, boolean updateClaude) {
        State st = State.I;
        wake.acquire();
        try {
            Installer inst = new Installer(this, env);
            if (reinstall) {
                st.set("installing", "Удаляю старую установку", -1);
                for (String m : new String[]{"rootfs", "packages", "claude"}) new File(env.files, "done-" + m).delete();
                Installer.deleteTree(env.rootfs);
            }
            if (!inst.installed()) {
                status("Установка Ubuntu и Claude Code…");
                st.set("installing", "Подготовка", -1);
                inst.run();
            } else if (updateClaude) {
                st.set("installing", "Обновляю Claude Code", -1);
                inst.updateClaude();
            }
            inst.copyBridge(getAssets());
            if (api == null) {
                api = new AndroidApi(this, apiToken());
                api.start();
            }
            runBridgeLoop();
        } catch (Exception e) {
            // шаг не трогаем — экран установки покажет, на каком этапе упало
            st.error = e.getMessage();
            st.progress = -1;
            st.phase = "error";
            st.log("ОШИБКА: " + e);
            status("Ошибка: " + e.getMessage());
        } finally {
            if (wake.isHeld() && !"running".equals(st.phase)) wake.release();
        }
    }

    private String apiToken;
    private String apiToken() {
        if (apiToken == null) apiToken = randomHex(24);
        return apiToken;
    }

    private void runBridgeLoop() throws Exception {
        State st = State.I;
        int fails = 0;
        while (!stopping) {
            st.set("starting", "Запускаю мост", -1);
            Map<String, String> e = new HashMap<>();
            e.put("CM_KEY", key(this));
            e.put("CM_PORT", String.valueOf(st.bridgePort));
            e.put("CM_EMBEDDED", "1");
            e.put("CM_ANDROID_API", "http://127.0.0.1:" + AndroidApi.PORT);
            e.put("CM_ANDROID_TOKEN", apiToken());
            e.put("CM_STORAGE", env.storageAvailable() ? "1" : "0");
            ProcessBuilder pb = env.proot(Arrays.asList("node", "/opt/claude-mobile/server.js"), e, "/root");
            pb.redirectErrorStream(true);
            long t0 = System.currentTimeMillis();
            Process p = pb.start();
            bridge = p;
            p.getOutputStream().close();
            File logf = new File(env.logs, "bridge.log");
            if (logf.length() > 2_000_000) logf.delete();
            try (BufferedReader br = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8));
                 OutputStream lo = new FileOutputStream(logf, true)) {
                String line;
                while ((line = br.readLine()) != null) {
                    lo.write((line + "\n").getBytes(StandardCharsets.UTF_8));
                    lo.flush();
                    if (line.contains("Claude Mobile мост")) {
                        st.set("running", "Мост работает", -1);
                        status("Работает");
                        fails = 0;
                    }
                    if (!line.startsWith("Ключ моста")) st.log(line);
                }
            }
            int code = p.waitFor();
            bridge = null;
            if (stopping) break;
            st.log("мост завершился с кодом " + code);
            if (System.currentTimeMillis() - t0 < 15000) fails++;
            if (fails >= 3) throw new Exception("мост падает сразу после запуска (код " + code + "), см. лог");
            st.set("starting", "Перезапускаю мост", -1);
            Thread.sleep(2000L * fails);
        }
    }

    private void killBridge() {
        Process p = bridge;
        if (p != null) {
            p.destroy();
            try { Thread.sleep(500); } catch (InterruptedException ignored) {}
            p.destroyForcibly();
        }
    }

    private void stopAll() {
        stopping = true;
        killBridge();
        if (api != null) { api.shutdown(); api = null; }
        if (wake != null && wake.isHeld()) wake.release();
    }

    @Override
    public void onDestroy() {
        stopAll();
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) { return null; }
}
