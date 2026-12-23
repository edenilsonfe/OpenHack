plugins {
    id("com.android.application") version "9.3.1"
    id("org.jetbrains.kotlin.plugin.compose") version "2.3.20" apply false
}

val sample = providers.gradleProperty("sample").orElse("kotlin").get()
require(sample in listOf("java", "kotlin", "compose", "native"))
if (sample == "compose") apply(plugin = "org.jetbrains.kotlin.plugin.compose")

android {
    namespace = "local.openhack.bench"
    compileSdk = 36
    defaultConfig {
        applicationId = "local.openhack.bench.$sample"
        minSdk = 24
        targetSdk = 36
        versionCode = 1
        versionName = "1.0"
    }
    sourceSets.getByName("main") {
        manifest.srcFile("AndroidManifest.xml")
        if (sample == "kotlin" || sample == "compose") {
            kotlin.srcDir("../android-$sample")
        } else {
            java.srcDir("../android-java")
        }
        if (sample == "native") jniLibs.srcDir("jniLibs")
    }
    buildFeatures { compose = sample == "compose" }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
}

if (sample == "compose") {
    dependencies {
        implementation("androidx.activity:activity-compose:1.10.1")
        implementation("androidx.compose.ui:ui:1.8.3")
        implementation("androidx.compose.material3:material3:1.3.2")
    }
}
