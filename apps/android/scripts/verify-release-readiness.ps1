# Verifies local release signing, static analysis, unit tests, and signed AAB/APK artifacts.
# Usage: .\apps\android\scripts\verify-release-readiness.ps1

$ErrorActionPreference = "Stop"
$androidDir = Split-Path -Parent $PSScriptRoot

function Get-ReleaseDigest([string]$Path) {
    $sha = [System.Security.Cryptography.SHA256]::Create()
    $stream = [System.IO.File]::OpenRead($Path)
    try {
        return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace("-", "")
    } finally {
        $stream.Dispose()
        $sha.Dispose()
    }
}

Write-Host "=== Luminara Suite Android Release Readiness ===" -ForegroundColor Cyan

$keystore = Join-Path $androidDir "release.jks"
$propsFile = Join-Path $androidDir "keystore.properties"
if (-not (Test-Path $keystore)) {
    Write-Error "Missing $keystore - run generate-release-keystore.ps1 first."
}
if (-not (Test-Path $propsFile)) {
    Write-Error "Missing $propsFile"
}
Write-Host "[OK] Local keystore and keystore.properties exist" -ForegroundColor Green

. (Join-Path $PSScriptRoot "env.ps1")
Push-Location $androidDir
try {
    Write-Host "Running static analysis, unit tests, and release builds..." -ForegroundColor Cyan
    & .\gradlew.bat ktlintCheck detekt lintRelease test assembleDebug assembleDebugAndroidTest assembleRelease bundleRelease --no-daemon --max-workers=3
    if ($LASTEXITCODE -ne 0) { throw "Gradle verification or release build failed" }

    $apk = Get-Item "app\build\outputs\apk\release\app-release.apk"
    $aab = Get-Item "app\build\outputs\bundle\release\app-release.aab"
    $sdk = $env:ANDROID_HOME
    if (-not $sdk) { $sdk = $env:ANDROID_SDK_ROOT }
    if (-not $sdk) { $sdk = Join-Path $env:LOCALAPPDATA "Android\Sdk" }
    $tools = Get-ChildItem (Join-Path $sdk "build-tools") -Directory |
        Where-Object { $_.Name -match '^\d+\.\d+\.\d+$' } |
        Sort-Object { [version]$_.Name } -Descending | Select-Object -First 1
    $signer = Join-Path $tools.FullName "apksigner.bat"
    $apkReport = & $signer verify --print-certs $apk.FullName
    if ($LASTEXITCODE -ne 0) { throw "APK signature verification failed" }

    # Trust the local upload key only. Do not pass the keystore password on the command line.
    $props = @{}
    foreach ($line in Get-Content -LiteralPath $propsFile) {
        if ($line -match '^(keyAlias|storePassword)=(.+)$') { $props[$Matches[1]] = $Matches[2] }
    }
    $aliasName = $props.keyAlias
    if (-not $aliasName -or -not $props.storePassword) { throw "Missing release key settings" }
    $cert = Join-Path $androidDir "app\build\upload-cert.der"
    $env:LUMINARA_VERIFY_PASSWORD = $props.storePassword
    try {
        & keytool -exportcert -keystore $keystore -storepass:env LUMINARA_VERIFY_PASSWORD -alias $aliasName -file $cert
        if ($LASTEXITCODE -ne 0) { throw "Could not read upload certificate" }
        $expected = Get-ReleaseDigest $cert
        $digests = @($apkReport | Where-Object { $_ -match '^Signer #\d+ certificate SHA-256 digest:' })
        if ($digests.Count -ne 1 -or $digests[0] -notmatch "digest: $expected$") {
            throw "APK signer does not match the upload key"
        }
        & jarsigner -verify -strict -keystore $keystore -storepass:env LUMINARA_VERIFY_PASSWORD $aab.FullName $aliasName
        if ($LASTEXITCODE -ne 0) { throw "AAB signature verification failed" }
    } finally {
        Remove-Item Env:LUMINARA_VERIFY_PASSWORD -ErrorAction SilentlyContinue
    }
    Write-Host "[OK] APK and AAB verified with upload certificate SHA-256 $expected" -ForegroundColor Green
    foreach ($file in $apk, $aab) {
        Write-Host "$($file.Name) SHA-256 $(Get-ReleaseDigest $file.FullName)"
    }
} finally {
    Pop-Location
}
