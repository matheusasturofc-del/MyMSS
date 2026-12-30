package br.mymss.app;

import android.content.*;

/** Volta a receber mensagens sozinho depois que o celular reinicia. */
public class Boot extends BroadcastReceiver {
  @Override public void onReceive(Context c, Intent i) {
    if (new java.io.File(c.getFilesDir(), "data/login.db").exists()) Engine.start(c);
  }
}
