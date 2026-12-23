import manifest from "../../../mobile/app/AndroidManifest.xml" with {type:"text"};
import renderer from "../../../mobile/app/RecoveredApp.java" with {type:"text"};
import measurements from "../../../mobile/app/MeasurementSource.java" with {type:"text"};
import java from "../../../mobile/app/MainActivity.java" with {type:"text"};
import compose from "../../../mobile/app/MainActivity.kt" with {type:"text"};
import { sha } from "./application-graph";

const lf=(value:unknown)=>String(value).replaceAll("\r\n","\n");
const prefix="app/src/main/java/local/openhack/recovered/";
export function templateHash(useCompose:boolean) {
  return sha([renderer, measurements, useCompose?compose:java, manifest].map(lf).join("\n"));
}
export function template(useCompose:boolean,applicationId?:string):Record<string,string> {
  const target=useCompose?"compose":"java";
  if(applicationId && !/^local\.openhack\.recovered\.p[0-9a-f]{20}$/.test(applicationId)) throw new Error("Invalid application identity.");
  return {
    "settings.gradle.kts":`pluginManagement { repositories { google(); mavenCentral(); gradlePluginPortal() } }
dependencyResolutionManagement { repositoriesMode.set(RepositoriesMode.FAIL_ON_PROJECT_REPOS); repositories { google(); mavenCentral() } }
rootProject.name = "LocalRecovery"
include(":app")
`,
    "gradle.properties":"android.useAndroidX=true\norg.gradle.jvmargs=-Xmx2800m -Dfile.encoding=UTF-8\n",
    "build.gradle.kts":`plugins {
    id("com.android.application") version "9.3.1" apply false
    ${useCompose?'id("org.jetbrains.kotlin.plugin.compose") version "2.3.20" apply false':""}
}
`,
    "app/build.gradle.kts":`plugins {
    id("com.android.application")
    ${useCompose?'id("org.jetbrains.kotlin.plugin.compose")':""}
}
android {
    namespace = "local.openhack.recovered"
    compileSdk = 36
    defaultConfig {
        applicationId = "${applicationId??"local.openhack.recovered."+target}"
        minSdk = 24
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    ${useCompose?"buildFeatures { compose = true }":""}
}
${useCompose?`dependencies {
    implementation("androidx.activity:activity-compose:1.10.1")
    implementation("androidx.compose.ui:ui:1.8.3")
    implementation("androidx.compose.material3:material3:1.3.2")
}`:""}
`,
    "app/src/main/AndroidManifest.xml":lf(manifest),
    [prefix+"RecoveredApp.java"]:lf(renderer),
    [prefix+"MeasurementSource.java"]:lf(measurements),
    [prefix+(useCompose?"MainActivity.kt":"MainActivity.java")]:lf(useCompose?compose:java),
  };
}
