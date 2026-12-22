# Mobile · Android inventories and function reconstruction

Use **Mobile** in the dashboard or `openhack mobile` on a computer you control. Review only apps you own or are authorized to inspect. Mobile keeps a local record of build metadata and supported native return models. A declared permission, exported name or version change does not establish a security finding. Source scanning, pentests and credentials are separate.

## 1. Compare build inventories

With the [SDK image](#3-optional-isolated-processing) installed, drop a package on **Mobile** or click **Choose files**. For a split install, select the base and all matching APKs in one action. Upload progress counts received bytes. The SDK reads the manifest, DEX packages and native libraries. Select one or more libraries under **Native libraries** and click **Analyze with Ghidra** to process them in order. **Cancel** stops the current stage and preserves finished inventories.

| Input | What the inventory covers |
| --- | --- |
| `.apk` | One standalone package. Include any required splits with the base. |
| [`.aab`](https://developer.android.com/guide/app-bundle/app-bundle-format) | The base and module contents. AAPT2 converts temporary manifest copies for the SDK. No signing key is needed. The installed certificate is unknown. |
| [`.apks`](https://developer.android.com/tools/bundletool) | The first split variant listed in `toc.pb`, falling back to one standalone APK. Mobile reports how many alternative APKs it skipped. For an archive without a table of contents, all APKs must form one set. |
| `.xapk` | The APKs in a package with `manifest.json`. Expansion files such as OBBs are excluded from the inventory. |
| Multiple `.apk` files | One base plus unique splits, in any order. The application ID, version code and verified signing certificate must match. |

The combined limit is 256 MiB including framing, with up to 64 APKs per selected set or 64 modules per bundle. Ambiguous duplicate native library paths are rejected. The dashboard sends 64 KiB chunks over loopback. It keeps uploaded bytes in memory for optional library selection. **Release files**, switching builds, leaving Mobile or 10 minutes of inactivity releases the attachment. Upload the same originals again to analyze more libraries. No raw package is saved in the OpenHack data directory.

**Import JSON** and **Import Ghidra JSON** accept files up to 4 MiB without Docker. The dashboard transfers large JSON files in 64 KiB chunks. The CLI also accepts JSON up to 4 MiB. Refresh Mobile after using the CLI.

```sh
openhack mobile import build-a.json
openhack mobile import build-b.json
openhack mobile list --json
openhack mobile diff <baseline-id> <current-id> --json
openhack mobile report <current-id>
```

A build ID is the lowercase 64-digit SHA-256 digest of the original file. For separate APKs, hash the bytes of `OHAPKS01` followed by each APK in ascending SHA-256 order, with a four-byte big-endian size before each APK. The application ID must match. Review both certificate fingerprints before choosing the dashboard checkbox or `--review-identity` for a changed or unknown signer. An imported digest is a declaration by the producer. The SDK adapter records a certificate digest only after a successful single-signer verification. Missing or partial DEX and symbol inventories are inconclusive. The dashboard exports the projected inventory JSON, individual symbol files, reports and differences. CLI reports default to Markdown. `report --json` returns the complete local record, with the portable inventory in its `inventory` field.

Save this synthetic example as `build-a.json`. To try a comparison, use a second digest, change the version and add a permission to a copy. Real inventories must use actual digests and byte counts.

```json
{
  "schema": 1,
  "format": "apk",
  "sha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "bytes": 8192,
  "tool": { "name": "apkanalyzer", "version": "14.0" },
  "packageName": "org.example.store",
  "versionCode": 12,
  "versionName": "1.2",
  "minSdk": 24,
  "targetSdk": 35,
  "signerSha256": "cccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccccc",
  "permissions": ["android.permission.INTERNET"],
  "components": [{ "type": "activity", "name": "org.example.store.Main" }],
  "files": { "count": 3, "dexBytes": 4096, "nativeBytes": 2048, "resourceBytes": 0, "otherBytes": 1500 },
  "dex": { "count": 1, "status": "complete", "packages": ["org.example.store"] },
  "libraries": [{ "path": "lib/arm64-v8a/libexample.so", "bytes": 2048, "sha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb" }]
}
```

File category totals use uncompressed bytes. Use `null` for an unavailable display version, SDK level or signing certificate. Use `partial` for incomplete DEX data and `not-applicable` for no DEX. Libraries are keyed by relative ABI path. Unknown raw fields are discarded. Keep labels short and free of private information. The schema accepts identifier-like values, so avoid putting secrets in valid names or labels.

## 2. Associate a Ghidra inventory

For a project you reviewed locally, import a JSON record under **Native libraries** or run `openhack mobile symbols <build-id> symbols.json`. Set `apkSha256` to the build ID for any format. Bind the file to the exact ABI path and library SHA-256. The optional project field is a local reference label. Supply complete lists for both arrays. Omit the association if the stage was interrupted. Importing another valid record for the same library replaces its saved symbols.

```json
{
  "schema": 1,
  "tool": { "name": "Ghidra", "version": "12.0" },
  "project": "Example_12",
  "apkSha256": "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
  "librarySha256": "bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
  "path": "lib/arm64-v8a/libexample.so",
  "exports": ["example_version"],
  "dependencies": ["libc.so"]
}
```

### Reconstruct from Ghidra

1. Select the build in **Mobile** and open **Reconstruct from Ghidra**. A saved record with only names cannot supply method bodies. Use **Attach original package** to run Ghidra again or **Import Ghidra JSON** for a matching record produced by the adapter. The dashboard accepts structured JSON only. A Ghidra project, C listing, plugin or script cannot be imported.
2. Choose a native library. **Analyze exports** checks exported functions. **Discover functions** runs a bounded automatic analysis and also checks internal candidates. For Mono AOT libraries, `mono_aot_file_info` is a data descriptor. Labels such as `FUN_a4` identify candidate entry locations. The original managed names remain unknown. Repeating an analysis from the inventory keeps discovery enabled for libraries already analyzed this way.
3. Filter by state or search by symbol or library. **Ready** lists supported return models. **Needs review** includes identified functions without such a model. **Data** and **Untyped** separate data exports from names of unknown type. **Show one per expression** groups exact return models to help distinguish repeated getters or constants from distinct calculations. It changes the visible list and leaves prior selections intact. Clear the selection before selecting only these examples. The preview shows the Java method, a sample calculation and the source library. Change the sample values to check a model against known input and output pairs.
4. Select up to 1,024 ready functions. Selection persists across filters. **Android Studio ZIP** generates a project without Docker. **Build test APK** uses the local builder image. Both use the saved evidence, so the originals can be released. Download the matching artifact separately with **Back to inventory** → **Native libraries** → **Download symbols**.

A schema 1 symbol record may include this optional `analysis` object for the `example_version` export above.

```json
{
  "schema": 1,
  "limited": false,
  "omitted": 0,
  "data": [],
  "functions": [
    { "name": "example_version", "entry": "0x100", "i32": ["p0", 1, "add"] }
  ]
}
```

The example is a synthetic return of `p0 + 1`. The `i32` postfix expression supports signed 32-bit constants, zero to four consecutive parameters starting at `p0`, and `add`, `sub`, `mul`, with up to 31 tokens. Integer arithmetic wraps at 32 bits. Alternatively, `field` can be `u8` or `i32` for one scalar field read. Supply a test value for the field. The byte model uses its low eight bits. No original field names, data, object offsets or memory reads are needed. Multiple labels can describe identical behavior. A model covers only a return value. Calls, side effects, complex branches, managed logic, UI and protocols cannot be inferred from it.

The ZIP contains `Recovered.java`, the test activity, `functions.json` and `evidence.json`. Use the latter to trace each generated method back to the original build digest, library digest, ABI path, entry, Ghidra version and analysis source. A self-contained Java check in `verification/` compares the generated methods with sample values computed from the models. The project README includes the commands. Open the extracted directory in Android Studio with JDK 17, SDK 36 and a local Gradle 9.5.0 installation. An initial Gradle sync can require a download. The dashboard compiler itself runs offline. It verifies the fixed templates and generated declarations, then compiles the test app with the Android build tools. It never uses the uploaded app as build input. The output has its own package name, no permissions and a new disposable signing key per build. A fresh signature can require uninstalling an earlier **test app** before installing the same selection again.

## 3. Optional isolated processing

Use a local Linux container engine. Build the images explicitly using trusted local copies of the [Android command-line tools](https://developer.android.com/tools/apkanalyzer), [Android build tools](https://developer.android.com/tools/apksigner) and [Ghidra](https://github.com/NationalSecurityAgency/ghidra) compatible with JDK 21. The command-line tools can come from Windows or Linux. Use the **Linux x86-64 build tools** for AAPT and a local Linux x86-64 Docker engine. Keep the SDK directory structure including `source.properties`, `lib` and `lib64`. The Ghidra installation must include the Linux launch scripts. Check your tool licenses. The installation directories should contain only the corresponding tools. The adapter directory is `mobile` in a checkout or `dist/mobile` in a Bun package. Run these commands from that directory, replacing the example paths. Use a local Docker builder. The image build may download the JDK base and Python packages. No APK or credential belongs in a build context.

```sh
docker build --target sdk --build-context androidtools=/opt/android-sdk/cmdline-tools/latest --build-context buildtools=/opt/android-sdk/build-tools/35.0.0 -t openhack-mobile-sdk:2 .
docker build --target headless --build-context ghidra=/opt/ghidra -t openhack-mobile-ghidra:3 .
docker build --target builder --build-context platform=/opt/android-sdk/platforms/android-36 --build-context buildtools=/opt/android-sdk/build-tools/36.0.0 -t openhack-mobile-builder:1 .
openhack mobile import app.apk
openhack mobile native <build-id> app.apk lib/arm64-v8a/libexample.so
openhack mobile import app.aab
openhack mobile import app.apks
openhack mobile import app.xapk
openhack mobile import base.apk split_config.arm64_v8a.apk
openhack mobile native <set-id> base.apk split_config.arm64_v8a.apk lib/arm64-v8a/libexample.so
```

Build the images you need on the dashboard's local Docker engine, including when using Docker Compose. Use `sdk:2` for inventory, `ghidra:3` for function analysis and `builder:1` for test APKs, each with the `openhack-mobile-` prefix. The runner uses the local Docker socket or Windows named pipe and requires prebuilt images. It sends package bytes through stdin. Processing runs as an unprivileged user with a read-only root filesystem, a temporary 1 GiB workspace, two CPUs, 3 GiB of memory, at most 160 processes, no network and no host or Docker socket mounts. Limits include 20,000 entries, 1 GiB expanded, 200× compression per entry, 300 seconds for SDK processing, 180 seconds for export analysis, 240 seconds for discovery and 120 seconds for APK compilation. The entry and expansion limits include the outer archive and selected nested packages. Invalid or ambiguous archives and links are refused. Unavailable images leave JSON import usable.

The fixed headless scripts read ELF exports and dependencies for one selected library. A bounded pass uses Ghidra P-code to identify simple returns in short functions. Up to 512 exported functions are recorded and 128 checked for supported returns. Discovery enables an additional automatic analysis pass of up to 55 seconds. It considers up to 4,096 internal candidates, preferring short straight-line functions, and retains at most 1,024, prioritizing those with models. The decompiler pass has a 45-second budget. `discovered` and `attempted` count internal candidates found and checked. `limited` flags a partial pass, and `omitted` counts excluded export names. Symbol comparisons with omitted names are inconclusive. The scripts use disposable projects and keep no pseudocode. Ctrl+C requests cancellation. A failed stage preserves earlier inventory data.

Only validated metadata is stored under `<data home>/mobile/<sha256>.json` until removed. Use **Remove inventory** or `openhack mobile remove <build-id>` to remove that record and its symbols. Original files and exported reports stay where you saved them. No hosted service or model is involved.

## Local checks

```sh
bun test tests/mobile.test.tsx tests/mobile-reconstruction.test.tsx
python3 -B -m unittest discover -s mobile
```

These tests use synthetic ZIPs, tool output fixtures and a fake worker. They never start a container.

### Manual end-to-end check on Windows

From a checkout, build the SDK and Ghidra images above. The SDK image was tested with command-line tools 24.0 and Linux build tools 36.0.0, and the headless image with Ghidra 12.1.4. The script below builds its own inputs using a local JDK 17, Android platform 36, Windows build tools 36.0.0 and NDK 28.2.13676358. Set `JAVA_HOME` and `ANDROID_SDK_ROOT` to those local installations. Use `-Jdk`, `-Sdk`, `-BuildTools` or `-NdkVersion` to override the paths or versions.

```powershell
bun run build
pwsh -NoProfile -File .\scripts\verify-mobile.ps1
```

This manual command uses real local containers. It creates two signed ARM64 APKs under a new temporary directory, deletes the disposable signing key and uses a separate OpenHack home. It verifies the SDK data, hashes and Ghidra exports and dependencies against the NDK. It compares a constant and a two-argument addition with their known return expressions, then checks the saved reports and the changes to the permission and exported function. The directory printed at startup contains the synthetic APKs and reports. The APKs are never installed or launched.
