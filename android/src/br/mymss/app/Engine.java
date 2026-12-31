package br.mymss.app;

import android.app.*;
import android.content.*;
import android.os.*;
import java.io.*;
import java.lang.Process;
import java.util.*;
import java.util.zip.*;
import org.json.JSONObject;

/** Mantém o motor do MyMSS (Node.js) ligado em segundo plano e mostra os avisos de mensagem. */
public class Engine extends Service {
  static final int PORT = 38211;
  static final String QUIT = "quit";
  static volatile boolean ready, broken;
  static final ArrayDeque<String> log = new ArrayDeque<>();
  private final Handler main = new Handler(Looper.getMainLooper());
  private volatile Process node;
  private volatile boolean stopping;
  private Thread worker;
  private PowerManager.WakeLock lock;

  static void start(Context c) {
    Intent i = new Intent(c, Engine.class);
    if (Build.VERSION.SDK_INT >= 26) c.startForegroundService(i); else c.startService(i);
  }
  static synchronized String logText() { return String.join("\n", log); }
  private static synchronized void note(String s) { log.add(s); while (log.size() > 14) log.poll(); }

  @Override public IBinder onBind(Intent i) { return null; }

  @Override public int onStartCommand(Intent i, int flags, int id) {
    if (i != null && QUIT.equals(i.getAction())) { quit(); return START_NOT_STICKY; }
    channels();
    PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE);
    PendingIntent quit = PendingIntent.getService(this, 1, new Intent(this, Engine.class).setAction(QUIT), PendingIntent.FLAG_IMMUTABLE);
    startForeground(1, builder("on").setContentTitle("MyMSS ligado").setContentText("Recebendo suas mensagens").setOngoing(true).setContentIntent(open)
      .addAction(new Notification.Action.Builder(null, "Desligar", quit).build()).build());
    if (worker == null && !stopping) {
      lock = ((PowerManager) getSystemService(POWER_SERVICE)).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "mymss:engine");
      lock.acquire();
      worker = new Thread(this::loop, "engine");
      worker.start();
    }
    return START_STICKY;
  }

  /** SIGTERM: o motor guarda o que falta no Google Drive e só então termina. */
  private void quit() {
    stopping = true;
    ready = false;
    Process p = node;
    if (p == null) { finish(); return; }
    ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(1, builder("on").setContentTitle("Desligando o MyMSS").setContentText("Guardando no Google Drive…").setOngoing(true).build());
    p.destroy();
  }
  private void finish() {
    main.post(() -> { stopForeground(true); stopSelf(); });
  }
  @Override public void onDestroy() {
    ready = false;
    stopping = true;
    Process p = node;
    if (p != null) p.destroy();
    if (lock != null && lock.isHeld()) lock.release();
  }

  private void loop() {
    int fails = 0;
    while (!stopping) {
      long t = SystemClock.elapsedRealtime();
      try { runNode(unpack()); } catch (Exception e) { note(String.valueOf(e)); }
      node = null;
      ready = false;
      if (stopping) break;
      fails = SystemClock.elapsedRealtime() - t > 60_000 ? 1 : fails + 1;
      broken = fails >= 3;
      SystemClock.sleep(Math.min(60_000, 1500L * fails * fails));
    }
    finish();
  }

  private void runNode(File app) throws Exception {
    String libs = getApplicationInfo().nativeLibraryDir;
    File empty = new File(getFilesDir(), "openssl.cnf");
    if (!empty.exists()) empty.createNewFile();
    ProcessBuilder pb = new ProcessBuilder(libs + "/libnode.so", "--disable-warning=ExperimentalWarning", "server/index.js").directory(app).redirectErrorStream(true);
    Map<String, String> env = pb.environment();
    env.put("LD_LIBRARY_PATH", libs);
    env.put("HOME", getFilesDir().getPath());
    env.put("TMPDIR", getCacheDir().getPath());
    env.put("TZ", TimeZone.getDefault().getID());
    env.put("SSL_CERT_FILE", new File(app, "cert.pem").getPath());
    env.put("OPENSSL_CONF", empty.getPath());
    env.put("DATA_DIR", new File(getFilesDir(), "data").getPath());
    env.put("PORT", String.valueOf(PORT));
    env.put("MYMSS_DRIVE", "1");
    env.put("MYMSS_APP", "1");
    node = pb.start();
    if (stopping) node.destroy();
    try (BufferedReader r = new BufferedReader(new InputStreamReader(node.getInputStream(), "UTF-8"))) {
      for (String s; (s = r.readLine()) != null; ) {
        if (s.startsWith("@@MSS ")) event(new JSONObject(s.substring(6)));
        else if (!s.trim().isEmpty()) note(s);
      }
    }
    note("motor terminou: " + node.waitFor());
  }

  private void event(JSONObject e) {
    NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
    String tag = e.optString("tag");
    switch (e.optString("t")) {
      case "ready": ready = true; broken = false; break;
      case "cancel": nm.cancel(tag, 2); break;
      case "notify":
        long chat = e.optLong("chatId");
        Intent i = new Intent(this, MainActivity.class).putExtra("chat", chat).setAction("chat" + chat);
        String own = "chat-" + chat; // conversa com som próprio
        nm.notify(tag, 2, builder(tag.equals("call") ? "calls" : nm.getNotificationChannel(own) != null ? own : "messages").setContentTitle(e.optString("title")).setContentText(e.optString("body"))
          .setStyle(new Notification.BigTextStyle().bigText(e.optString("body"))).setAutoCancel(true)
          .setCategory(tag.equals("call") ? Notification.CATEGORY_CALL : Notification.CATEGORY_MESSAGE).setVisibility(Notification.VISIBILITY_PRIVATE)
          .setTimeoutAfter(tag.equals("call") ? 45_000 : 0)
          .setContentIntent(PendingIntent.getActivity(this, (int) chat + 10, i, PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT)).build());
    }
  }
  private Notification.Builder builder(String channel) {
    return new Notification.Builder(this, channel).setSmallIcon(R.drawable.small).setColor(0xFF1B2040).setShowWhen(!channel.equals("on"));
  }
  private void channels() {
    NotificationManager nm = (NotificationManager) getSystemService(NOTIFICATION_SERVICE);
    nm.createNotificationChannel(new NotificationChannel("messages", "Mensagens", NotificationManager.IMPORTANCE_HIGH));
    nm.createNotificationChannel(new NotificationChannel("calls", "Ligações", NotificationManager.IMPORTANCE_HIGH));
    NotificationChannel on = new NotificationChannel("on", "MyMSS ligado", NotificationManager.IMPORTANCE_LOW);
    on.setShowBadge(false);
    nm.createNotificationChannel(on);
  }

  /** O programa vem compactado no aplicativo; é aberto uma vez por versão. */
  private File unpack() throws Exception {
    long version = getPackageManager().getPackageInfo(getPackageName(), 0).lastUpdateTime;
    File dir = new File(getFilesDir(), "app-" + version);
    if (dir.exists()) return dir;
    for (File f : getFilesDir().listFiles()) if (f.getName().startsWith("app-")) delete(f);
    File tmp = new File(getFilesDir(), "app-tmp");
    byte[] buf = new byte[65536];
    try (ZipInputStream z = new ZipInputStream(new BufferedInputStream(getAssets().open("app.zip"), 65536))) {
      for (ZipEntry e; (e = z.getNextEntry()) != null; ) {
        File f = new File(tmp, e.getName());
        if (!f.getCanonicalPath().startsWith(tmp.getCanonicalPath() + "/")) throw new IOException("arquivo inválido");
        if (e.isDirectory()) { f.mkdirs(); continue; }
        f.getParentFile().mkdirs();
        try (OutputStream o = new FileOutputStream(f)) { for (int n; (n = z.read(buf)) > 0; ) o.write(buf, 0, n); }
      }
    }
    if (!tmp.renameTo(dir)) throw new IOException("sem espaço para abrir o MyMSS");
    return dir;
  }
  private static void delete(File f) {
    File[] in = f.listFiles();
    if (in != null) for (File x : in) delete(x);
    f.delete();
  }
}
