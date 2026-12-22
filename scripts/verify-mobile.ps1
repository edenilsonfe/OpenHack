# Manual Windows integration check. Run from a checkout after building the CLI
# and both local adapter images. No scan, model or APK installation is involved.
[CmdletBinding()]
param(
    [string]$Sdk = $env:ANDROID_SDK_ROOT,
    [string]$Jdk = $env:JAVA_HOME,
    [string]$NdkVersion = '28.2.13676358',
    [string]$BuildTools = '36.0.0'
)
$ErrorActionPreference = 'Stop'
if (!$Sdk -or !$Jdk) { throw 'Set ANDROID_SDK_ROOT and JAVA_HOME or supply -Sdk and -Jdk.' }
$cli = Join-Path $PSScriptRoot '..\dist\cli.js'
$toolchain = Join-Path $Sdk "ndk\$NdkVersion\toolchains\llvm\prebuilt\windows-x86_64\bin"
$build = Join-Path $Sdk "build-tools\$BuildTools"
$platform = Join-Path $Sdk 'platforms\android-36\android.jar'
foreach ($file in $cli, $platform, "$Jdk\bin\javac.exe", "$toolchain\clang.exe", "$build\aapt2.exe") {
    if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Required file missing at $file" }
}

$work = Join-Path ([IO.Path]::GetTempPath()) ("openhack-mobile-" + [guid]::NewGuid().ToString("N"))
New-Item -ItemType Directory -Path $work | Out-Null
Write-Host "Synthetic fixtures and reports under $work"
$homeDir = Join-Path $work 'home'

function Invoke-MobileJson([string[]]$Arguments) {
    $payload = & bun $cli mobile @Arguments --home $homeDir --json
    if ($LASTEXITCODE -ne 0) { throw "Mobile command failed ($($Arguments[0]))" }
    return ($payload | ConvertFrom-Json)
}

Add-Type -AssemblyName System.IO.Compression.FileSystem
function Invoke-AndroidTool([string]$Tool, [string[]]$Arguments) {
    & $Tool @Arguments
    if ($LASTEXITCODE -ne 0) { throw "Android fixture failed in $Tool" }
}
$keystore = Join-Path $work ("test-" + [guid]::NewGuid().ToString("N") + ".p12")
$oldPassword = $env:OPENHACK_FIXTURE_PASS
$env:OPENHACK_FIXTURE_PASS = [guid]::NewGuid().ToString("N")
try {
    Invoke-AndroidTool "$Jdk\bin\keytool.exe" @("-genkeypair","-keystore",$keystore,"-alias","demo","-storetype","PKCS12","-storepass:env","OPENHACK_FIXTURE_PASS","-keyalg","RSA","-keysize","2048","-validity","30","-dname","CN=OpenHack Local Fixture")
    foreach ($v in 1,2) {
        $folder = Join-Path $work "v$v"
        New-Item -ItemType Directory -Path $folder -Force | Out-Null
        $permission = if ($v -eq 2) { '<uses-permission android:name="android.permission.VIBRATE"/>' } else { '' }
        $xml = '<manifest xmlns:android="http://schemas.android.com/apk/res/android" package="org.example.openhackdemo" android:versionCode="{0}" android:versionName="{0}.0"><uses-sdk android:minSdkVersion="24" android:targetSdkVersion="36"/>{1}<application android:label="OpenHack Demo"><activity android:name=".MainActivity" android:exported="false"/></application></manifest>' -f $v,$permission
        Set-Content -LiteralPath "$folder\AndroidManifest.xml" -Value $xml -Encoding Ascii
        $unsigned = "$folder\unsigned.apk"
        Invoke-AndroidTool "$build\aapt2.exe" @("link","-I",$platform,"--manifest","$folder\AndroidManifest.xml","-o",$unsigned)
        $source = "package org.example.openhackdemo; public final class MainActivity extends android.app.Activity { public int version() { return $v; } }"
        Set-Content -LiteralPath "$folder\MainActivity.java" -Value $source -Encoding Ascii
        Invoke-AndroidTool "$Jdk\bin\javac.exe" @("--release","8","-classpath",$platform,"-d",$folder,"$folder\MainActivity.java")
        Invoke-AndroidTool "$Jdk\bin\java.exe" @("-cp","$build\lib\d8.jar","com.android.tools.r8.D8","--min-api","24","--lib",$platform,"--output",$folder,"$folder\org\example\openhackdemo\MainActivity.class")
        $code = "int demo_version(void) { return $v; } int demo_add(int a, int b) { return a + b; }"
        if ($v -eq 2) { $code += " int demo_build(void) { return 20; }" }
        Set-Content -LiteralPath "$folder\demo.c" -Value $code -Encoding Ascii
        Invoke-AndroidTool "$toolchain\clang.exe" @("--target=aarch64-linux-android24","-O2","-shared","-fPIC","-Wl,-soname,libdemo.so","-o","$folder\libdemo.so","$folder\demo.c")
        $archive = [IO.Compression.ZipFile]::Open($unsigned,[IO.Compression.ZipArchiveMode]::Update)
        try {
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,"$folder\classes.dex","classes.dex") | Out-Null
            [IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive,"$folder\libdemo.so","lib/arm64-v8a/libdemo.so") | Out-Null
        } finally { $archive.Dispose() }
        Invoke-AndroidTool "$build\zipalign.exe" @("-f","4",$unsigned,"$folder\aligned.apk")
        $apk = "$work\demo-$v.apk"
        Invoke-AndroidTool "$Jdk\bin\java.exe" @("-jar","$build\lib\apksigner.jar","sign","--ks",$keystore,"--ks-pass","env:OPENHACK_FIXTURE_PASS","--out",$apk,"$folder\aligned.apk")
    }
} finally {
    $env:OPENHACK_FIXTURE_PASS = $oldPassword
    if (Test-Path -LiteralPath $keystore) { [IO.File]::Delete($keystore) }
}

$lib = 'lib/arm64-v8a/libdemo.so'
$ids = @()
foreach ($v in 1,2) {
    $apk = "$work\demo-$v.apk"
    $row = Invoke-MobileJson @('import', $apk)
    $ids += $row.id
    $info = $row.inventory
    $cert = Invoke-AndroidTool "$Jdk\bin\java.exe" @('-jar',"$build\lib\apksigner.jar",'verify','--print-certs',$apk)
    if ($row.id -ne (Get-FileHash -LiteralPath $apk).Hash -or $row.source -ne 'android-sdk' -or
        $info.versionCode -ne $v -or $info.packageName -ne 'org.example.openhackdemo' -or
        $info.dex.status -ne 'complete' -or $info.dex.packages -notcontains $info.packageName -or
        !$info.signerSha256 -or !($cert -match ('SHA-256 digest: ' + $info.signerSha256 + '$'))) {
        throw "Unexpected SDK inventory for version $v"
    }
    $result = Invoke-MobileJson @('native', $row.id, $apk, $lib)
    $evidence = $result.native.$lib
    $native = $evidence.inventory
    $so = "$work\v$v\libdemo.so"
    $table = Invoke-AndroidTool "$toolchain\llvm-readelf.exe" @('-d','--dyn-syms',$so)
    $names = foreach ($line in $table) {
        if ($line -match '\bFUNC\s+GLOBAL\s+DEFAULT\s+\d+\s+(\w+)$') { $Matches[1] }
    }
    $needed = foreach ($line in $table) {
        if ($line -match '\(NEEDED\).*\[(.*)\]') { $Matches[1] }
    }
    if ($evidence.status -ne 'complete' -or $evidence.source -ne 'headless' -or
        $native.tool.name -ne 'Ghidra' -or $native.apkSha256 -ne $row.id -or
        $native.librarySha256 -ne (Get-FileHash -LiteralPath $so).Hash -or
        ($native.exports -join ',') -cne (($names | Sort-Object) -join ',') -or
        ($native.dependencies -join ',') -cne (($needed | Sort-Object) -join ',')) {
        throw "Ghidra and the Android NDK disagree for version $v"
    }
    $versionFn = @($native.analysis.functions | Where-Object { $_.name -ceq "demo_version" })
    $sumFn = @($native.analysis.functions | Where-Object { $_.name -ceq "demo_add" })
    if ($versionFn.Count -ne 1 -or ($versionFn[0].i32 -join ',') -cne "$v" -or
        $sumFn.Count -ne 1 -or ($sumFn[0].i32 -join ',') -cnotin @('p0,p1,add', 'p1,p0,add')) {
        throw "Unexpected Ghidra return model for version $v"
    }
    $saved = Invoke-MobileJson @('report', $row.id)
    if ($saved.native.$lib.status -ne 'complete') { throw 'Native result was not persisted' }
    $saved | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath "$work\report-$v.json" -Encoding utf8
    Write-Host "APK $v matches the SDK, NDK and Ghidra $($native.tool.version)"
}

$diff = Invoke-MobileJson @('diff', $ids[0], $ids[1])
$change = $diff.libraries.compared[0]
if ($diff.identity -ne 'matching' -or ($diff.permissions.added -join ',') -ne 'android.permission.VIBRATE' -or
    $diff.permissions.removed.Count -or !$change.changed -or $change.symbols.exports.removed.Count -or
    ($change.symbols.exports.added -join ',') -ne 'demo_build' -or
    $change.symbols.dependencies.added.Count -or $change.symbols.dependencies.removed.Count) {
    throw 'Unexpected change between the two known builds'
}
$diff | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath "$work\diff.json" -Encoding utf8
Write-Host 'Mobile integration passed'
