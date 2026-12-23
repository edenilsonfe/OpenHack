import { createHash } from "node:crypto";
import { crc32 } from "node:zlib";
import manifestSource from "../../mobile/rebuild/AndroidManifest.xml" with { type: "text" };
import activitySource from "../../mobile/rebuild/MainActivity.java" with { type: "text" };
import type { AndroidBuild } from "../shared/android-artifacts";
import {
  fingerprintInput, javaMethod, methodName, model, reconstructionIndex, returnModelKey,
  selectionSchema, type RecoveredFunction,
} from "../shared/ghidra-reconstruction";

const activity = activitySource.replaceAll("\r\n", "\n");
const sha = (text: string) => createHash("sha256").update(text).digest("hex");
export class StaleSelection extends Error {}

export function selectEvidence(build: AndroidBuild, request: unknown) {
  const { indices, fingerprint } = selectionSchema.parse(request);
  const known = reconstructionIndex(build).functions;
  const rows = indices.map(index => {
    const row = known[index];
    if (!row) throw new StaleSelection();
    return row;
  });
  if (sha(fingerprintInput(build.id, rows)) !== fingerprint) throw new StaleSelection();
  return rows;
}

function source(rows: RecoveredFunction[]) {
  const methods = rows.map((f, index) => javaMethod(f, index).replace(/^/gm, "    ")).join("\n\n");
  const calls = rows.map((f, index) => {
    const args = f.field ? ["new Sample(args[0])"] : model(f).parameters.map((_, n) => "args[" + n + "]");
    return "            case " + index + ": return " + methodName(f, index) + "(" + args.join(", ") + ");";
  });
  return `package local.openhack.lab;

// Signed 32-bit return expressions from Ghidra P-code. See evidence.json.
public final class Recovered {
    private Recovered() {}
    public static final int COUNT = ${rows.length};

    // A user-provided field value. No pointers or native memory are read.
    public static final class Sample {
        public final int value;
        public Sample(int value) { this.value = value; }
    }

${methods}

    public static int invoke(int id, int[] args) {
        switch (id) {
${calls.join("\n")}
            default: throw new IllegalArgumentException("Unknown function");
        }
    }
}
`;
}

// Keep the reference values outside the Android app. An edited project can
// check its Java methods with just a JDK, without the dashboard or original APK.
function referenceCases(rows: RecoveredFunction[]) {
  const values = [0, 1, -1, 255, 256, -2147483648, 2147483647];
  return rows.flatMap((row, id) => {
    const fn = model(row);
    return values.slice(0, fn.parameters.length ? values.length : 1).map((_, i) => {
      const args = fn.parameters.map((_, n) => values[(i + 2 * n) % values.length]!);
      return [id, fn.evaluate(args), ...args].join("\t");
    });
  }).join("\n") + "\n";
}

const verifier = `import java.nio.file.Files;
import java.nio.file.Path;
import local.openhack.lab.Recovered;

public final class CheckReturns {
    public static void main(String[] args) throws Exception {
        int count = 0;
        boolean[] seen = new boolean[Recovered.COUNT];
        for (String line : Files.readAllLines(Path.of(args[0]))) {
            String[] parts = line.split("\\t");
            int id = Integer.parseInt(parts[0]);
            int expected = Integer.parseInt(parts[1]);
            int[] inputs = new int[parts.length - 2];
            for (int i = 0; i < inputs.length; i++) inputs[i] = Integer.parseInt(parts[i + 2]);
            int actual = Recovered.invoke(id, inputs);
            if (actual != expected) throw new AssertionError(
                "Method " + id + " on line " + (count + 1) + " expected " + expected + ", got " + actual);
            seen[id] = true;
            count++;
        }
        for (int i = 0; i < seen.length; i++) {
            if (!seen[i]) throw new AssertionError("Missing tests for method " + i);
        }
        System.out.println(count + " checks passed for " + seen.length + " return models.");
    }
}
`;

const manifest = String(manifestSource).replaceAll("\r\n", "\n");

export function androidProject(build: AndroidBuild, request: unknown) {
  const functions = selectEvidence(build, request);
  const signature = sha(fingerprintInput(build.id, functions));
  let applicationId = "local.openhack.generated.b" + signature.slice(0, 16);
  if (applicationId === build.inventory.packageName) applicationId += ".test";
  const recovered = source(functions);
  const catalog = JSON.stringify(functions.map(f => {
    const scalar = model(f);
    return { name: f.name, path: f.path, field: f.field, arity: scalar.parameters.length, expression: scalar.expression };
  }), null, 2) + "\n";
  const evidence = {
    schema: 1, buildId: build.id, packageName: build.inventory.packageName, versionCode: build.inventory.versionCode,
    selection: signature, projection: "scalar-return-or-field-read",
    distinctReturnModels: new Set(functions.map(returnModelKey)).size,
    functions: functions.map((row, i) => ({ ...row, method: methodName(row, i) })),
  };

  return {
    // The local compiler never sees an APK, native library, arbitrary archive,
    // shell parameter, user project, or original application manifest.
    compileInput: () => Buffer.from(JSON.stringify({
      applicationId, activityHash: sha(activity), recovered, catalog, manifest,
    })),
    zip: () => zipProject({
      "settings.gradle": `pluginManagement {
    repositories { google(); mavenCentral() }
}
dependencyResolutionManagement {
    repositories { google(); mavenCentral() }
}
rootProject.name = 'OpenHackFunctionLab'
include ':app'
`,
      "gradle.properties": "kotlin.stdlib.default.dependency=false\n",
      "build.gradle": "plugins { id 'com.android.application' version '9.3.1' apply false }\n",
      "app/build.gradle": `plugins { id 'com.android.application' }

android {
    namespace 'local.openhack.lab'
    compileSdk 36
    defaultConfig {
        applicationId '${applicationId}'
        minSdk 24
        targetSdk 36
        versionCode 1
        versionName '1.0'
    }
}
`,
      "app/src/main/AndroidManifest.xml": manifest,
      "app/src/main/java/local/openhack/lab/MainActivity.java": activity,
      "app/src/main/java/local/openhack/lab/Recovered.java": recovered,
      "app/src/main/assets/functions.json": catalog,
      "evidence.json": JSON.stringify(evidence, null, 2) + "\n",
      "verification/CheckReturns.java": verifier,
      "verification/returns.tsv": referenceCases(functions),
      "README.md": `# OpenHack Function Lab

Open this directory in Android Studio with JDK 17, Android SDK 36 and Gradle 9.5.0.
Use a local Gradle installation or run Gradle 9.5.0 with \`gradle :app:assembleDebug\`.
The first Gradle sync may download the Android Gradle plugin.

Each selected native symbol maps to a Java method in
\`app/src/main/java/local/openhack/lab/Recovered.java\`. The app lets you enter
signed 32-bit values and evaluate that method. Expected arithmetic wraps at
32 bits. Compare against input/output pairs you know before relying on a result.

For a field model, supply the field value yourself. The Sample object models
one scalar read. Original object layouts, field names and field data are unknown.
An unsigned byte model uses the low eight bits of the supplied value.

The file \`evidence.json\` records the source build, ABI, symbol, entry address,
Ghidra version, origin and postfix expression for each method. This mapping
describes a static return-value model. The original source, calling convention,
screens, native binaries, credentials, permissions and signing key are absent.
The test app has a separate application ID and requires no permissions.

## Check the generated methods

Run these commands from the extracted project directory with JDK 17. The cases
compare the Java methods against the saved models. They do not execute the
original library or establish that a model describes the full native function.

\`\`\`sh
javac -encoding UTF-8 -proc:none -d build/verify app/src/main/java/local/openhack/lab/Recovered.java verification/CheckReturns.java
java -cp build/verify CheckReturns verification/returns.tsv
\`\`\`
`,
    }),
  };
}

// A small deterministic ZIP with UTF-8 text and fixed internal paths only.
// All input here is generated above, never filenames from the analyzed package.
export function zipProject(files: Record<string, string>) {
  const data: Buffer[] = [], directory: Buffer[] = [];
  let offset = 0;
  for (const [path, content] of Object.entries(files)) {
    const name = Buffer.from(path), bytes = Buffer.from(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x800, 6);
    local.writeUInt16LE(0x21, 12); // 1980-01-01
    local.writeUInt32LE(crc32(bytes), 14);
    local.writeUInt32LE(bytes.length, 18);
    local.writeUInt32LE(bytes.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    local.copy(central, 6, 4, 30);
    central.writeUInt32LE(offset, 42);
    data.push(local, name, bytes);
    directory.push(central, name);
    offset += local.length + name.length + bytes.length;
  }
  const index = Buffer.concat(directory), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(index.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...data, index, end]);
}
