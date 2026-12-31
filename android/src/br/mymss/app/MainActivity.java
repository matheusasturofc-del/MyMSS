package br.mymss.app;

import android.Manifest;
import android.app.*;
import android.content.*;
import android.content.pm.PackageManager;
import android.graphics.Color;
import android.net.Uri;
import android.os.*;
import android.provider.MediaStore;
import android.provider.Settings;
import android.view.*;
import android.webkit.*;
import android.widget.*;
import java.io.*;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.*;

/** A tela: mostra o MyMSS que roda dentro do próprio aplicativo. */
public class MainActivity extends Activity {
  private static final String HOME = "http://localhost:" + Engine.PORT + "/";
  private final Handler main = new Handler(Looper.getMainLooper());
  private FrameLayout root;
  private LinearLayout splash;
  private TextView status;
  private WebView web;
  private boolean loaded;
  private long chat;
  private ValueCallback<Uri[]> picking;
  private PermissionRequest mic;
  private GeolocationPermissions.Callback place;
  private String placeOrigin;

  @Override protected void onCreate(Bundle b) {
    super.onCreate(b);
    root = new FrameLayout(this);
    splash = new LinearLayout(this);
    splash.setOrientation(LinearLayout.VERTICAL);
    splash.setGravity(Gravity.CENTER);
    splash.setPadding(48, 48, 48, 48);
    splash.setBackgroundColor(0xFF1B2040);
    ImageView logo = new ImageView(this);
    logo.setImageResource(R.drawable.bubble);
    int size = (int) (180 * getResources().getDisplayMetrics().density);
    splash.addView(logo, new LinearLayout.LayoutParams(size, size));
    status = new TextView(this);
    status.setTextColor(Color.WHITE);
    status.setTextSize(16);
    status.setGravity(Gravity.CENTER);
    status.setTextIsSelectable(true);
    splash.addView(status);
    root.addView(splash);
    setContentView(root);
    chat = getIntent().getLongExtra("chat", 0);
    if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED)
      requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 1);
    else battery();
  }
  @Override protected void onStart() {
    super.onStart();
    Engine.start(this);
    wait.run();
  }
  @Override protected void onStop() {
    super.onStop();
    main.removeCallbacks(wait);
  }
  @Override protected void onResume() { super.onResume(); if (web != null) web.onResume(); }
  @Override protected void onPause() { super.onPause(); if (web != null) web.onPause(); }
  @Override protected void onDestroy() { super.onDestroy(); if (web != null) web.destroy(); }
  @Override protected void onNewIntent(Intent i) {
    super.onNewIntent(i);
    chat = i.getLongExtra("chat", 0);
    if (loaded) openChat();
  }
  private void openChat() {
    if (chat > 0) web.evaluateJavascript("location.hash='chat=" + chat + "'", null);
    chat = 0;
  }

  /** Espera o motor ligar e abre a tela; se ele cair, espera de novo. */
  private final Runnable wait = new Runnable() {
    @Override public void run() {
      if (Engine.ready && !loaded) open();
      if (!loaded) status.setText(Engine.broken ? "O MyMSS não conseguiu ligar. Mande um print desta tela:\n\n" + Engine.logText() : "Ligando o MyMSS…\nNa primeira vez demora um pouco.");
      main.postDelayed(this, 400);
    }
  };
  private void open() {
    try {
      String key;
      try (BufferedReader r = new BufferedReader(new FileReader(new File(getFilesDir(), "data/chave")))) { key = r.readLine().trim(); }
      if (web == null) makeWeb();
      loaded = true;
      web.loadUrl(HOME + "?k=" + key + (chat > 0 ? "#chat=" + chat : ""));
      chat = 0;
    } catch (Exception e) { status.setText(String.valueOf(e)); }
  }

  private void makeWeb() {
    web = new WebView(this);
    web.setBackgroundColor(0xFF1B2040);
    WebSettings s = web.getSettings();
    s.setJavaScriptEnabled(true);
    s.setDomStorageEnabled(true);
    s.setMediaPlaybackRequiresUserGesture(false);
    s.setAllowFileAccess(false);
    s.setAllowContentAccess(false);
    s.setTextZoom(100);
    web.addJavascriptInterface(new Bridge(), "MyMSSApp");
    web.setWebViewClient(new WebViewClient() {
      @Override public boolean shouldOverrideUrlLoading(WebView v, WebResourceRequest r) {
        Uri u = r.getUrl();
        if (u.toString().startsWith(HOME)) return false;
        if (Arrays.asList("http", "https", "mailto", "tel").contains(u.getScheme())) outside(new Intent(Intent.ACTION_VIEW, u));
        return true;
      }
      @Override public void onPageFinished(WebView v, String url) { splash.setVisibility(View.GONE); }
      @Override public void onReceivedError(WebView v, WebResourceRequest r, WebResourceError e) {
        if (r.isForMainFrame()) { loaded = false; splash.setVisibility(View.VISIBLE); splash.bringToFront(); }
      }
      @Override public boolean onRenderProcessGone(WebView v, RenderProcessGoneDetail d) {
        root.removeView(web); web.destroy(); web = null; loaded = false; splash.setVisibility(View.VISIBLE);
        return true;
      }
    });
    web.setWebChromeClient(new WebChromeClient() {
      @Override public boolean onShowFileChooser(WebView v, ValueCallback<Uri[]> cb, FileChooserParams p) {
        if (picking != null) picking.onReceiveValue(null);
        picking = cb;
        Intent i = new Intent(Intent.ACTION_GET_CONTENT).addCategory(Intent.CATEGORY_OPENABLE).setType("*/*");
        List<String> types = new ArrayList<>();
        for (String t : p.getAcceptTypes()) for (String x : t.split(",")) if (x.contains("/")) types.add(x.trim());
        if (types.size() == 1) i.setType(types.get(0));
        else if (types.size() > 1) i.putExtra(Intent.EXTRA_MIME_TYPES, types.toArray(new String[0]));
        i.putExtra(Intent.EXTRA_ALLOW_MULTIPLE, p.getMode() == FileChooserParams.MODE_OPEN_MULTIPLE);
        try { startActivityForResult(i, 5); } catch (ActivityNotFoundException e) { picking = null; return false; }
        return true;
      }
      @Override public void onPermissionRequest(PermissionRequest r) {
        if (!r.getOrigin().toString().startsWith("http://localhost:" + Engine.PORT) || !Arrays.asList(r.getResources()).contains(PermissionRequest.RESOURCE_AUDIO_CAPTURE)) { r.deny(); return; }
        if (checkSelfPermission(Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) { r.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE}); return; }
        mic = r;
        requestPermissions(new String[]{Manifest.permission.RECORD_AUDIO}, 2);
      }
      @Override public void onGeolocationPermissionsShowPrompt(String origin, GeolocationPermissions.Callback cb) {
        if (checkSelfPermission(Manifest.permission.ACCESS_COARSE_LOCATION) == PackageManager.PERMISSION_GRANTED) { cb.invoke(origin, true, false); return; }
        place = cb;
        placeOrigin = origin;
        requestPermissions(new String[]{Manifest.permission.ACCESS_FINE_LOCATION, Manifest.permission.ACCESS_COARSE_LOCATION}, 3);
      }
    });
    web.setDownloadListener((url, agent, disposition, mime, length) -> {
      if (!url.startsWith(HOME)) return;
      String cookie = CookieManager.getInstance().getCookie(HOME);
      new Thread(() -> {
        try {
          HttpURLConnection c = (HttpURLConnection) new URL(url).openConnection();
          c.setRequestProperty("Cookie", cookie);
          try (InputStream in = c.getInputStream()) { store(fileName(disposition), mime, in); }
        } catch (Exception e) { toast("Não consegui baixar"); }
      }).start();
    });
    root.addView(web, 0);
  }
  private static String fileName(String disposition) {
    int i = disposition == null ? -1 : disposition.indexOf("filename*=UTF-8''");
    try { return i < 0 ? "arquivo" : java.net.URLDecoder.decode(disposition.substring(i + 17).replace("+", "%2B"), "UTF-8"); } catch (Exception e) { return "arquivo"; }
  }
  /** Guarda na pasta Downloads: só acontece quando a pessoa toca em Baixar ou Exportar. */
  private void store(String name, String mime, InputStream in) throws IOException {
    name = name.replaceAll("[\\\\/\\p{Cntrl}]", "_");
    OutputStream out;
    if (Build.VERSION.SDK_INT >= 29) {
      ContentValues v = new ContentValues();
      v.put(MediaStore.MediaColumns.DISPLAY_NAME, name);
      if (mime != null && !mime.equals("application/octet-stream")) v.put(MediaStore.MediaColumns.MIME_TYPE, mime);
      Uri u = getContentResolver().insert(MediaStore.Downloads.EXTERNAL_CONTENT_URI, v);
      if (u == null) throw new IOException();
      out = getContentResolver().openOutputStream(u);
    } else out = new FileOutputStream(new File(getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS), name));
    try (OutputStream o = out) { byte[] b = new byte[65536]; for (int n; (n = in.read(b)) > 0; ) o.write(b, 0, n); }
    toast("Salvo em Downloads: " + name);
  }
  private void toast(String s) { main.post(() -> Toast.makeText(this, s, Toast.LENGTH_LONG).show()); }
  private void outside(Intent i) { try { startActivity(i); } catch (ActivityNotFoundException e) { toast("Nenhum aplicativo abre este link"); } }

  /** O que a tela pode pedir ao Android. */
  class Bridge {
    @JavascriptInterface public void notices() {
      outside(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()));
    }
    /** Cria um canal de avisos só desta conversa; o som se escolhe na tela do próprio Android. */
    @JavascriptInterface public void chatNotices(String id, String title) {
      if (!id.matches("\\d{1,15}")) return;
      NotificationChannel c = new NotificationChannel("chat-" + id, title, NotificationManager.IMPORTANCE_HIGH);
      ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(c);
      outside(new Intent(Settings.ACTION_CHANNEL_NOTIFICATION_SETTINGS).putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName()).putExtra(Settings.EXTRA_CHANNEL_ID, c.getId()));
    }
    @JavascriptInterface public void save(String name, String mime, String text) {
      try { store(name, mime, new ByteArrayInputStream(text.getBytes("UTF-8"))); } catch (IOException e) { toast("Não consegui salvar"); }
    }
  }

  @Override protected void onActivityResult(int code, int result, Intent d) {
    if (code != 5 || picking == null) return;
    List<Uri> uris = new ArrayList<>();
    if (result == RESULT_OK && d != null) {
      if (d.getClipData() != null) for (int i = 0; i < d.getClipData().getItemCount(); i++) uris.add(d.getClipData().getItemAt(i).getUri());
      else if (d.getData() != null) uris.add(d.getData());
    }
    // Só conteúdo entregue pelo seletor do Android; nunca um arquivo interno do aplicativo.
    uris.removeIf((u) -> !"content".equals(u.getScheme()));
    picking.onReceiveValue(uris.isEmpty() ? null : uris.toArray(new Uri[0]));
    picking = null;
  }
  @Override public void onRequestPermissionsResult(int code, String[] p, int[] r) {
    boolean ok = false;
    for (int x : r) ok |= x == PackageManager.PERMISSION_GRANTED;
    if (code == 1) battery();
    if (code == 2 && mic != null) { if (ok) mic.grant(new String[]{PermissionRequest.RESOURCE_AUDIO_CAPTURE}); else mic.deny(); mic = null; }
    if (code == 3 && place != null) { place.invoke(placeOrigin, ok, false); place = null; }
  }
  /** Sem isto o Android desliga o MyMSS com a tela apagada. */
  private void battery() {
    PowerManager pm = (PowerManager) getSystemService(POWER_SERVICE);
    SharedPreferences prefs = getPreferences(MODE_PRIVATE);
    if (pm.isIgnoringBatteryOptimizations(getPackageName()) || prefs.getBoolean("battery", false)) return;
    prefs.edit().putBoolean("battery", true).apply();
    outside(new Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:" + getPackageName())));
  }
  @Override public void onBackPressed() {
    if (web != null && loaded && web.canGoBack()) web.goBack(); else moveTaskToBack(true);
  }
}
