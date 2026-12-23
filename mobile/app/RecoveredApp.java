package local.openhack.recovered;

import android.app.Activity;
import android.content.SharedPreferences;
import android.graphics.*;
import android.graphics.drawable.BitmapDrawable;
import android.graphics.drawable.GradientDrawable;
import android.text.*;
import android.util.Base64;
import android.view.*;
import android.widget.*;
import org.json.*;
import java.io.*;
import java.math.*;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.Locale;

// Only the bounded application.json projection is read. No WebView, script,
// reflection, dynamically loaded code, external intents or network transport.
public final class RecoveredApp {
    public interface Navigation { void navigate(int route); }
    public static final int MENU=-1, RULES=-2, DEMO=-3, REPORT=-4;
    private static final int INK=0xff162e2c, TEAL=0xff07584d, MUTED=0xff4c6562;
    private final Activity host;
    private final JSONObject data;
    private final JSONArray screens;
    private final ArrayDeque<Integer> stack=new ArrayDeque<>();
    private final ArrayList<Double> history=new ArrayList<>();
    private final SharedPreferences preferences;
    private int current=0;
    private final MeasurementSource readings=new MeasurementSource.Simulation();

    public RecoveredApp(Activity host) {
        this.host=host;
        try (InputStream input=host.getAssets().open("application.json");
             ByteArrayOutputStream bytes=new ByteArrayOutputStream()) {
            byte[] buf=new byte[8192];
            int n;
            while((n=input.read(buf))>0) {
                if(bytes.size()+n>5*1024*1024)throw new IOException();
                bytes.write(buf,0,n);
            }
            data=new JSONObject(bytes.toString("UTF-8"));
            screens=data.getJSONArray("screens");
            preferences=host.getSharedPreferences("readings",0);
            if(data.optBoolean("persistence")) {
                JSONArray saved=new JSONArray(preferences.getString("values","[]"));
                for(int i=0;i<Math.min(saved.length(),50);i++) history.add(saved.getDouble(i));
            }
        } catch(Exception e) { throw new IllegalStateException("Invalid local project data."); }
    }
    public void go(int route,Navigation target) {
        if(current==route) return;
        if(route==0) stack.clear();
        else {
            if(stack.size()>64)stack.removeLast();
            stack.push(current);
        }
        current=route;
        target.navigate(route);
    }
    public void back(Navigation target) {
        current=stack.isEmpty()?0:stack.pop();
        target.navigate(current);
    }
    public boolean simulation(){return data.optBoolean("simulation");}
    public boolean hasRules(){return data.optJSONArray("rules").length()>0;}
    public String title(int route) {
        if(route==MENU) return "Screens";
        if(route==DEMO) return "Simulated readings";
        if(route==REPORT) return "Local report";
        if(route==RULES) return "Value transformations";
        return screens.optJSONObject(route).optString("title");
    }
    public int dp(int value) {return Math.round(value*host.getResources().getDisplayMetrics().density);}
    public LinearLayout column() {
        LinearLayout l=new LinearLayout(host);
        l.setOrientation(LinearLayout.VERTICAL);
        return l;
    }
    public TextView label(LinearLayout parent,String text,int size) {
        TextView v=new TextView(host);
        v.setText(text);
        v.setTextSize(size);
        v.setTextColor(size>14?INK:MUTED);
        v.setPadding(0,dp(5),0,dp(5));
        parent.addView(v);
        return v;
    }
    public Button button(LinearLayout parent,String text,View.OnClickListener action) {
        Button b=new Button(host);
        b.setAllCaps(false);
        b.setText(text);
        b.setTextSize(15);
        b.setTextColor(action==null?MUTED:TEAL);
        GradientDrawable bg=new GradientDrawable();
        bg.setColor(action==null?0xfff1f3f4:0xffe6f4f0);
        bg.setCornerRadius(dp(10));
        bg.setStroke(dp(1),action==null?0xffe0e5e7:0xffc7e4dc);
        b.setBackground(bg);
        b.setStateListAnimator(null);
        b.setPadding(dp(10),dp(10),dp(10),dp(10));
        b.setMinHeight(dp(44));
        b.setOnClickListener(action);
        b.setEnabled(action!=null);
        LinearLayout.LayoutParams params=new LinearLayout.LayoutParams(parent.getOrientation()==LinearLayout.HORIZONTAL?-2:-1,-2);
        params.setMargins(dp(3),dp(4),dp(3),dp(4));
        parent.addView(b,params);
        return b;
    }
    private EditText input(LinearLayout parent,String hint,boolean numeric) {
        EditText v=new EditText(host);
        v.setHint(hint);
        v.setContentDescription(hint);
        v.setSingleLine();
        if(numeric)v.setInputType(InputType.TYPE_CLASS_NUMBER|InputType.TYPE_NUMBER_FLAG_DECIMAL|InputType.TYPE_NUMBER_FLAG_SIGNED);
        parent.addView(v);
        return v;
    }
    public View render(int route,Navigation target) {
        ScrollView scroll=new ScrollView(host);
        LinearLayout body=column();
        body.setPadding(dp(18),0,dp(18),dp(40));
        scroll.addView(body);
        if(route==MENU) menu(body,target);
        else if(route==RULES) rules(body);
        else if(route==DEMO) demo(body,target);
        else if(route==REPORT) report(body);
        else screen(body,screens.optJSONObject(route),target);
        return scroll;
    }
    private void menu(LinearLayout body,Navigation target) {
        label(body,"Project navigation · "+screens.length()+" selected",14);
        EditText filter=input(body,"Find a screen",false);
        LinearLayout list=column(); body.addView(list);
        for(int i=0;i<screens.length();i++) {
            final int page=i;
            button(list,title(i),v->go(page,target));
        }
        filterValues(filter,list);
    }
    private void filterValues(EditText filter, LinearLayout list) {
        filter.addTextChangedListener(new TextWatcher(){
            public void beforeTextChanged(CharSequence c,int s,int n,int a){}
            public void onTextChanged(CharSequence c,int s,int b,int n){}
            public void afterTextChanged(Editable e){
                String q=e.toString().toLowerCase(Locale.ROOT);
                for(int i=0;i<list.getChildCount();i++)
                    list.getChildAt(i).setVisibility(((TextView)list.getChildAt(i)).getText().toString().toLowerCase(Locale.ROOT).contains(q)?View.VISIBLE:View.GONE);
            }
        });
    }
    private Button route(LinearLayout parent,String destination,String text,Navigation target) {
        for(int j=0;j<screens.length();j++) {
            if(!screens.optJSONObject(j).optString("id").equals(destination))continue;
            final int page=j;
            return button(parent,text+"  ›",v->go(page,target));
        }
        return button(parent,text,null);
    }
    private Bitmap picture(JSONObject w) {
        String value=data.optJSONObject("images").optString(w.optString("image"),"");
        if(value.isEmpty())return null;
        byte[] raw=Base64.decode(value,Base64.DEFAULT);
        return BitmapFactory.decodeByteArray(raw,0,raw.length);
    }
    private void screen(LinearLayout body,JSONObject screen,Navigation target) {
        JSONArray controls=screen.optJSONArray("controls"),links=screen.optJSONArray("routes");
        label(body,controls.length()==0?"Layout unavailable · reference required":
            "Independent preview · unresolved actions disabled",13);
        for(int i=0;i<links.length();i++) {
            JSONObject link=links.optJSONObject(i);
            boolean bound=false;
            for(int j=0;j<controls.length();j++) {
                JSONObject w=controls.optJSONObject(j);
                bound|=w.optString("navigate").equals(link.optString("to")) && w.optString("display").equals(link.optString("label"));
            }
            if(!bound)route(body,link.optString("to"),link.optString("label"),target);
        }
        ArrayList<LinearLayout> parents=new ArrayList<>();
        HashMap<Integer,LinearLayout> rows=new HashMap<>();
        TextView[] editable=new TextView[controls.length()];
        for(int i=0;i<controls.length();i++) {
            JSONObject w=controls.optJSONObject(i);
            int p=w.optInt("parent",-1);
            LinearLayout parent=p>=0&&p<i?parents.get(p):body;
            if(w.optBoolean("folded")){parents.add(parent);continue;}
            String name=w.optString("name"),caption=w.optString("display",w.optString("text",name));
            String kind=w.optString("type");
            double sample=w.optDouble("sample",Double.NaN);
            boolean measured=!Double.isNaN(sample);
            LinearLayout group=parent;
            switch(kind) {
                case "container":
                    if(w.optInt("depth")<6) {
                        group=column(); group.setPadding(dp(5),dp(2),dp(5),dp(2));
                        group.setOrientation(w.optString("direction").equals("row")?LinearLayout.HORIZONTAL:LinearLayout.VERTICAL);
                        parent.addView(group);
                    }
                    break;
                case "button":
                    boolean grid=p>=0 && controls.optJSONObject(p).optInt("columns")==2;
                    if(grid) {
                        LinearLayout row=rows.get(p);
                        if(row==null||row.getChildCount()>=2) {
                            row=column();row.setOrientation(LinearLayout.HORIZONTAL);
                            parent.addView(row);rows.put(p,row);
                        }
                        parent=row;
                    }
                    Button action=w.has("navigate")?route(parent,w.optString("navigate"),caption,target):button(parent,caption,null);
                    editable[i]=action;
                    Bitmap icon=picture(w);
                    if(icon!=null) {
                        BitmapDrawable d=new BitmapDrawable(host.getResources(),icon);
                        d.setBounds(0,0,dp(32),dp(32));
                        action.setCompoundDrawables(null,d,null,null);
                        action.setCompoundDrawablePadding(dp(5));
                    }
                    if(parent.getOrientation()==LinearLayout.HORIZONTAL) {
                        LinearLayout.LayoutParams params=(LinearLayout.LayoutParams)action.getLayoutParams();
                        params.width=0;params.weight=1;
                        if(grid)action.setMinHeight(dp(72));
                    }
                    break;
                case "input": editable[i]=input(parent,caption,false);break;
                case "toggle":
                    CheckBox box=new CheckBox(host);box.setText(caption);parent.addView(box);break;
                case "image":
                    Bitmap image=picture(w);
                    if(image!=null) {
                        ImageView picture=new ImageView(host);
                        picture.setImageBitmap(image);
                        picture.setContentDescription(caption);parent.addView(picture,-1,dp(88));
                    } else label(parent,"Image unavailable",13);
                    break;
                case "chart":
                    label(parent,caption,16);
                    if(measured || simulation())parent.addView(new Plot(measured?new double[]{sample}:series()),-1,dp(112));
                    if(!measured && simulation())button(parent,"Open simulated readings",v->go(DEMO,target));
                    break;
                case "progress":
                    ProgressBar bar=new ProgressBar(host,null,android.R.attr.progressBarStyleHorizontal);
                    bar.setProgress(measured?(int)sample:0);bar.setContentDescription(caption);
                    parent.addView(bar,-1,dp(24));break;
                case "list":
                    label(parent,caption,16);
                    if(simulation())button(parent,"View simulated data",v->go(DEMO,target));
                    break;
                case "text":
                    if(measured && w.has("binding")) {
                        caption=number(sample);
                        JSONArray ops=data.optJSONArray("rules");
                        for(int j=0;j<ops.length();j++){
                            JSONObject rule=ops.optJSONObject(j);
                            if(rule.optString("id").equals(w.optString("rule"))){
                                caption=apply(rule.optJSONObject("operation"),sample);break;
                            }
                        }
                    }
                    TextView text=label(parent,caption,w.optInt("size",16));
                    editable[i]=text;
                    if(w.has("color"))text.setTextColor(Color.parseColor(w.optString("color")));
                    break;
                default: label(parent,caption+" · approximate",13);
            }
            parents.add(group);
        }
        bindCalculations(screen,body,editable);
        if (simulation() && screen.has("panel")) {
            LinearLayout panel=column();
            panel.setPadding(dp(12),dp(8),dp(12),dp(10));
            panel.setBackgroundColor(0xffeff8f6);
            body.addView(panel);
            switch(screen.optString("panel")) {
                case "readings": demo(panel,target);break;
                case "history": report(panel);break;
                case "latest":
                    label(panel,"Simulated service · latest sample",15);
                    label(panel,history.isEmpty()?"No saved values":reading(history.get(history.size()-1)),19);
                    sampleOutput(panel);
                    button(panel,"Open simulated readings",v->go(DEMO,target));
                    break;
                case "chart":
                    label(panel,history.isEmpty()?"Simulated service · illustrative series":"Simulated service · history",15);
                    sampleOutput(panel);
                    panel.addView(new Plot(series()),-1,dp(168));
                    button(panel,"History and report",v->go(REPORT,target));
                    break;
            }
        }
    }
    private void bindCalculations(JSONObject screen,LinearLayout body,TextView[] widgets) {
        JSONArray actions=screen.optJSONArray("actions");
        if(actions==null || actions.length()==0)return;
        label(body,"Calculations linked in this local project",13);
        for(int i=0;i<actions.length();i++) {
            JSONObject spec=actions.optJSONObject(i);
            int field=spec.optInt("input"),trigger=spec.optInt("button");
            EditText input=(EditText)widgets[field];
            Button button=(Button)widgets[trigger];
            input.setInputType(InputType.TYPE_CLASS_NUMBER|InputType.TYPE_NUMBER_FLAG_SIGNED|InputType.TYPE_NUMBER_FLAG_DECIMAL);
            input.setContentDescription("Calculation input "+(field+1));
            button.setContentDescription(button.getText()+" · Calculate "+(trigger+1));
            TextView output=spec.has("output")?widgets[spec.optInt("output")]:label(body,"Waiting for input",18);
            JSONArray rules=data.optJSONArray("rules");
            for(int j=0;j<rules.length();j++) {
                JSONObject rule=rules.optJSONObject(j);
                if(!rule.optString("id").equals(spec.optString("operation")))continue;
                button.setEnabled(true);
                button.setTextColor(TEAL);
                button.setOnClickListener(v->{
                    try {output.setText(apply(rule.optJSONObject("operation"),read(input,-1e9,1e9)));}
                    catch(IllegalArgumentException ex){output.setText("Invalid value");}
                    output.setContentDescription("Calculation result "+(trigger+1)+" · "+output.getText());
                    output.requestRectangleOnScreen(new Rect(0,0,output.getWidth(),output.getHeight()));
                });
                break;
            }
        }
    }

    private static String number(double value) {
        return BigDecimal.valueOf(value).stripTrailingZeros().toPlainString();
    }
    // The builder accepts only one argument and a validated 31-token stack.
    // Java int arithmetic preserves the signed 32-bit projection on overflow.
    private static String integerRule(JSONArray tokens,double input) {
        if (input != (int)input || tokens == null || tokens.length()>31) throw new IllegalArgumentException();
        int[] stack=new int[31];
        int count=0;
        for(int i=0;i<tokens.length();i++) {
            Object token=tokens.opt(i);
            if (token instanceof Number) stack[count++]=((Number)token).intValue();
            else if ("p0".equals(token)) stack[count++]=(int)input;
            else {
                if (count < 2) throw new IllegalArgumentException();
                int rhs=stack[--count];
                if ("add".equals(token)) stack[count-1]+=rhs;
                else if ("sub".equals(token)) stack[count-1]-=rhs;
                else if ("mul".equals(token)) stack[count-1]*=rhs;
                else throw new IllegalArgumentException();
            }
        }
        if (count!=1) throw new IllegalArgumentException();
        return Integer.toString(stack[0]);
    }
    private static String apply(JSONObject op,double x) {
        switch(op.optString("kind")) {
            case "absolute": return number(Math.abs(x));
            case "clamp": return number(Math.min(op.optDouble("max"),Math.max(op.optDouble("min"),x)));
            case "i32": return integerRule(op.optJSONArray("tokens"),x);
            case "affine": return number(x*op.optDouble("scale")+op.optDouble("offset"));
            case "format":
                // Round the exact input double like the dashboard's toFixed.
                // Decimal conversion through String.format can change ties.
                return (x<0?"-":"")+new BigDecimal(Math.abs(x)).setScale(op.optInt("digits"),RoundingMode.HALF_UP)
                    .toPlainString()+op.optString("suffix");
            case "range": return Boolean.toString(x>=op.optDouble("min") && x<=op.optDouble("max"));
            default: throw new IllegalArgumentException();
        }
    }
    private static double read(EditText input,double min,double max) {
        double x=Double.parseDouble(input.getText().toString().trim().replace(',','.'));
        if(!Double.isFinite(x) || x<min || x>max)throw new IllegalArgumentException();
        return x;
    }
    private void rules(LinearLayout body) {
        label(body,"Selected rules from the project · validate against known results",14);
        JSONArray ops=data.optJSONArray("rules");
        for(int i=0;i<ops.length();i++) {
            JSONObject r=ops.optJSONObject(i);
            label(body,r.optString("title"),18);
            EditText field=input(body,"Input value",true);
            TextView result=label(body,"Waiting for input",16);
            button(body,"Calculate",v->{
                try {result.setText(apply(r.optJSONObject("operation"),read(field,-1e9,1e9)));}
                catch(IllegalArgumentException ex){result.setText("Invalid value");}
                result.setContentDescription("Rule result · "+result.getText());
            });
        }
    }
    private static String reading(double c){
        return MeasurementSource.describe(c);
    }
    private double[] series(){
        if(history.isEmpty())return new double[]{20,24,22,29,25,32,28};
        double[] points=new double[history.size()];
        for(int i=0;i<points.length;i++)points[i]=history.get(i);
        return points;
    }
    private void updateSampleOutput(TextView result) {
        if(result==null)return;
        JSONArray rules=data.optJSONArray("rules");
        for(int i=0;i<rules.length();i++) {
            JSONObject rule=rules.optJSONObject(i);
            if(!rule.optString("id").equals(data.optString("sampleRule")))continue;
            String value="Waiting for sample";
            String name=rule.optString("title");
            if(!history.isEmpty()) {
                double x=history.get(history.size()-1);
                name+="("+number(x)+")";
                try { value=apply(rule.optJSONObject("operation"),x); }
                catch(IllegalArgumentException ex) { value="Whole numbers only"; }
            }
            result.setText("Last sample · "+name+" → "+value+" · manual link");
            result.setContentDescription("Sample result · "+value);
            return;
        }
    }
    private TextView sampleOutput(LinearLayout parent) {
        if(!data.has("sampleRule"))return null;
        TextView result=label(parent,"",16);
        updateSampleOutput(result);
        return result;
    }
    private void demo(LinearLayout body,Navigation target) {
        label(body,"Simulated service · no connected equipment",14);
        CheckBox state=new CheckBox(host);state.setText("Simulated connection");state.setChecked(readings.isConnected());
        body.addView(state);
        TextView value=label(body,readings.isConnected()?"Waiting for sample":"Disconnected",20);
        TextView result=sampleOutput(body);
        EditText field=input(body,"Temperature in °C",true);
        field.setText("25");
        Plot plot=new Plot(series());
        TextView count=label(body,history.isEmpty()?"Illustrative series":"Samples · "+history.size(),13);
        body.addView(plot,-1,dp(145));
        state.setOnCheckedChangeListener((v,yes)->{readings.setConnected(yes);value.setText(yes?"Waiting for sample":"Disconnected");});
        button(body,"Add sample",v->{
            if(!readings.isConnected()){value.setText("Disconnected");return;}
            try {
                double x=readings.sample(read(field,-273.15,10000));
                value.setText(reading(x));
                if(history.size()>=50)history.remove(0);
                history.add(x);
                updateSampleOutput(result);
                plot.points=series();plot.invalidate();
                count.setText("Samples · "+history.size());
                persist();
            } catch(IllegalArgumentException ex){value.setText("Invalid temperature");}
        });
        button(body,"History and report",v->go(REPORT,target));
        label(body,data.optBoolean("persistence")?"Stored only in this test app":"Cleared when this session ends",13);
    }
    private void persist(){
        if(data.optBoolean("persistence"))preferences.edit().putString("values",new JSONArray(history).toString()).apply();
    }
    private void report(LinearLayout body){
        label(body,"Simulation · "+history.size()+" samples",14);
        if(history.isEmpty()){label(body,"No saved values",16);return;}
        double sum=0;
        for(double x:history)sum+=x;
        label(body,"Mean · "+reading(sum/history.size()),18);
        sampleOutput(body);
        body.addView(new Plot(series()),-1,dp(130));
        EditText search=input(body,"Find a sample",false);
        LinearLayout list=column();body.addView(list);
        for(int i=history.size()-1;i>=0;i--) {
            final int n=i;
            button(list,"Sample "+(i+1)+" · "+reading(history.get(i)),v->new android.app.AlertDialog.Builder(host)
                .setTitle("Sample "+(n+1))
                .setMessage("Simulated service\n"+reading(history.get(n))+"\nConversion · °C × 1.8 + 32")
                .setPositiveButton("Close",null).show());
        }
        filterValues(search,list);
        button(body,"Clear history",v->{ history.clear();persist();body.removeAllViews();report(body); });
    }
    final class Plot extends View {
        double[] points;
        final Paint paint=new Paint(Paint.ANTI_ALIAS_FLAG);
        Plot(double[] points){super(host);this.points=points;setContentDescription("Reading chart");}
        @Override protected void onDraw(Canvas canvas){
            super.onDraw(canvas);
            canvas.drawColor(0xffeff8f6);
            float pad=dp(12),width=Math.max(1,getWidth()-2*pad),height=Math.max(1,getHeight()-2*pad);
            paint.setColor(0xffd0e6e2);paint.setStrokeWidth(dp(1));
            for(int i=0;i<5;i++)canvas.drawLine(pad,pad+i*height/4,pad+width,pad+i*height/4,paint);
            double min=points[0],max=min;
            for(double x:points){min=Math.min(x,min);max=Math.max(x,max);}
            float px=0,py=0;
            paint.setColor(TEAL);paint.setStrokeWidth(dp(2));
            for(int i=0;i<points.length;i++){
                float x=pad+width*(points.length==1?0.5f:(float)i/(points.length-1));
                float y=pad+height*(max==min?0.5f:(float)((max-points[i])/(max-min)));
                if(i>0)canvas.drawLine(px,py,x,y,paint);
                canvas.drawCircle(x,y,dp(3),paint);px=x;py=y;
            }
        }
    }
}
