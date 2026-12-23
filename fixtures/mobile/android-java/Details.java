package local.openhack.bench;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.widget.*;

public final class Details extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        TextView title = new TextView(this);
        layout.addView(title);
        title.setText("Degrees Celsius");
        EditText input = new EditText(this);
        input.setText("20");
        layout.addView(input);
        Button convert = new Button(this);
        convert.setText("Convert");
        layout.addView(convert);
        TextView output = new TextView(this);
        layout.addView(output);
        convert.setOnClickListener(v -> {
            try {
                double reading = Double.parseDouble(input.getText().toString());
                if (!(reading >= -273.15 && reading <= 10000)) throw new NumberFormatException();
                String result = Measurement.fahrenheit(reading) + " °F";
                output.setText(result);
                getSharedPreferences("history", 0).edit().putString("last", result).apply();
            } catch (NumberFormatException ex) {
                output.setText("Invalid reading");
            }
        });
        Button go = new Button(this);
        go.setText("Chart");
        go.setOnClickListener(v -> startActivity(new Intent(this, Chart.class)));
        layout.addView(go);
        setContentView(layout);
    }
}
