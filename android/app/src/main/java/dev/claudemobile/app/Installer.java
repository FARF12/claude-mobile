package dev.claudemobile.app;

import android.content.Context;
import android.content.res.AssetManager;
import android.system.Os;

import java.io.BufferedReader;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Map;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * Первая установка: Ubuntu base → пакеты (node, git, python…) → официальный Claude Code.
 * Каждый шаг отмечается файлом-маркером, поэтому после обрыва продолжает с места остановки.
 */
public final class Installer {
    static final String UBUNTU = "https://cdimage.ubuntu.com/ubuntu-base/releases/24.04/release/";
    static final String PACKAGES = "ca-certificates curl nodejs git ripgrep python3 procps less nano unzip xz-utils openssh-client";
    static final int LAYOUT_VERSION = 1;

    final Context ctx;
    final Env env;
    final State st = State.I;

    Installer(Context ctx, Env env) {
        this.ctx = ctx;
        this.env = env;
    }

    File marker(String name) { return new File(env.files, "done-" + name); }

    public boolean installed() { return marker("claude").exists() && claudePresent(); }

    /**
     * ~/.local/bin/claude — симлинк с абсолютной целью (/root/.local/share/…). Обычный File.exists()
     * разрешает её от корня Android, где /root нет, и всегда говорит «нет» — отсюда переустановка
     * при каждом запуске. Поэтому ссылки разворачиваем сами, внутри rootfs.
     */
    boolean claudePresent() {
        File f = inRootfs("root/.local/bin/claude");
        return f != null && f.isFile() && f.length() > 0;
    }

    File inRootfs(String path) {
        String cur = path;
        for (int i = 0; i < 16; i++) {
            File f = new File(env.rootfs, cur);
            String target;
            try { target = Os.readlink(f.getPath()); } catch (Exception notLink) { return f; }
            cur = target.startsWith("/") ? target.substring(1) : new File(new File(cur).getParent(), target).getPath();
        }
        return null; // петля ссылок
    }

    public void run() throws Exception {
        env.prepareLibs();
        String arch = Env.ubuntuArch();
        if (arch == null) throw new IOException("Процессор не поддерживается: нужен arm64 или x86_64");

        if (!marker("rootfs").exists()) {
            File tgz = new File(env.files, "ubuntu-base.tar.gz");
            String[] pick = pickRelease(arch);
            if (!tgz.exists() || !pick[1].equalsIgnoreCase(sha256(tgz))) {
                st.set("installing", "Скачиваю Ubuntu " + pick[0].replaceAll(".*base-([0-9.]+)-base.*", "$1"), 0);
                download(UBUNTU + pick[0], tgz);
                st.set("installing", "Проверяю контрольную сумму", -1);
                String got = sha256(tgz);
                if (!pick[1].equalsIgnoreCase(got)) { tgz.delete(); throw new IOException("контрольная сумма Ubuntu не совпала"); }
            }
            st.set("installing", "Распаковываю Ubuntu", -1);
            File tmp = new File(env.files, "rootfs.part");
            deleteTree(tmp);
            deleteTree(env.rootfs);
            long n = TarGz.extract(tgz, tmp, new TarGz.Fs() {
                public void symlink(String target, File link) throws IOException {
                    try { Os.symlink(target, link.getPath()); } catch (Exception e) { throw new IOException(e.getMessage()); }
                }
                public void chmod(File f, int mode) {
                    try { Os.chmod(f.getPath(), mode); } catch (Exception ignored) {}
                }
            }, (count, name) -> st.step = "Распаковываю Ubuntu: " + count + " файлов");
            st.log("распаковано записей: " + n);
            if (!tmp.renameTo(env.rootfs)) throw new IOException("не удалось переименовать rootfs");
            tgz.delete();
            configureRootfs();
            touch(marker("rootfs"));
        }
        configureRootfs(); // resolv.conf и пр. могли пропасть

        if (!marker("packages").exists()) {
            st.set("installing", "Ставлю пакеты: node, git, python…", -1);
            exec("apt-get update && apt-get install -y --no-install-recommends " + PACKAGES, "пакеты");
            touch(marker("packages"));
        }

        if (!marker("claude").exists() || !claudePresent()) {
            st.set("installing", "Ставлю официальный Claude Code", -1);
            putInstallScript();
            exec("bash /root/.claude-mobile/install-claude.sh", "Claude Code");
            touch(marker("claude"));
        }
    }

    /** Обновить Claude Code (из настроек). */
    public void updateClaude() throws Exception {
        putInstallScript();
        exec("bash /root/.claude-mobile/install-claude.sh update", "обновление Claude Code");
    }

    /** assets/install-claude.sh: официальный установщик, а если claude.ai недоступен — бинарник из npm. */
    void putInstallScript() throws IOException {
        File f = new File(env.rootfs, "root/.claude-mobile/install-claude.sh");
        f.getParentFile().mkdirs();
        try (InputStream in = ctx.getAssets().open("install-claude.sh"); OutputStream o = new FileOutputStream(f)) {
            o.write(readAll(in));
        }
    }

    String[] pickRelease(String arch) throws IOException {
        st.set("installing", "Ищу свежий Ubuntu base", -1);
        String sums = httpGet(UBUNTU + "SHA256SUMS");
        Pattern p = Pattern.compile("([0-9a-f]{64}) \\*?(ubuntu-base-24\\.04(?:\\.(\\d+))?-base-" + arch + "\\.tar\\.gz)");
        Matcher m = p.matcher(sums);
        String best = null, hash = null;
        int bestV = -1;
        while (m.find()) {
            int v = m.group(3) == null ? 0 : Integer.parseInt(m.group(3));
            if (v > bestV) { bestV = v; best = m.group(2); hash = m.group(1); }
        }
        if (best == null) throw new IOException("не нашёл Ubuntu base для " + arch);
        st.log("Ubuntu: " + best);
        return new String[]{best, hash};
    }

    void configureRootfs() throws IOException {
        File r = env.rootfs;
        if (!r.isDirectory()) return;
        File resolv = new File(r, "etc/resolv.conf");
        resolv.delete(); // в ubuntu-base это симлинк на systemd-resolved
        write(resolv, "nameserver 8.8.8.8\nnameserver 1.1.1.1\n");
        write(new File(r, "etc/hosts"), "127.0.0.1 localhost\n::1 localhost ip6-localhost ip6-loopback\n");
        // apt не может сбросить права до _apt внутри proot
        write(new File(r, "etc/apt/apt.conf.d/99-claude-mobile"), "APT::Sandbox::User \"root\";\nAcquire::Retries \"3\";\nDPkg::Options { \"--force-confold\"; };\n");
        new File(r, "tmp").mkdirs();
        try { Os.chmod(new File(r, "tmp").getPath(), 01777); } catch (Exception ignored) {}
        new File(r, "root/.claude-mobile").mkdirs();
        // не даём dpkg пытаться перезапускать службы
        write(new File(r, "usr/sbin/policy-rc.d"), "#!/bin/sh\nexit 101\n");
        try { Os.chmod(new File(r, "usr/sbin/policy-rc.d").getPath(), 0755); } catch (Exception ignored) {}
        env.writeFakeProc();
    }

    /** Команда в Ubuntu, вывод — в лог экрана установки. */
    void exec(String script, String what) throws Exception {
        Map<String, String> e = new HashMap<>();
        e.put("DEBIAN_FRONTEND", "noninteractive");
        ProcessBuilder pb = env.bash(script, e);
        pb.redirectErrorStream(true);
        st.log("$ " + script);
        Process p = pb.start();
        p.getOutputStream().close();
        try (BufferedReader br = new BufferedReader(new InputStreamReader(p.getInputStream(), StandardCharsets.UTF_8))) {
            String line;
            while ((line = br.readLine()) != null) st.log(line);
        }
        int code = p.waitFor();
        if (code != 0) throw new IOException(what + ": команда завершилась с кодом " + code + " (подробности в логе)");
    }

    void download(String url, File to) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(20000);
        c.setReadTimeout(60000);
        c.setInstanceFollowRedirects(true);
        if (c.getResponseCode() != 200) throw new IOException("HTTP " + c.getResponseCode() + " для " + url);
        long total = c.getContentLengthLong();
        File part = new File(to.getPath() + ".part");
        try (InputStream in = c.getInputStream(); OutputStream out = new FileOutputStream(part)) {
            byte[] buf = new byte[1 << 16];
            long got = 0;
            int n;
            while ((n = in.read(buf)) > 0) {
                out.write(buf, 0, n);
                got += n;
                if (total > 0) st.progress = (int) (got * 100 / total);
            }
        } finally {
            c.disconnect();
        }
        if (!part.renameTo(to)) throw new IOException("не удалось сохранить " + to.getName());
    }

    static String httpGet(String url) throws IOException {
        HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
        c.setConnectTimeout(20000);
        c.setReadTimeout(30000);
        try (InputStream in = c.getInputStream()) {
            return new String(readAll(in), StandardCharsets.UTF_8);
        } finally {
            c.disconnect();
        }
    }

    static byte[] readAll(InputStream in) throws IOException {
        java.io.ByteArrayOutputStream b = new java.io.ByteArrayOutputStream();
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) b.write(buf, 0, n);
        return b.toByteArray();
    }

    static String sha256(File f) throws IOException {
        try (InputStream in = new java.io.FileInputStream(f)) {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] buf = new byte[1 << 16];
            int n;
            while ((n = in.read(buf)) > 0) md.update(buf, 0, n);
            StringBuilder sb = new StringBuilder();
            for (byte x : md.digest()) sb.append(String.format("%02x", x));
            return sb.toString();
        } catch (java.security.NoSuchAlgorithmException e) {
            throw new IOException(e);
        }
    }

    static void write(File f, String s) throws IOException {
        f.getParentFile().mkdirs();
        try (OutputStream o = new FileOutputStream(f)) { o.write(s.getBytes(StandardCharsets.UTF_8)); }
    }

    static void touch(File f) throws IOException { write(f, String.valueOf(System.currentTimeMillis())); }

    /** Удаление дерева без перехода по симлинкам (в rootfs полно абсолютных ссылок). */
    static void deleteTree(File f) {
        if (!f.exists() && !isLink(f)) return;
        if (f.isDirectory() && !isLink(f)) {
            File[] kids = f.listFiles();
            if (kids != null) for (File k : kids) deleteTree(k);
        }
        f.delete();
    }

    static boolean isLink(File f) {
        try {
            return android.system.Os.lstat(f.getPath()).st_mode != 0 && (android.system.Os.lstat(f.getPath()).st_mode & 0170000) == 0120000;
        } catch (Exception e) {
            return false;
        }
    }

    /** Мост и скилл из assets → внутрь Ubuntu. Выполняется при каждом старте, чтобы обновлялись вместе с APK. */
    void copyBridge(AssetManager am) throws IOException {
        File dst = new File(env.rootfs, "opt/claude-mobile");
        copyAssetDir(am, "bridge", dst);
        File skill = new File(env.rootfs, "root/.claude/skills/android/SKILL.md");
        skill.getParentFile().mkdirs();
        try (InputStream in = am.open("bridge/skill/SKILL.md"); OutputStream o = new FileOutputStream(skill)) {
            o.write(readAll(in));
        }
    }

    static void copyAssetDir(AssetManager am, String from, File to) throws IOException {
        String[] list = am.list(from);
        if (list == null || list.length == 0) {
            to.getParentFile().mkdirs();
            try (InputStream in = am.open(from); OutputStream o = new FileOutputStream(to)) { o.write(readAll(in)); }
            return;
        }
        to.mkdirs();
        for (String n : list) copyAssetDir(am, from + "/" + n, new File(to, n));
    }
}
