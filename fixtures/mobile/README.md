# Mobile recovery benchmark

These are local teaching examples. The common task is to navigate from Home through Menu, Readings, Details and Chart to Report and back to Home. The examples include a sample list and search, invalid-input handling, a Celsius conversion, a chart and local history. See [reference.json](reference.json) for independent expectations. The small Readings.kt and readings.dart inputs separately exercise percentage formatting and a nontrivial child tree.

## Inputs

| Sample | Input to inspect | What this measures |
| --- | --- | --- |
| java | Android Activity classes | Java DEX, calls and construction |
| kotlin | Equivalent Kotlin Activities plus a separate reading panel | Java from Kotlin DEX, formatting and nested controls |
| compose | Six ComponentActivity classes | Inlined composables, button lambdas and gaps |
| maui | Bench.dll compiled with Microsoft.Maui.Controls.Core | CIL, C# decompilation, ContentPage, Clicked and PushAsync |
| flutter | Debug APK with a local Kernel source section | Inline Material widgets, state classes and transitions |
| react-native | JSX asset | Literal screen declarations, hooks, controls and events |
| hybrid | Local HTML documents with CSS and JS | Static DOM structure and relative links |
| native | Java UI with an additional NDK library | Ghidra direct calls and a unary, signed 32-bit operation |

The MAUI, JSX and HTML archives are **static reader inputs only**. They borrow the controlled Android manifest and are not runnable packages. The MAUI library deliberately omits platform dependencies. The native case keeps Java screen rendering separate from the C library. No fixture requires a login, device or external service. The benchmark never runs any input application, Gradle script from a package, managed assembly or web asset.

## Prepare samples in a scratch copy

Copy this directory to a new scratch directory. Put the results in an empty folder outside the repository. The commands below use a POSIX shell, Gradle 9.5, JDK 17, SDK 36, NDK 28.2, .NET 10 and the Flutter SDK. Prepare official packages separately if they are absent from local caches. Use the appropriate NDK host directory on Windows or macOS.

```sh
out="$PWD/out"
mkdir -p "$out"
for sample in java kotlin compose; do
  gradle -p android --offline -Psample="$sample" clean assembleDebug
  cp android/build/outputs/apk/debug/*.apk "$out/$sample.apk"
done
mkdir -p android/jniLibs/arm64-v8a
"$ANDROID_NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin/aarch64-linux-android24-clang" \
  -fPIC -shared -O2 -fno-inline native/reading.c -o android/jniLibs/arm64-v8a/libreadings.so
gradle -p android --offline -Psample=native clean assembleDebug
cp android/build/outputs/apk/debug/*.apk "$out/native.apk"

dotnet build maui/Bench.csproj -c Release
python -B assemble.py --android-fixture "$out/java.apk" --output "$out" \
  --assembly maui/bin/Release/net10.0/Bench.dll
flutter create --platforms android --org local.openhack mobile_reference
cp flutter/bench.dart mobile_reference/lib/main.dart
(cd mobile_reference && flutter build apk --debug --target-platform android-x64 --no-pub)
cp mobile_reference/build/app/outputs/flutter-apk/app-debug.apk "$out/flutter.apk"
```

For the small reading example, replace the Flutter entry point with readings.dart. Build a separate release with `flutter build apk --release --target-platform android-arm64 --split-debug-info=/absolute/empty/symbols` to exercise optional matching symbols. Build IDs must match. Release symbols alone do not imply recoverable widget trees.

## Run

For automated checks from the repository root, run `python -B -m unittest discover -s mobile`. These use source fixtures and in-memory data only. Bun tests exercise the shared contracts, graph and project generator. They never start Docker.

For the manual exercise, prepare the local images described in [the Mobile guide](../../mobile/README.md). From the repository root, invoke `bun fixtures/mobile/benchmark.ts --manual /absolute/path/to/out`. It uses the dashboard's isolated readers and prints a JSON line per sample. A missing view, missing transition, unbound destination, wrong arithmetic output or missing expected native call fails the run. Timings include Docker startup.

The local reference run with recovery image 2 found six screens and six button-linked transitions per sample, including the return to Home. All 37 numeric cases passed across the eight samples. The native case also requires one specific Ghidra call edge. These are scoped checks on small, controlled inputs. The measurements do not establish that arbitrary app workflows can be recovered.

Device results are separate. Use Mobile to upload a compiled sample, choose the six views in reference order, select the Fahrenheit rule and connect the Details input and Convert button. Review the plan, enter the independent expected outputs and the five forward transitions. Run Validation with the optional emulator helper. Export the project and report alongside the **same** signed test APK. Never treat a matching model or a successful install as evidence of full behavior.

For a cross-target widget check, analyze the Kotlin example and select the six views in the same order. Connect the Details input and Convert button to the Fahrenheit operation and use the existing TextView as output. Switch the project target to Flutter, export into a new directory named `recovered_app`, and prepare the Flutter host according to the exported README. Place [project_test.dart](flutter/project_test.dart) inside its `test/` folder. Run `flutter test --no-pub test/project_test.dart`. It exercises the linked controls, the six transitions and the signed integer and decimal rules without starting a device.
