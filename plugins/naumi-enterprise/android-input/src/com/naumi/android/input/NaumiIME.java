package com.naumi.android.input;

import android.inputmethodservice.InputMethodService;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.util.Base64;
import android.view.inputmethod.InputConnection;
import java.nio.charset.StandardCharsets;

/** Local Unicode input; only shell/privileged DUMP senders may invoke it. No network/storage. */
public final class NaumiIME extends InputMethodService {
    private final BroadcastReceiver receiver = new BroadcastReceiver() {
        @Override public void onReceive(Context context, Intent intent) {
            if (!"com.naumi.android.INPUT".equals(intent.getAction())) return;
            String encoded = intent.getStringExtra("b64");
            if (encoded == null || encoded.length() > 48000) { setResultCode(2); return; }
            InputConnection connection = getCurrentInputConnection();
            if (connection == null) { setResultCode(3); return; }
            try {
                String text = new String(Base64.decode(encoded, Base64.DEFAULT), StandardCharsets.UTF_8);
                setResultCode(connection.commitText(text, 1) ? 0 : 4);
            } catch (IllegalArgumentException e) { setResultCode(2); }
        }
    };
    @Override public void onCreate() {
        super.onCreate();
        registerReceiver(receiver, new IntentFilter("com.naumi.android.INPUT"),
            android.Manifest.permission.DUMP, null, Context.RECEIVER_EXPORTED);
    }
    @Override public boolean onEvaluateInputViewShown() { return false; }
    @Override public void onDestroy() { unregisterReceiver(receiver); super.onDestroy(); }
}
