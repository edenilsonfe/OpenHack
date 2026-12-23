package local.openhack.bench;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.widget.*;

public final class Menu extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        TextView title = new TextView(this);
        layout.addView(title);
        title.setText("Instrument menu");
        Button go = new Button(this);
        go.setText("Readings");
        go.setOnClickListener(v -> startActivity(new Intent(this, Readings.class)));
        layout.addView(go);
        setContentView(layout);
    }
}
