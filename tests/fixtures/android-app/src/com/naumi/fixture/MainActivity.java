package com.naumi.fixture;
import android.app.Activity;
import android.os.Bundle;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.TextView;
import android.text.TextWatcher;
import android.text.Editable;
public final class MainActivity extends Activity {
 @Override public void onCreate(Bundle saved) {
  super.onCreate(saved);
  LinearLayout layout=new LinearLayout(this);layout.setOrientation(1);layout.setPadding(32,80,32,24);layout.setBackgroundColor(0xfff5f7fb);
  TextView title=new TextView(this);title.setText("Naumi 安卓工作区验收");title.setTextSize(24);title.setTextColor(0xff24334b);layout.addView(title);
  EditText input=new EditText(this);input.setContentDescription("验收输入");input.setSingleLine(false);input.setMinLines(3);input.setText(getPreferences(0).getString("text",""));layout.addView(input);
  input.addTextChangedListener(new TextWatcher(){public void beforeTextChanged(CharSequence s,int st,int count,int after){}public void onTextChanged(CharSequence s,int st,int before,int count){getPreferences(0).edit().putString("text",s.toString()).apply();}public void afterTextChanged(Editable e){}});
  setContentView(layout);input.requestFocus();
 }
}
