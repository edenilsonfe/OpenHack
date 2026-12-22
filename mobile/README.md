# Mobile · Android build inventories

Use **Mobile** in the dashboard or `openhack mobile` on a computer you control. Review only APKs you own or are authorized to inspect. This is a local record of build metadata. A declared permission, exported name or version change does not establish a security finding. Source scanning, pentests and credentials are separate.

## 1. Compare build inventories

The dashboard accepts JSON up to 64 KiB. Use the CLI for larger inventories up to 4 MiB, or for a single APK up to 256 MiB with the SDK adapter below. Refresh Mobile after using the CLI. Android App Bundles and split APK sets are outside this format.

```sh
openhack mobile import build-a.json
openhack mobile import build-b.json
openhack mobile list --json
openhack mobile diff <baseline-id> <current-id> --json
openhack mobile report <current-id>
```

A build ID is the lowercase 64-digit SHA-256 digest of the APK. The application ID must match. Review both certificate fingerprints before choosing the dashboard checkbox or `--review-identity` for a changed or unknown signer. An imported digest is a declaration by the producer. The SDK adapter records a certificate digest only after a successful single-signer verification. Missing or partial DEX and symbol inventories are inconclusive. The dashboard exports the projected inventory JSON, individual symbol files, reports and differences. CLI reports default to Markdown. `report --json` returns the complete local record, with the portable inventory in its `inventory` field.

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

For a project you reviewed locally, import a JSON record under **Native libraries** or run `openhack mobile symbols <build-id> symbols.json`. Bind the file to the exact APK, ABI path and library SHA-256. The optional project field is a local reference label. Supply complete lists for both arrays. Omit the association if the stage was interrupted. Importing another valid record for the same library replaces its saved symbols.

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

## 3. Optional isolated processing

Use a local Linux container engine. Build the images explicitly using trusted local copies of the [Android command-line tools](https://developer.android.com/tools/apkanalyzer), [Android build tools](https://developer.android.com/tools/apksigner) and [Ghidra](https://github.com/NationalSecurityAgency/ghidra) compatible with JDK 21. The command-line tools can come from Windows or Linux. Use the **Linux x86-64 build tools** for AAPT and a local Linux x86-64 Docker engine. Keep the SDK directory structure including `source.properties`, `lib` and `lib64`. The Ghidra installation must include the Linux launch scripts. Check your tool licenses. The installation directories should contain only the corresponding tools. The adapter directory is `mobile` in a checkout or `dist/mobile` in a Bun package. Run these commands from that directory, replacing the example paths. Use a local Docker builder. The image build may download the JDK base and Python packages. No APK or credential belongs in a build context.

```sh
docker build --target sdk --build-context androidtools=/opt/android-sdk/cmdline-tools/latest --build-context buildtools=/opt/android-sdk/build-tools/35.0.0 -t openhack-mobile-sdk:1 .
docker build --target headless --build-context ghidra=/opt/ghidra -t openhack-mobile-ghidra:1 .
openhack mobile import app.apk
openhack mobile native <build-id> app.apk lib/arm64-v8a/libexample.so
```

The runner uses the local Docker socket or Windows named pipe and requires prebuilt images. It sends APK bytes through stdin. Processing runs as an unprivileged user with a read-only root filesystem, a temporary 1 GiB workspace, two CPUs, 3 GiB of memory, at most 160 processes, no network and no host or Docker socket mounts. Limits include 20,000 entries, 1 GiB expanded, 200× compression per entry, 120 seconds for SDK processing and 180 seconds for Ghidra. Invalid or ambiguous archives and links are refused. Unavailable images leave JSON import usable.

The fixed headless script reads Ghidra's imported ELF entry labels and external library names for one selected library. It skips automatic code analysis. This is a symbol inventory limited to what the loader exposes. It cannot reconstruct stripped names. It does not import projects, run APK code or extensions, or retain pseudocode. Each invocation uses a disposable project. Ctrl+C requests cancellation. A failed stage preserves earlier inventory data.

Only validated metadata is stored under `<data home>/mobile/<sha256>.json` until removed. Use **Remove inventory** or `openhack mobile remove <build-id>` to remove that record and its symbols. Original APKs and exported reports stay where you saved them. No hosted service or model is involved.

## Local checks

```sh
bun test tests/mobile.test.tsx
python3 -B -m unittest discover -s mobile
```

These tests use synthetic ZIPs, tool output fixtures and a fake worker. They never start a container.

### Manual end-to-end check on Windows

From a checkout, build the two images above. The SDK image was tested with command-line tools 24.0 and Linux build tools 36.0.0, and the headless image with Ghidra 12.1.4. The script below builds its own inputs using a local JDK 17, Android platform 36, Windows build tools 36.0.0 and NDK 28.2.13676358. Set `JAVA_HOME` and `ANDROID_SDK_ROOT` to those local installations. Use `-Jdk`, `-Sdk`, `-BuildTools` or `-NdkVersion` to override the paths or versions.

```powershell
bun run build
pwsh -NoProfile -File .\scripts\verify-mobile.ps1
```

This manual command uses real local containers. It creates two signed ARM64 APKs under a new temporary directory, deletes the disposable signing key and uses a separate OpenHack home. It verifies the SDK data, hashes and Ghidra exports and dependencies against the NDK, then checks the saved reports and the changes to the permission and exported function. The directory printed at startup contains the synthetic APKs and reports. The APKs are never installed or launched.
