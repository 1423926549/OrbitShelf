# Run from the project directory after building the Windows client.
param([switch]$CheckDownloads, [string]$TestRoot, [string]$ExpectedInstalled)
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes,System.Windows.Forms
$exe = (Resolve-Path 'src-tauri/target/release/orbit.exe').Path
if ($CheckDownloads) {
    if (!$TestRoot) { $TestRoot = Join-Path (Get-Location) 'tmp' }
    $testDir = Join-Path (Resolve-Path -LiteralPath $TestRoot).Path ('desktop-' + [Guid]::NewGuid())
    Write-Output "Isolated test copy: $testDir"
    $profileDir = New-Item -ItemType Directory -Path (Join-Path $testDir 'OrbitData') -Force
    $packageDir = Join-Path $testDir '安装包'
    $configFile = Join-Path $profileDir.FullName 'downloads.json'
    $config = @{directory = $testDir; autoInstall = $true} | ConvertTo-Json
    [IO.File]::WriteAllText($configFile, $config)
    $exe = (Copy-Item -LiteralPath $exe -Destination $testDir -PassThru).FullName
}
$previous = $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = '--force-renderer-accessibility'
$testApp = Start-Process -FilePath $exe -WindowStyle Hidden -PassThru
try {
    $desktop = [System.Windows.Automation.AutomationElement]::RootElement
    $byProcess = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::ProcessIdProperty, $testApp.Id)
    $button = [System.Windows.Automation.PropertyCondition]::new(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::Button)
    $deadline = (Get-Date).AddSeconds(28)
    do {
        Start-Sleep -Milliseconds 300
        if ($testApp.HasExited) { throw "Orbit exited with $($testApp.ExitCode)" }
        $window = $desktop.FindAll([System.Windows.Automation.TreeScope]::Children, $byProcess) |
            Where-Object { $_.Current.ClassName -eq 'Tauri Window' } | Select-Object -First 1
        if ($window) {
            $footer = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $button) |
                Where-Object { $_.Current.Name -match '本地服务|连接失败|刷新商店' } | Select-Object -Last 1
        }
    } until ($footer -or (Get-Date) -gt $deadline)
    if (!$footer) { throw 'No footer button found in the initial window' }
    $bounds = $window.Current.BoundingRectangle
    $screen = [System.Windows.Forms.Screen]::FromHandle([IntPtr]$window.Current.NativeWindowHandle)
    $area = $screen.WorkingArea
    $bottom = $footer.Current.BoundingRectangle.Bottom
    [PSCustomObject]@{
        WorkArea = $area.ToString()
        StartupBounds = $bounds.ToString()
        FooterBottom = $bottom
        LowerMargin = $area.Bottom - $bounds.Bottom
    } | Format-List
    if ($bounds.Left -lt $area.Left -or $bounds.Top -lt $area.Top -or
        $bounds.Right -gt $area.Right -or $bounds.Bottom -gt $area.Bottom -or
        $bottom -gt $bounds.Bottom -or $bottom -le $bounds.Top) {
        throw 'Window or footer outside the working area'
    }
    if ($ExpectedInstalled) {
        $end = (Get-Date).AddSeconds(12)
        do {
            $launch = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $button) |
                Where-Object { $_.Current.Name -eq ('打开' + $ExpectedInstalled) } | Select-Object -First 1
            if (!$launch) {Start-Sleep -Milliseconds 250}
        } until ($launch -or (Get-Date) -gt $end)
        if (!$launch -or !$launch.Current.IsEnabled) {throw "Open button missing for $ExpectedInstalled"}
        Write-Output "Enabled action: $($launch.Current.Name)"
    }
    if ($CheckDownloads) {
        function Find-OrbitControl([string]$label) {
            $condition = [System.Windows.Automation.PropertyCondition]::new(
                [System.Windows.Automation.AutomationElement]::NameProperty, $label)
            $end = (Get-Date).AddSeconds(8)
            do {
                $control = $window.FindFirst([System.Windows.Automation.TreeScope]::Descendants, $condition)
                if ($control) { return $control }
                Start-Sleep -Milliseconds 200
            } while ((Get-Date) -lt $end)
            throw "Missing control: $label"
        }
        function Invoke-OrbitButton($element) {
            $element.GetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern).Invoke()
        }
        Invoke-OrbitButton (Find-OrbitControl '设置')
        function Select-OrbitDirectory([string]$label,[string]$path) {
            $null = New-Item -ItemType Directory -Path $path -Force
            Invoke-OrbitButton (Find-OrbitControl $label)
            $end = (Get-Date).AddSeconds(10)
            do {
                Start-Sleep -Milliseconds 250
                $picker = $desktop.FindAll([System.Windows.Automation.TreeScope]::Children, $byProcess) |
                    Where-Object { $_.Current.ClassName -eq '#32770' } | Select-Object -First 1
            } until ($picker -or (Get-Date) -gt $end)
            if (!$picker) { throw 'Missing native folder dialog' }
            try {
                Start-Sleep -Milliseconds 500
                $ok = $picker.FindAll([System.Windows.Automation.TreeScope]::Descendants,$button) |
                    Where-Object { $_.Current.AutomationId -eq '1' } | Select-Object -First 1
                if (!$ok) { throw 'Missing OK button' }
                $target = $picker.FindFirst([System.Windows.Automation.TreeScope]::Descendants,
                    [System.Windows.Automation.PropertyCondition]::new([System.Windows.Automation.AutomationElement]::NameProperty,(Split-Path -Leaf $path)))
                $target.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern).Select()
                Start-Sleep -Milliseconds 350
                Invoke-OrbitButton $ok
                Start-Sleep -Milliseconds 1700
            } finally {
                $remaining = $desktop.FindAll([System.Windows.Automation.TreeScope]::Children,$byProcess) |
                    Where-Object { $_.Current.ClassName -eq '#32770' } | Select-Object -First 1
                if ($remaining) {
                    $remaining.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).Close()
                }
            }
        }
        Select-OrbitDirectory '更改目录' $packageDir
        $saved = Get-Content -LiteralPath $configFile -Raw -Encoding utf8 | ConvertFrom-Json
        if ($saved.directory -ne $packageDir) {
            $window.FindAll([System.Windows.Automation.TreeScope]::Descendants,[System.Windows.Automation.Condition]::TrueCondition) |
                Where-Object { $_.Current.Name -match '目录|拒绝|无法|错误|安装包|选择' } | ForEach-Object { $_.Current.Name }
            throw 'Folder selection did not persist'
        }
        Write-Output 'Native download directory picker passed'
        $installDir = Join-Path $testDir '我的 Apps'
        Invoke-OrbitButton (Find-OrbitControl '关闭')
        Start-Sleep -Milliseconds 300
        $saved | Add-Member -MemberType NoteProperty -Name installDirectory -Value $testDir -Force
        [IO.File]::WriteAllText($configFile, ($saved | ConvertTo-Json))
        Invoke-OrbitButton (Find-OrbitControl '设置')
        Select-OrbitDirectory '更改安装目录' $installDir
        $saved = Get-Content -LiteralPath $configFile -Raw -Encoding utf8 | ConvertFrom-Json
        if ($saved.directory -ne $packageDir -or $saved.installDirectory -ne $installDir) { throw 'Install folder selection did not persist' }
        Invoke-OrbitButton (Find-OrbitControl '恢复默认安装目录')
        Start-Sleep -Milliseconds 500
        $saved = Get-Content -LiteralPath $configFile -Raw -Encoding utf8 | ConvertFrom-Json
        if ($saved.installDirectory -or $saved.directory -ne $packageDir) { throw 'Install folder reset failed' }
        Write-Output 'Native install directory picker and reset passed'
        $toggleCondition = [System.Windows.Automation.PropertyCondition]::new(
            [System.Windows.Automation.AutomationElement]::IsTogglePatternAvailableProperty, $true)
        $toggle = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $toggleCondition) |
            Where-Object { $_.Current.Name -eq '下载完成后自动安装' } | Select-Object -First 1
        $toggle.GetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern).Toggle()
        Start-Sleep -Milliseconds 700
        $saved = Get-Content -LiteralPath $configFile -Raw -Encoding utf8 | ConvertFrom-Json
        if ($saved.autoInstall -ne $false -or $saved.directory -ne $packageDir) { throw 'Preferences mismatch' }
        Write-Output 'Desktop preferences persisted, auto-install is disabled'
        Invoke-OrbitButton (Find-OrbitControl '关闭')
        Start-Sleep -Milliseconds 400
        $get = $window.FindAll([System.Windows.Automation.TreeScope]::Descendants, $button) |
            Where-Object { $_.Current.Name -match '^获取.+' } | Select-Object -First 1
        Invoke-OrbitButton $get
        $end = (Get-Date).AddSeconds(40)
        do {
            Start-Sleep -Milliseconds 400
            $observed = Get-ChildItem -LiteralPath $packageDir -Filter 'orbit-*.exe' -ErrorAction SilentlyContinue
        } until ($observed -or (Get-Date) -gt $end)
        if (!$observed) { throw 'No verified package in test folder' }
        Write-Output "Download only: $($observed.Name) $($observed.Length) bytes"
    }
} finally {
    $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS = $previous
    if ($window -and !$testApp.HasExited) {
        $window.GetCurrentPattern([System.Windows.Automation.WindowPattern]::Pattern).Close()
    }
}
