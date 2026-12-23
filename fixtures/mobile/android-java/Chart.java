package local.openhack.bench;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.widget.*;

public final class Chart extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        TextView title = new TextView(this);
        layout.addView(title);
        title.setText("Chart");
        ProgressBar gauge = new ProgressBar(this, null, android.R.attr.progressBarStyleHorizontal);
        gauge.setProgress(20);
        layout.addView(gauge);
        Button go = new Button(this);
        go.setText("Report");
        go.setOnClickListener(v -> startActivity(new Intent(this, Report.class)));
        layout.addView(go);
        setContentView(layout);
    }
}
