package dev.claudemobile.app;

import org.json.JSONArray;
import org.json.JSONObject;

import java.util.ArrayDeque;

/** Общее состояние службы для экрана установки (один процесс — простой синглтон). */
public final class State {
    public static final State I = new State();

    /** idle | installing | starting | running | error | stopped */
    public volatile String phase = "idle";
    public volatile String step = "";
    public volatile int progress = -1; // 0..100 или -1
    public volatile String error = null;
    public volatile int bridgePort = 8765;
    private final ArrayDeque<String> log = new ArrayDeque<>();

    public synchronized void log(String line) {
        if (line == null) return;
        for (String l : line.split("\n")) {
            // apt рисует прогресс через \r — оставляем последний кусок
            int cr = l.lastIndexOf('\r');
            if (cr >= 0) l = l.substring(cr + 1);
            if (l.isEmpty()) continue;
            log.addLast(l.length() > 400 ? l.substring(0, 400) + "…" : l);
            while (log.size() > 400) log.removeFirst();
        }
    }

    public synchronized void clearLog() { log.clear(); }

    public void set(String phase, String step, int progress) {
        this.phase = phase;
        this.step = step;
        this.progress = progress;
        if (!"error".equals(phase)) this.error = null;
    }

    public synchronized String json(int tail) {
        try {
            JSONObject o = new JSONObject();
            o.put("phase", phase);
            o.put("step", step);
            o.put("progress", progress);
            o.put("error", error == null ? JSONObject.NULL : error);
            JSONArray a = new JSONArray();
            int skip = Math.max(0, log.size() - tail), i = 0;
            for (String l : log) if (i++ >= skip) a.put(l);
            o.put("log", a);
            return o.toString();
        } catch (Exception e) {
            return "{}";
        }
    }
}
