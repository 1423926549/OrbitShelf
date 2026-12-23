# Task registration only. Task Scheduler starts the client directly.
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
try {
    $exe = $env:ORBIT_TASK_EXE
    $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $hash = [Security.Cryptography.SHA256]::Create().ComputeHash(
        [Text.Encoding]::UTF8.GetBytes($sid + '|' + $exe.ToLowerInvariant()))
    $name = 'Orbit - Check for updates - ' + [BitConverter]::ToString($hash,0,8).Replace('-','')
    $service = New-Object -ComObject Schedule.Service
    $service.Connect()
    $root = $service.GetFolder('\')
    $existing = $null
    try { $existing = $root.GetTask($name) } catch {
        if ($_.Exception.HResult -notin @(-2147024894,-2147024893)) { throw }
    }
    if ($existing) {
        $actions = $existing.Definition.Actions
        if ($actions.Count -ne 1 -or $actions.Item(1).Path -ne $exe -or
            $actions.Item(1).Arguments -ne '--check-once') {
            throw '同名任务已存在，未修改该任务。'
        }
        if ($env:ORBIT_TASK_ENABLE -eq '0') {
            $root.DeleteTask($name,0)
        } elseif (-not $existing.Enabled) {
            $existing.Enabled = $true
        }
    } elseif ($env:ORBIT_TASK_ENABLE -eq '1') {
        $task = $service.NewTask(0)
        $task.RegistrationInfo.Description = '星轨每 30 分钟检查应用更新和新上架应用。可在星轨的「后台与通知」中关闭。'
        $task.Principal.UserId = $sid
        $task.Principal.LogonType = 3 # InteractiveToken
        $task.Principal.RunLevel = 0
        $task.Settings.MultipleInstances = 2 # IgnoreNew
        $task.Settings.StartWhenAvailable = $true
        $task.Settings.DisallowStartIfOnBatteries = $false
        $task.Settings.StopIfGoingOnBatteries = $false
        # Opening the store or an installer must not be interrupted by a task time limit.
        $task.Settings.ExecutionTimeLimit = 'PT0S'
        $trigger = $task.Triggers.Create(1)
        $trigger.StartBoundary = (Get-Date).AddMinutes(30).ToString('s')
        $trigger.Repetition.Interval = 'PT30M'
        $action = $task.Actions.Create(0)
        $action.Path = $exe
        $action.Arguments = '--check-once'
        $null = $root.RegisterTaskDefinition($name,$task,2,$sid,$null,3,$null)
    }
    exit 0
} catch {
    [Console]::Error.WriteLine($_.Exception.Message)
    exit 1
}
