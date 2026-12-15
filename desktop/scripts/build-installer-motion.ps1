param([Parameter(Mandatory)][string]$OutputDir)
$ErrorActionPreference = 'Stop'
$version = '1.0.3537.50'
$package = Join-Path $OutputDir "Microsoft.Web.WebView2.$version.nupkg"
if (!(Test-Path -LiteralPath $package)) {
    Save-Package -Name Microsoft.Web.WebView2 -RequiredVersion $version -ProviderName NuGet `
        -Source 'https://www.nuget.org/api/v2' -Path $OutputDir -Force | Out-Null
}
if ((Get-FileHash -LiteralPath $package -Algorithm SHA256).Hash -ne '5EA526BBD728ADDA0DA4D31219267E96460494A427E4894C4E09D9F320F4B9AA') {
    throw 'WEBVIEW2_SDK_HASH_MISMATCH'
}
$zip = [IO.Compression.ZipFile]::OpenRead($package)
try {
    foreach ($entry in @('lib/net462/Microsoft.Web.WebView2.Core.dll','runtimes/win-x86/native/WebView2Loader.dll','LICENSE.txt')) {
        $dest = Join-Path $OutputDir ([IO.Path]::GetFileName($entry))
        [IO.Compression.ZipFileExtensions]::ExtractToFile($zip.GetEntry($entry), $dest, $true)
    }
} finally { $zip.Dispose() }

$compiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework/v4.0.30319/csc.exe'
$source = (Resolve-Path (Join-Path $PSScriptRoot '../installer/MotionWindow.cs')).Path
$minimize = Join-Path $PSScriptRoot '../installer/assets/action-minimize.bmp'
& $compiler /nologo /target:winexe /platform:x86 /codepage:65001 /optimize+ `
    "/reference:$OutputDir/Microsoft.Web.WebView2.Core.dll" `
    "/resource:$minimize,minimize.bmp" `
    "/resource:$OutputDir/motion.html,motion.html" "/out:$OutputDir/NaumiMotion.exe" `
    $source
if ($LASTEXITCODE -ne 0) { throw 'INSTALLER_MOTION_BUILD_FAILED' }
