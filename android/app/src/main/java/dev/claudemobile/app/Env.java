package dev.claudemobile.app;

import android.content.Context;
import android.os.Build;
import android.system.Os;

import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.List;
import java.util.Map;

/**
 * Пути и запуск команд внутри Ubuntu через proot (сборка proot из Termux лежит в jniLibs).
 */
public final class Env {
    public final File files;
    public final File rootfs;
    public final File libDir;     // symlink libtalloc.so.2 -> nativeLibraryDir/libtalloc.so
    public final File tmp;        // PROOT_TMP_DIR
    public final File nativeDir;
    public final File logs;

    public Env(Context ctx) {
        files = ctx.getFilesDir();
        rootfs = new File(files, "rootfs");
        libDir = new File(files, "lib");
        tmp = new File(ctx.getCacheDir(), "proot-tmp");
        nativeDir = new File(ctx.getApplicationInfo().nativeLibraryDir);
        logs = new File(files, "logs");
    }

    public static String ubuntuArch() {
        for (String abi : Build.SUPPORTED_ABIS) {
            if (abi.equals("arm64-v8a")) return "arm64";
            if (abi.equals("x86_64")) return "amd64";
        }
        return null;
    }

    /** proot нужен libtalloc.so.2, а в APK можно положить только lib*.so. */
    public void prepareLibs() throws IOException {
        libDir.mkdirs();
        tmp.mkdirs();
        logs.mkdirs();
        File link = new File(libDir, "libtalloc.so.2");
        File target = new File(nativeDir, "libtalloc.so");
        try {
            String cur = null;
            try { cur = Os.readlink(link.getPath()); } catch (Exception ignored) {}
            if (!target.getPath().equals(cur)) {
                link.delete(); // путь nativeLibraryDir меняется при обновлении APK
                Os.symlink(target.getPath(), link.getPath());
            }
        } catch (Exception e) {
            throw new IOException("не удалось подготовить libtalloc: " + e.getMessage());
        }
        if (!new File(nativeDir, "libproot.so").exists())
            throw new IOException("в APK нет proot для этого процессора (" + Arrays.toString(Build.SUPPORTED_ABIS) + ")");
    }

    public boolean storageAvailable() {
        File sd = new File("/storage/emulated/0");
        String[] l = sd.list();
        return l != null;
    }

    /**
     * Команда внутри Ubuntu. env — переменные внутри контейнера (чистое окружение, как в proot-distro).
     */
    public ProcessBuilder proot(List<String> command, Map<String, String> env, String cwd) throws IOException {
        prepareLibs();
        writeFakeProc();
        List<String> a = new ArrayList<>();
        a.add(new File(nativeDir, "libproot.so").getPath());
        a.add("--kill-on-exit");
        a.add("--link2symlink");
        a.add("-0");
        a.add("-r"); a.add(rootfs.getPath());
        a.add("-b"); a.add("/dev");
        a.add("-b"); a.add("/proc");
        a.add("-b"); a.add("/sys");
        a.add("-b"); a.add(new File(rootfs, "tmp").getPath() + ":/dev/shm");
        a.add("-b"); a.add("/proc/self/fd:/dev/fd");
        a.add("-b"); a.add("/proc/self/fd/0:/dev/stdin");
        a.add("-b"); a.add("/proc/self/fd/1:/dev/stdout");
        a.add("-b"); a.add("/proc/self/fd/2:/dev/stderr");
        for (String[] fp : FAKE_PROC) {
            File fake = new File(rootfs, "proc/.cm-" + fp[0].replace('/', '_'));
            if (fake.exists() && !readable("/proc/" + fp[0])) {
                a.add("-b"); a.add(fake.getPath() + ":/proc/" + fp[0]);
            }
        }
        if (storageAvailable()) {
            a.add("-b"); a.add("/storage");
            a.add("-b"); a.add("/storage/emulated/0:/sdcard");
        }
        a.add("--kernel-release=6.2.1-PRoot-Distro");
        a.add("-w"); a.add(cwd == null ? "/root" : cwd);
        a.add("/usr/bin/env");
        a.add("-i");
        a.add("HOME=/root");
        a.add("USER=root");
        a.add("LANG=C.UTF-8");
        a.add("TERM=xterm-256color");
        a.add("TMPDIR=/tmp");
        a.add("PATH=/root/.local/bin:/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin");
        if (env != null) for (Map.Entry<String, String> e : env.entrySet()) a.add(e.getKey() + "=" + e.getValue());
        a.addAll(command);

        ProcessBuilder pb = new ProcessBuilder(a);
        Map<String, String> host = pb.environment();
        host.put("PROOT_TMP_DIR", tmp.getPath());
        host.put("PROOT_LOADER", new File(nativeDir, "libproot-loader.so").getPath());
        host.remove("PROOT_LOADER_32");
        host.put("LD_LIBRARY_PATH", libDir.getPath() + ":" + nativeDir.getPath());
        pb.directory(files);
        return pb;
    }

    public ProcessBuilder bash(String script, Map<String, String> env) throws IOException {
        return proot(Arrays.asList("/bin/bash", "-lc", script), env, "/root");
    }

    // Android не даёт приложениям читать часть /proc — подсовываем правдоподобные файлы, как proot-distro
    static final String[][] FAKE_PROC = {
            {"loadavg", "0.12 0.07 0.02 2/165 765\n"},
            {"stat", "cpu  1957 0 2877 93280 262 342 254 87 0 0\ncpu0 31 0 226 12027 82 10 4 9 0 0\nintr 63361 0 0\nctxt 38014093\nbtime 1694292441\nprocesses 26442\nprocs_running 1\nprocs_blocked 0\nsoftirq 75663 0 5903 6 25375 10774 0 243 11685 0 21677\n"},
            {"uptime", "124.08 932.80\n"},
            {"version", "Linux version 6.2.1-PRoot-Distro (proot@termux) (gcc (GCC) 12.2.1, GNU ld 2.40) #1 SMP PREEMPT_DYNAMIC Wed, 01 Mar 2023 00:00:00 +0000\n"},
            {"vmstat", "nr_free_pages 136463\nnr_zone_inactive_anon 196\nnr_zone_active_anon 7279\nnr_zone_inactive_file 32166\nnr_zone_active_file 11730\npgpgin 249328\npgpgout 74716\n"},
            {"sys/kernel/cap_last_cap", "40\n"},
            {"sys/fs/inotify/max_user_watches", "4096\n"},
    };

    static boolean readable(String path) {
        try (FileInputStream in = new FileInputStream(path)) {
            in.read();
            return true;
        } catch (Exception e) {
            return false;
        }
    }

    void writeFakeProc() {
        File dir = new File(rootfs, "proc");
        if (!dir.isDirectory()) return;
        for (String[] fp : FAKE_PROC) {
            File f = new File(dir, ".cm-" + fp[0].replace('/', '_'));
            if (f.exists()) continue;
            try (FileOutputStream o = new FileOutputStream(f)) {
                o.write(fp[1].getBytes(StandardCharsets.UTF_8));
            } catch (IOException ignored) {}
        }
    }
}
