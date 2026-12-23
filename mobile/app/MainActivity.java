package local.openhack.recovered;

import android.app.Activity;
import android.os.Bundle;
import android.widget.LinearLayout;
import android.widget.TextView;

public final class MainActivity extends Activity {
    private RecoveredApp app;
    private int current;
    @Override public void onCreate(Bundle bundle) {
        super.onCreate(bundle);
        app = new RecoveredApp(this);
        show(0);
    }
    private void show(int route) {
        current = route;
        LinearLayout root = app.column();
        LinearLayout bar = new LinearLayout(this);
        bar.setBackgroundColor(0xffe6f4f0);
        if (route!=0) app.button(bar,"Back",v->app.back(this::show));
        app.button(bar,"Screens",v->app.go(RecoveredApp.MENU,this::show));
        if (app.hasRules()) app.button(bar,"Rules",v->app.go(RecoveredApp.RULES,this::show));
        if (app.simulation()) app.button(bar,"Simulation",v->app.go(RecoveredApp.DEMO,this::show));
        android.widget.HorizontalScrollView actions=new android.widget.HorizontalScrollView(this);
        actions.addView(bar);
        root.addView(actions);
        TextView title = app.label(root,app.title(route),22);
        title.setPadding(app.dp(16),app.dp(12),app.dp(16),0);
        root.addView(app.render(route,this::show),new LinearLayout.LayoutParams(-1,0,1));
        setContentView(root);
    }
    @Override public void onBackPressed() {
        if (current==0) super.onBackPressed(); else app.back(this::show);
    }
}
