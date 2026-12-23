package local.openhack.bench;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.widget.*;

public final class Report extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        TextView title = new TextView(this);
        layout.addView(title);
        title.setText("Report");
        TextView history = new TextView(this);
        history.setText(getSharedPreferences("history", 0).getString("last", "No saved reading"));
        layout.addView(history);
        Button go = new Button(this);
        go.setText("Home");
        go.setOnClickListener(v -> startActivity(new Intent(this, Home.class)));
        layout.addView(go);
        setContentView(layout);
    }
}
