package dev.claudemobile.app;

import java.io.BufferedInputStream;
import java.io.EOFException;
import java.io.File;
import java.io.FileInputStream;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.zip.GZIPInputStream;

/** Распаковка .tar.gz без библиотек: ustar, GNU long names, PAX path/linkpath, симлинки, жёсткие ссылки. */
public final class TarGz {
    public interface Progress { void onEntry(long count, String name); }

    /** Платформозависимые операции — на Android через android.system.Os. */
    public interface Fs {
        void symlink(String target, File link) throws IOException;
        void chmod(File f, int mode) throws IOException;
    }

    public static long extract(File archive, File dest, Fs fs, Progress progress) throws IOException {
        dest.mkdirs();
        List<String[]> hardlinks = new ArrayList<>();
        long count = 0;
        try (InputStream in = new BufferedInputStream(new GZIPInputStream(new BufferedInputStream(new FileInputStream(archive), 1 << 16), 1 << 16), 1 << 16)) {
            byte[] hdr = new byte[512];
            String longName = null, longLink = null;
            String paxPath = null, paxLink = null;
            while (true) {
                if (!readFully(in, hdr)) break;
                if (isZero(hdr)) break;
                String name = str(hdr, 0, 100);
                int mode = (int) octal(hdr, 100, 8);
                long size = octal(hdr, 124, 12);
                char type = (char) hdr[156];
                String link = str(hdr, 157, 100);
                String magic = str(hdr, 257, 6);
                if (magic.startsWith("ustar")) {
                    String prefix = str(hdr, 345, 155);
                    if (!prefix.isEmpty() && !"ustar  ".equals(str(hdr, 257, 8))) name = prefix + "/" + name;
                }
                if (type == 'L' || type == 'K' || type == 'x' || type == 'g') {
                    byte[] data = readData(in, size);
                    if (type == 'L') longName = cstr(data);
                    else if (type == 'K') longLink = cstr(data);
                    else if (type == 'x') {
                        String[] pl = parsePax(data);
                        if (pl[0] != null) paxPath = pl[0];
                        if (pl[1] != null) paxLink = pl[1];
                    }
                    continue;
                }
                if (longName != null) { name = longName; longName = null; }
                if (paxPath != null) { name = paxPath; paxPath = null; }
                if (longLink != null) { link = longLink; longLink = null; }
                if (paxLink != null) { link = paxLink; paxLink = null; }

                while (name.startsWith("./")) name = name.substring(2);
                if (name.endsWith("/")) name = name.substring(0, name.length() - 1);
                if (name.isEmpty() || name.equals(".") || !safeName(name)) { skip(in, size); continue; }
                File out = new File(dest, name);
                switch (type) {
                    case '5':
                        out.mkdirs();
                        fs.chmod(out, mode | 0700);
                        skip(in, size);
                        break;
                    case '2':
                        out.getParentFile().mkdirs();
                        out.delete();
                        fs.symlink(link, out);
                        skip(in, size);
                        break;
                    case '1':
                        hardlinks.add(new String[]{name, stripDot(link)});
                        skip(in, size);
                        break;
                    case '0':
                    case '\0':
                    case '7':
                        out.getParentFile().mkdirs();
                        out.delete();
                        try (OutputStream o = new FileOutputStream(out)) {
                            copy(in, o, size);
                        }
                        skipPad(in, size);
                        fs.chmod(out, mode & 07777);
                        break;
                    default:
                        // устройства, fifo — в proot не нужны
                        skip(in, size);
                }
                count++;
                if (progress != null && (count & 255) == 0) progress.onEntry(count, name);
            }
        }
        // жёсткие ссылки на Android запрещены — копируем файл
        for (String[] hl : hardlinks) {
            File to = new File(dest, hl[0]);
            File from = new File(dest, hl[1]);
            if (!from.isFile()) continue;
            to.getParentFile().mkdirs();
            to.delete();
            try (InputStream i = new FileInputStream(from); OutputStream o = new FileOutputStream(to)) {
                copy(i, o, from.length());
            }
            if (from.canExecute()) to.setExecutable(true, false);
        }
        return count;
    }

    /** Защита от выхода из папки: без абсолютных путей и сегментов "..". Симлинки не разворачиваем —
     *  в rootfs много абсолютных ссылок, которые указывают «наружу» только с точки зрения хоста. */
    static boolean safeName(String name) {
        if (name.startsWith("/")) return false;
        for (String seg : name.split("/")) if (seg.equals("..")) return false;
        return true;
    }

    static String stripDot(String s) { while (s.startsWith("./")) s = s.substring(2); return s; }

    static boolean readFully(InputStream in, byte[] b) throws IOException {
        int off = 0;
        while (off < b.length) {
            int n = in.read(b, off, b.length - off);
            if (n < 0) {
                if (off == 0) return false;
                throw new EOFException("обрезанный архив");
            }
            off += n;
        }
        return true;
    }

    static boolean isZero(byte[] b) { for (byte x : b) if (x != 0) return false; return true; }

    static String str(byte[] b, int off, int len) {
        int end = off;
        while (end < off + len && b[end] != 0) end++;
        return new String(b, off, end - off, StandardCharsets.UTF_8);
    }

    static String cstr(byte[] b) {
        int end = 0;
        while (end < b.length && b[end] != 0) end++;
        return new String(b, 0, end, StandardCharsets.UTF_8);
    }

    static long octal(byte[] b, int off, int len) {
        if ((b[off] & 0x80) != 0) { // base-256
            long v = b[off] & 0x7f;
            for (int i = off + 1; i < off + len; i++) v = (v << 8) | (b[i] & 0xff);
            return v;
        }
        long v = 0;
        for (int i = off; i < off + len; i++) {
            int c = b[i];
            if (c == 0 || c == ' ') { if (v > 0) break; else continue; }
            if (c < '0' || c > '7') break;
            v = v * 8 + (c - '0');
        }
        return v;
    }

    /** Записи PAX: "<длина в байтах> ключ=значение\n". */
    static String[] parsePax(byte[] d) {
        String path = null, link = null;
        int i = 0;
        while (i < d.length) {
            int sp = i;
            while (sp < d.length && d[sp] != ' ') sp++;
            if (sp >= d.length) break;
            int len;
            try { len = Integer.parseInt(new String(d, i, sp - i, StandardCharsets.US_ASCII)); } catch (NumberFormatException e) { break; }
            if (len <= 0 || i + len > d.length) break;
            String rec = new String(d, sp + 1, i + len - (sp + 1), StandardCharsets.UTF_8);
            int eq = rec.indexOf('=');
            if (eq > 0) {
                String key = rec.substring(0, eq);
                String val = rec.substring(eq + 1);
                if (val.endsWith("\n")) val = val.substring(0, val.length() - 1);
                if (key.equals("path")) path = val;
                else if (key.equals("linkpath")) link = val;
            }
            i += len;
        }
        return new String[]{path, link};
    }

    static byte[] readData(InputStream in, long size) throws IOException {
        byte[] d = new byte[(int) size];
        if (size > 0 && !readFully(in, d)) throw new EOFException();
        skipPad(in, size);
        return d;
    }

    static void copy(InputStream in, OutputStream out, long size) throws IOException {
        byte[] buf = new byte[1 << 16];
        long left = size;
        while (left > 0) {
            int n = in.read(buf, 0, (int) Math.min(buf.length, left));
            if (n < 0) throw new EOFException("обрезанный архив");
            out.write(buf, 0, n);
            left -= n;
        }
    }

    static void skip(InputStream in, long size) throws IOException {
        long total = size + pad(size);
        byte[] buf = new byte[8192];
        while (total > 0) {
            int n = in.read(buf, 0, (int) Math.min(buf.length, total));
            if (n < 0) throw new EOFException();
            total -= n;
        }
    }

    static void skipPad(InputStream in, long size) throws IOException {
        long p = pad(size);
        byte[] buf = new byte[512];
        while (p > 0) {
            int n = in.read(buf, 0, (int) p);
            if (n < 0) throw new EOFException();
            p -= n;
        }
    }

    static long pad(long size) { long r = size % 512; return r == 0 ? 0 : 512 - r; }
}
