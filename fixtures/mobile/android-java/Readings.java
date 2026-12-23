package local.openhack.bench;

import android.app.Activity;
import android.content.Intent;
import android.os.Bundle;
import android.widget.*;

public final class Readings extends Activity {
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        LinearLayout layout = new LinearLayout(this);
        layout.setOrientation(LinearLayout.VERTICAL);
        TextView title = new TextView(this);
        layout.addView(title);
        title.setText("Readings");
        EditText search = new EditText(this);
        search.setHint("Find a reading");
        layout.addView(search);
        ListView list = new ListView(this);
        ArrayAdapter<String> rows = new ArrayAdapter<>(this, android.R.layout.simple_list_item_1,
                new String[]{"0 °C", "20 °C", "100 °C"});
        list.setAdapter(rows);
        layout.addView(list, new LinearLayout.LayoutParams(-1, 420));
        search.addTextChangedListener(new android.text.TextWatcher() {
            public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
            public void onTextChanged(CharSequence s, int start, int before, int count) {
                rows.getFilter().filter(s);
            }
            public void afterTextChanged(android.text.Editable s) {}
        });
        Button go = new Button(this);
        go.setText("Details");
        go.setOnClickListener(v -> startActivity(new Intent(this, Details.class)));
        layout.addView(go);
        setContentView(layout);
    }
}
