# LightWheel3D Windows build helper; PowerShell 5.1+.
# This only changes environment variables in this build process.
# Java 25 does not run Gradle 8.10.2; select a JDK 17-23 instead.
$ErrorActionPreference = 'Continue'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$candidates = New-Object 'System.Collections.Generic.List[string]'
$seen = @{}

function Add-JdkPath([string]$folder) {
    if ([string]::IsNullOrWhiteSpace($folder)) { return }
    try {
        $folder = [Environment]::ExpandEnvironmentVariables($folder.Trim().Trim('"'))
        $folder = [IO.Path]::GetFullPath($folder)
        if (-not $script:seen.ContainsKey($folder)) { $script:seen[$folder] = $true; [void]$script:candidates.Add($folder) }
    } catch { }
}

# A manual selection takes priority. Then existing JDK and Android Studio.
Add-JdkPath $env:LIGHTWHEEL_JDK_HOME
Add-JdkPath $env:JAVA_HOME
Add-JdkPath $env:STUDIO_JDK
Add-JdkPath $env:GRADLE_JAVA_HOME
foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
    if ([string]::IsNullOrWhiteSpace($base)) { continue }
    Add-JdkPath (Join-Path $base 'Android\Android Studio\jbr')
    Add-JdkPath (Join-Path $base 'Android\Android Studio\jre')
    Add-JdkPath (Join-Path $base 'Android Studio\jbr')
}

# Detect common JDK installation folders, including non-default minor versions.
foreach ($base in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA)) {
    if ([string]::IsNullOrWhiteSpace($base)) { continue }
    foreach ($vendor in @('Eclipse Adoptium', 'Java', 'Microsoft', 'Amazon Corretto', 'Zulu', 'BellSoft', 'OpenJDK', 'Programs\Eclipse Adoptium', 'Programs\Java')) {
        $folder = Join-Path $base $vendor
        if (Test-Path -LiteralPath $folder -PathType Container) {
            Get-ChildItem -LiteralPath $folder -Directory -ErrorAction SilentlyContinue | ForEach-Object {
                Add-JdkPath $_.FullName
            }
        }
    }
}

# Inspect PATH Java binaries, but don't assume 'java.exe' itself is a JDK.
try {
    & where.exe java.exe 2>$null | ForEach-Object { Add-JdkPath (Split-Path (Split-Path $_ -Parent) -Parent) }
} catch { }

$selected = $null
$selectedVersion = $null
$incompatible = New-Object 'System.Collections.Generic.List[string]'
foreach ($jdk in $candidates) {
    $java = Join-Path $jdk 'bin\java.exe'
    $javac = Join-Path $jdk 'bin\javac.exe'
    if (-not (Test-Path -LiteralPath $java -PathType Leaf)) { continue }
    if (-not (Test-Path -LiteralPath $javac -PathType Leaf)) { continue }
    $versionText = ''
    try { $versionText = (& $java -version 2>&1 | Out-String) } catch { continue }
    if ($versionText -match 'version\s+"(\d+)(?:\.[^"\s]*)?"') {
        $major = [int]$Matches[1]
        if ($major -ge 17 -and $major -le 23) {
            $selected = $jdk
            $selectedVersion = $major
            break
        }
        [void]$incompatible.Add("Java $major : $jdk")
    }
}

if ($null -eq $selected) {
    Write-Host ''
    Write-Host '[ERROR] No usable JDK 17-23 was detected.' -ForegroundColor Red
    if ($incompatible.Count -gt 0) {
        Write-Host 'Other installed versions:'
        $incompatible | ForEach-Object { Write-Host "  $_" }
    }
    Write-Host 'Install JDK 17 (Temurin 17 is suitable), or install Android Studio with bundled JBR 17/21.'
    Write-Host 'You may also specify its exact location in Command Prompt:'
    Write-Host '  set "LIGHTWHEEL_JDK_HOME=C:\Program Files\Eclipse Adoptium\jdk-17.x.x-hotspot"'
    Write-Host '  build-apk.bat'
    exit 2
}

$env:JAVA_HOME = $selected
$env:Path = (Join-Path $selected 'bin') + ';' + $env:Path

if ([string]::IsNullOrWhiteSpace($env:ANDROID_HOME)) {
    if (-not [string]::IsNullOrWhiteSpace($env:ANDROID_SDK_ROOT)) {
        $env:ANDROID_HOME = $env:ANDROID_SDK_ROOT
    } elseif (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
        $sdk = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
        if (Test-Path -LiteralPath $sdk -PathType Container) { $env:ANDROID_HOME = $sdk }
    }
}

Write-Host '============================================='
Write-Host ' LightWheel3D - Build Android debug APK'
Write-Host " JDK: $selected (Java $selectedVersion)"
if (-not [string]::IsNullOrWhiteSpace($env:ANDROID_HOME)) { Write-Host " SDK: $env:ANDROID_HOME" }
Write-Host '============================================='

$gradlew = Join-Path $root 'gradlew.bat'
if (-not (Test-Path -LiteralPath $gradlew -PathType Leaf)) {
    Write-Host '[ERROR] gradlew.bat not found.' -ForegroundColor Red
    exit 3
}

Push-Location $root
try {
    # Command-line -D wins over user/global gradle.properties JVM selection.
    & $gradlew '--no-daemon' "-Dorg.gradle.java.home=$selected" 'assembleDebug'
    $code = $LASTEXITCODE
} finally {
    Pop-Location
}
if ($null -eq $code -or $code -ne 0) {
    Write-Host "[ERROR] Gradle failed (exit code $code)." -ForegroundColor Red
    exit 4
}
$apk = Join-Path $root 'app\build\outputs\apk\debug\app-debug.apk'
if (-not (Test-Path -LiteralPath $apk -PathType Leaf)) {
    Write-Host '[ERROR] Gradle finished, but APK file was not found.' -ForegroundColor Red
    exit 5
}
Write-Host "[SUCCESS] $apk" -ForegroundColor Green
try { Start-Process explorer.exe -ArgumentList ('/select,"' + $apk + '"') } catch { }
exit 0
