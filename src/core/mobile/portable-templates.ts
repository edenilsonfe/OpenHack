// All executable templates are trusted constants. Only the data file varies.
import { createHash } from "node:crypto";
import type { AppModel } from "../../shared/mobile/reconstruction";
import webShell from "../../../mobile/portable/index.html.txt" with { type: "text" };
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
  // Normalize checkouts on Windows before hashing. The hash covers exactly
  // the trusted executable script, independent of the selected project.
  const shell = webShell.replaceAll("\r\n","\n").replace("__COMPUTE__", () => scalarJS);
  const script = shell.match(/<script>([\s\S]*?)<\/script>/)?.[1];
  if (!script) throw new Error("Missing local web runtime.");
  const hash = createHash("sha256").update(script).digest("base64");
  return { "index.html": shell.replace("__SCRIPT_HASH__",hash).replace("__MODEL__",payload) };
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
