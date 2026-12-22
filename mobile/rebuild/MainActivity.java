package local.openhack.lab;

import android.app.Activity;
import android.os.Bundle;
import android.graphics.Color;
import android.graphics.Typeface;
import android.text.InputType;
import android.text.Editable;
import android.text.TextWatcher;
import android.view.View;
import android.widget.*;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.util.ArrayList;
import java.util.Locale;
import org.json.JSONArray;
import org.json.JSONObject;

/** Offline test screen for the recovered scalar return values. */
public final class MainActivity extends Activity {
    private static final int INK = Color.rgb(17, 32, 45);
    private static final int MUTED = Color.rgb(79, 97, 113);
    private static final int ACCENT = Color.rgb(0, 110, 97);
    private LinearLayout detail;
    private JSONArray entries;
    private final ArrayList<Integer> shown = new ArrayList<>();

    private int dp(int n) { return Math.round(n * getResources().getDisplayMetrics().density); }

    private TextView label(LinearLayout parent, String text, int size, int color, boolean bold) {
        TextView view = new TextView(this);
        view.setText(text);
        view.setTextSize(size);
        view.setTextColor(color);
        view.setPadding(0, dp(7), 0, dp(7));
        if (bold) view.setTypeface(Typeface.DEFAULT_BOLD);
        parent.addView(view);
        return view;
    }

    private void display(final int index) {
        detail.removeAllViews();
        JSONObject row = entries.optJSONObject(index);
        label(detail, row.optString("path"), 13, MUTED, false);
        label(detail, row.optString("name"), 20, INK, true);
        TextView expression = label(detail, row.optString("expression"), 18, ACCENT, false);
        expression.setTypeface(Typeface.MONOSPACE);
        expression.setTextIsSelectable(true);
        boolean fieldRead = row.has("field");
        if (fieldRead) label(detail,
            "Modelo de leitura de campo. Informe um valor de teste para o campo. " +
            "Os dados e a estrutura do objeto original são desconhecidos.", 14, MUTED, false);
        final EditText[] inputs = new EditText[row.optInt("arity")];
        for (int i = 0; i < inputs.length; i++) {
            EditText field = new EditText(this);
            field.setInputType(InputType.TYPE_CLASS_NUMBER | InputType.TYPE_NUMBER_FLAG_SIGNED);
            String param = fieldRead ? ("u8".equals(row.optString("field")) ?
                "Campo de teste (8 bits inferiores)" : "Campo de teste (32 bits)") : "p" + i;
            field.setHint(param);
            field.setText("0");
            field.setSelectAllOnFocus(true);
            field.setContentDescription(param);
            field.setTextColor(INK);
            field.setSingleLine(true);
            label(detail, param, 13, MUTED, true);
            detail.addView(field);
            inputs[i] = field;
        }
        Button run = new Button(this);
        run.setText("Calcular retorno");
        run.setAllCaps(false);
        run.setTextColor(Color.WHITE);
        run.setBackgroundTintList(android.content.res.ColorStateList.valueOf(ACCENT));
        detail.addView(run);
        final TextView answer = label(detail, "", 24, INK, true);
        answer.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        run.setOnClickListener(v -> {
            int[] args = new int[inputs.length];
            for (int i = 0; i < inputs.length; i++) {
                try { args[i] = Integer.parseInt(inputs[i].getText().toString().trim()); }
                catch (NumberFormatException e) {
                    inputs[i].setError("Use um inteiro de 32 bits.");
                    answer.setText("");
                    return;
                }
            }
            answer.setText("Resultado  " + Recovered.invoke(index, args));
        });
        if (inputs.length == 0) run.performClick();
        label(detail, "Modelo de retorno inteiro de 32 bits. Confira com entradas conhecidas. " +
            "O app de origem e suas bibliotecas não são executados.", 13, MUTED, false);
    }

    @SuppressWarnings("deprecation")
    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        ScrollView root = new ScrollView(this);
        root.setBackgroundColor(Color.rgb(247, 250, 251));
        root.setOnApplyWindowInsetsListener((view, inset) -> {
            view.setPadding(inset.getSystemWindowInsetLeft(), inset.getSystemWindowInsetTop(),
                inset.getSystemWindowInsetRight(), inset.getSystemWindowInsetBottom());
            return inset;
        });
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(22), dp(24), dp(22), dp(28));
        root.addView(content);
        setContentView(root);
        label(content, "OPENHACK   /   MOBILE", 12, ACCENT, true);
        label(content, "Funções reconstruídas", 26, INK, true);
        try (InputStream input = getAssets().open("functions.json")) {
            ByteArrayOutputStream buffer = new ByteArrayOutputStream();
            byte[] chunk = new byte[4096];
            int n;
            while ((n = input.read(chunk)) != -1) buffer.write(chunk, 0, n);
            entries = new JSONArray(buffer.toString("UTF-8"));
            if (entries.length() != Recovered.COUNT) throw new IllegalStateException();
            EditText search = new EditText(this);
            search.setHint("Buscar função ou biblioteca");
            search.setSingleLine(true);
            search.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
            content.addView(search);
            Spinner choose = new Spinner(this);
            choose.setContentDescription("Selecionar função");
            ArrayAdapter<String> adapter = new ArrayAdapter<>(this,
                android.R.layout.simple_spinner_item, new ArrayList<String>());
            adapter.setDropDownViewResource(android.R.layout.simple_spinner_dropdown_item);
            choose.setAdapter(adapter);
            choose.setMinimumHeight(dp(52));
            content.addView(choose);
            detail = new LinearLayout(this);
            detail.setOrientation(LinearLayout.VERTICAL);
            content.addView(detail);
            choose.setOnItemSelectedListener(new AdapterView.OnItemSelectedListener() {
                public void onItemSelected(AdapterView<?> parent, View v, int position, long id) {
                    if (position >= 0 && position < shown.size()) display(shown.get(position));
                }
                public void onNothingSelected(AdapterView<?> parent) {}
            });
            search.addTextChangedListener(new TextWatcher() {
                public void beforeTextChanged(CharSequence s, int start, int count, int after) {}
                public void afterTextChanged(Editable s) {}
                public void onTextChanged(CharSequence s, int start, int before, int count) {
                    String query = s.toString().trim().toLowerCase(Locale.ROOT);
                    shown.clear();
                    adapter.setNotifyOnChange(false);
                    adapter.clear();
                    for (int i = 0; i < entries.length(); i++) {
                        JSONObject row = entries.optJSONObject(i);
                        String name = row.optString("name");
                        String haystack = name + " " + row.optString("path");
                        if (!haystack.toLowerCase(Locale.ROOT).contains(query)) continue;
                        shown.add(i);
                        adapter.add((i + 1) + "   " + name);
                    }
                    adapter.notifyDataSetChanged();
                    detail.removeAllViews();
                    if (shown.isEmpty()) label(detail, "Nenhum resultado.", 15, MUTED, false);
                    else { choose.setSelection(0); display(shown.get(0)); }
                }
            });
            search.setText("");
            search.clearFocus();
        } catch (Exception e) {
            label(content, "Não foi possível ler o catálogo de funções.", 15, INK, false);
        }
    }
}
