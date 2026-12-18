#Requires -Version 7.0
# Copy a local Windows build into a user-selected portable installation.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Destination,
    [switch]$DesktopShortcut,
    [switch]$ImportPreviewSettings
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$source = (Resolve-Path -LiteralPath (Join-Path $root 'src-tauri\target\release\orbit.exe')).Path
if (![IO.Path]::IsPathFullyQualified($Destination)) { throw 'Specify an absolute destination folder' }
$destinationDir = [IO.Path]::GetFullPath($Destination)
if ($destinationDir -eq [IO.Path]::GetPathRoot($destinationDir)) {throw 'Select a dedicated folder'}
$target = Join-Path $destinationDir 'Orbit.exe'
$data = Join-Path $destinationDir 'OrbitData'
if ([IO.File]::Exists($target)) {
    if (!(Test-Path -LiteralPath $data -PathType Container)) { throw 'Not an Orbit portable directory' }
    if (Get-Process -Name Orbit -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $target }) {
        throw "Close the running copy of $target before updating"
    }
}
if ($DesktopShortcut) {
    $desktop = [Environment]::GetFolderPath('DesktopDirectory')
    $shortcutPath = Join-Path $desktop 'Orbit 星轨.lnk'
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($shortcutPath)
    if ((Test-Path -LiteralPath $shortcutPath) -and ($shortcut.TargetPath -ne $target -or $shortcut.Arguments)) {
        throw "A different shortcut already exists: $shortcutPath"
    }
}
[void][IO.Directory]::CreateDirectory($data)
if ($ImportPreviewSettings) {
    foreach ($name in @('downloads.json','library.json')) {
        $settings = Join-Path $root "dist-preview\OrbitData\$name"
        $copy = Join-Path $data $name
        if ((Test-Path -LiteralPath $settings -PathType Leaf) -and !(Test-Path -LiteralPath $copy)) {
            [IO.File]::Copy($settings,$copy,$false)
        }
    }
}
$stage = Join-Path $destinationDir ('Orbit-' + [Guid]::NewGuid() + '.tmp')
[IO.File]::Copy($source, $stage, $false)
if ((Get-FileHash -LiteralPath $stage).Hash -ne (Get-FileHash -LiteralPath $source).Hash) {
    throw 'The executable did not pass verification'
}
if ([IO.File]::Exists($target)) {
    [IO.File]::Move($stage, $target, $true)
} else {
    [IO.File]::Move($stage, $target)
}
if ($DesktopShortcut) {
    $shortcut.TargetPath = $target
    $shortcut.WorkingDirectory = $destinationDir
    $shortcut.IconLocation = "$target,0"
    $shortcut.Description = 'Orbit 星轨应用商店'
    $shortcut.Save()
    Write-Output $shortcutPath
}
Write-Output $target
