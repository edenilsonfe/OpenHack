// All executable templates are trusted constants. Only the data file varies.
import type { AppModel } from "../../shared/mobile/reconstruction";
import flutterMain from "../../../mobile/portable/main.dart" with { type: "text" };
import flutterRules from "../../../mobile/portable/operation.dart" with { type: "text" };
import mauiApp from "../../../mobile/portable/App.cs" with { type: "text" };
import mauiRules from "../../../mobile/portable/Calculations.cs" with { type: "text" };
import nativeApp from "../../../mobile/portable/App.jsx.txt" with { type: "text" };

// Shared by the portable web UI and exported reference checks. Its inputs
// have already passed the same strict schema as the Android model.
export const scalarJS = `function compute(o,x) {
  if (!Number.isFinite(x) || Math.abs(x)>1e9) return "Invalid input";
  if (o.kind==="absolute") return String(Math.abs(x));
  if (o.kind==="clamp") return String(Math.min(o.max,Math.max(o.min,x)));
  if (o.kind==="affine") return x*o.scale+o.offset;
  if (o.kind==="range") return String(x>=o.min&&x<=o.max);
  if (o.kind==="format") return x.toFixed(o.digits)+o.suffix;
  if (o.kind!=="i32" || !Number.isInteger(x)) return "Invalid input";
  const values=[];
  for (const token of o.tokens) {
    if (typeof token==="number") values.push(token);
    else if (token==="p0") values.push(x);
    else {
      const b=values.pop(),a=values.pop();
      values.push(token==="mul"?Math.imul(a,b):(token==="add"?a+b:a-b)|0);
    }
  }
  return String(values[0]);
}`;

export function web(model: AppModel) {
  const payload = Buffer.from(JSON.stringify(model)).toString("base64");
  return { "index.html": `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'">
<title>Recovered application</title><style>
body{font:16px/1.5 system-ui;color:#162e2c;background:#eef4f3;margin:0}main{max-width:540px;margin:auto;padding:20px;min-height:100vh;background:white}
button,input,select{font:inherit;padding:.45em .7em;border-radius:8px;margin:.3em;border:1px solid #bacfc8}button{color:#07584d;background:#e6f4f0}button:enabled{cursor:pointer}button:disabled,small{opacity:.6}img{max-width:120px}
</style></head><body><main></main><script>
"use strict";
${scalarJS}
const app=JSON.parse(new TextDecoder().decode(Uint8Array.from(atob("${payload}"),x=>x.charCodeAt(0))));
const root=document.querySelector("main");
function add(tag,label,container=root){const el=document.createElement(tag);if(label)el.textContent=label;container.append(el);return el}
function show(screen){
  root.replaceChildren();
  const menu=add("select");menu.setAttribute("aria-label","Screens");
  app.screens.forEach((s,i)=>{const o=add("option",s.title,menu);o.value=i;o.selected=s===screen});menu.onchange=()=>show(app.screens[menu.selectedIndex]);
  add("h1",screen.title);add("small","Independent preview · unresolved controls disabled");
  const nodes=[],fields=[],outputs=[];
  for(const [i,w] of screen.controls.entries()){
    const row=add("div","",nodes[w.parent]||root);nodes.push(row);row.style.paddingLeft=w.depth?"8px":"0";
    if(w.folded)continue;
    const title=w.display||w.text||w.name;
    if(w.type==="input"){fields[i]=add("input","",row);fields[i].placeholder=title}
    else if(w.type==="toggle"){add("input","",row).type="checkbox";add("span",w.text||w.name,row)}
    else if(w.type==="button"){
      const btn=add("button",title,row),act=screen.actions?.find(a=>a.button===i);
      if(w.navigate)btn.onclick=()=>show(app.screens.find(s=>s.id===w.navigate));
      else if(act){
        if(act.output===undefined)outputs[i]=add("output","Waiting for input",row);
        btn.onclick=()=>{
          const value=fields[act.input].value.trim().replace(",",".");
          const rule=app.rules.find(r=>r.id===act.operation);
          outputs[act.output??i].textContent=value?String(compute(rule.operation,Number(value))):"Invalid input";
        };
      }else btn.disabled=true;
    }
    else if(w.image&&app.images[w.image]){add("img","",row).src="data:image/png;base64,"+app.images[w.image]}
    else if(w.type!=="container"){
      const op=app.rules.find(r=>r.id===w.rule);
      const val=op&&w.sample!==undefined?String(compute(op.operation,w.sample)):title;
      const text=outputs[i]=add("p",val,row);if(w.color)text.style.color=w.color;if(w.size)text.style.fontSize=w.size+"px"
    }
  }
  for(const route of screen.routes)if(!screen.controls.some(w=>w.navigate===route.to&&w.display===route.label))
    add("button",route.label).onclick=()=>show(app.screens.find(s=>s.id===route.to));
  for (const r of app.rules) {
    add("h3",r.title);const input=add("input");input.type="number";const out=add("output");
    input.oninput=()=>{out.textContent=String(compute(r.operation,input.valueAsNumber))}
  }
  if(app.simulation){add("h3","Simulated readings");const n=add("input");n.type="number";n.placeholder="Temperature in °C";const out=add("p");n.oninput=()=>{const x=n.valueAsNumber;out.textContent=x>=-273.15&&x<=10000?(x*1.8+32).toFixed(1)+" °F":"Invalid temperature"}}
}
show(app.screens[0]);
</script></body></html>` };
}

export function flutter(model:AppModel) {
  return {
    "pubspec.yaml":`name: recovered_app
description: Independent local preview
publish_to: none
version: 1.0.0+1
environment:
  sdk: ">=3.3.0 <4.0.0"
dependencies:
  flutter:
    sdk: flutter
dev_dependencies:
  flutter_test:
    sdk: flutter
flutter:
  uses-material-design: true
  assets:
    - assets/application.json
`,
    "assets/application.json": JSON.stringify(model),
    "lib/main.dart": flutterMain,
    "lib/operation.dart": flutterRules,
  };
}

export function reactNative(model:AppModel) {
  return {
    "package.json": JSON.stringify({name:"recovered-app",private:true,version:"1.0.0",main:"expo/AppEntry.js",
      dependencies:{expo:"54.0.0",react:"19.1.0","react-native":"0.81.4"}},null,2),
    "application.json":JSON.stringify(model),
    "app.json":JSON.stringify({expo:{name:"Recovered App",slug:"recovered-app",android:{package:"local.openhack.recovered.reactnative"}}}),
    "App.js":nativeApp,
    "operations.js":"export "+scalarJS+"\n",
  };
}

export function maui(model: AppModel) {
  return {
    "Recovered.csproj":`<Project Sdk="Microsoft.NET.Sdk">
  <PropertyGroup>
    <TargetFramework>net10.0-android</TargetFramework><OutputType>Exe</OutputType>
    <UseMaui>true</UseMaui><SingleProject>true</SingleProject><ImplicitUsings>enable</ImplicitUsings>
    <ApplicationTitle>Recovered App</ApplicationTitle><ApplicationId>local.openhack.recovered.maui</ApplicationId>
    <SupportedOSPlatformVersion>24.0</SupportedOSPlatformVersion>
  </PropertyGroup>
  <ItemGroup>
    <PackageReference Include="Microsoft.Maui.Controls" Version="$(MauiVersion)" />
    <EmbeddedResource Include="application.json" LogicalName="application.json" />
  </ItemGroup>
</Project>`,
    "application.json":JSON.stringify(model),
    "Platforms/Android/AndroidManifest.xml":'<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application android:allowBackup="false" android:label="Recovered App" /></manifest>',
    "Platforms/Android/MainActivity.cs":`using Android.App;
using Android.Runtime;
namespace Recovered;
[Activity(Theme = "@style/Maui.MainTheme", MainLauncher = true, Exported = true)]
public class MainActivity : MauiAppCompatActivity {}
[Application]
public class MainApplication(IntPtr handle, JniHandleOwnership ownership) : MauiApplication(handle, ownership) {
    protected override MauiApp CreateMauiApp() => MauiApp.CreateBuilder().UseMauiApp<App>().Build();
}`,
    "App.cs": mauiApp,
    "Calculations.cs": mauiRules,
  };
}
