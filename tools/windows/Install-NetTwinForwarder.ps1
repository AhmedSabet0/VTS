<#
  Puts NetTwin-Forwarder.ps1 in place as a scheduled task. Run it in PowerShell as administrator.

  On EVERY domain controller (each one knows only the sign-ins it checked itself):
      .\Install-NetTwinForwarder.ps1 -Url http://SERVER:8080 -Token TOKEN

  On a workstation, for the sign-out and the locked screen too:
      .\Install-NetTwinForwarder.ps1 -Url http://SERVER:8080 -Token TOKEN -Role Workstation
      add -Programs to record which programs are started

  To take it away again:
      .\Install-NetTwinForwarder.ps1 -Uninstall

  The token is made in NetTwin: Settings, Active Directory.
#>
#Requires -Version 5.1
#Requires -RunAsAdministrator
[CmdletBinding()]
param(
    [string]$Url,
    [string]$Token,
    [ValidateSet('DC', 'Workstation')][string]$Role = 'DC',
    [switch]$Programs,
    [ValidateRange(0, 720)][int]$BackfillHours = 24,
    [switch]$KeepAudit,
    [switch]$Uninstall
)
$ErrorActionPreference = 'Stop'
$Task = 'NetTwin Forwarder'
$Dir = Join-Path $env:ProgramFiles 'NetTwin'
$Script = Join-Path $Dir 'NetTwin-Forwarder.ps1'

function Remove-Forwarder {
    if (Get-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue) {
        Stop-ScheduledTask -TaskName $Task -ErrorAction SilentlyContinue
        Unregister-ScheduledTask -TaskName $Task -Confirm:$false
    }
}
if ($Uninstall) {
    Remove-Forwarder
    if (Test-Path $Dir) { Remove-Item $Dir -Recurse -Force }
    Write-Host 'NetTwin Forwarder is removed. The audit policy stays as it is.' -ForegroundColor Green
    return
}
if (-not $Url -or -not $Token) { throw 'Give -Url and -Token. NetTwin shows the whole command in Settings, Active Directory.' }
$Url = $Url.TrimEnd('/')
$isDc = (Get-CimInstance Win32_ComputerSystem).DomainRole -ge 4
if ($Role -eq 'DC' -and -not $isDc) { throw 'This computer is not a domain controller. For a workstation or a server add: -Role Workstation' }

# 1. the script itself, in a folder only administrators and the system can open: the token is in there
Write-Host '1/4  Copying the script'
Remove-Forwarder
New-Item -ItemType Directory -Path $Dir -Force | Out-Null
& icacls.exe $Dir /inheritance:r /grant:r '*S-1-5-18:(OI)(CI)F' '*S-1-5-32-544:(OI)(CI)F' | Out-Null
if ($LASTEXITCODE) { throw "The rights on $Dir could not be set" }
$beside = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'NetTwin-Forwarder.ps1'
if (Test-Path $beside) { Copy-Item $beside $Script -Force }
else { Invoke-WebRequest -Uri "$Url/tools/windows/NetTwin-Forwarder.ps1" -OutFile $Script -UseBasicParsing }
$conf = [ordered]@{ Url = $Url; Token = $Token; Role = $(if ($Role -eq 'DC') { 'dc' } else { 'pc' }); Programs = [bool]$Programs; BackfillHours = $BackfillHours }
Set-Content -Path (Join-Path $Dir 'forwarder.json') -Value (ConvertTo-Json $conf) -Encoding UTF8

# 2. what Windows writes to its Security log. The numbers are the same in every language of Windows
if ($KeepAudit) { Write-Host '2/4  The audit policy stays as it is' }
else {
    Write-Host '2/4  Switching on the audit events that are needed'
    $sub = [ordered]@{ 'Logon' = '0CCE9215'; 'Logoff' = '0CCE9216'; 'Account Lockout' = '0CCE9217'; 'Other Logon/Logoff Events' = '0CCE921C'
        'User Account Management' = '0CCE9235'; 'Security Group Management' = '0CCE9237' }
    if ($Role -eq 'DC') { $sub['Credential Validation'] = '0CCE923F'; $sub['Kerberos Authentication Service'] = '0CCE9242' }
    if ($Programs) { $sub['Process Creation'] = '0CCE922B' }
    foreach ($k in $sub.Keys) {
        & auditpol.exe /set "/subcategory:{$($sub[$k])-69AE-11D9-BED3-505054503030}" /success:enable /failure:enable | Out-Null
        if ($LASTEXITCODE) { Write-Warning "$k could not be switched on" }
    }
    if ($Programs) {
        $key = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System\Audit'
        New-Item -Path $key -Force | Out-Null
        New-ItemProperty -Path $key -Name ProcessCreationIncludeCmdLine_Enabled -Value 1 -PropertyType DWord -Force | Out-Null
    }
    Write-Host '     If a Group Policy sets the advanced audit policy, it wins over this. Switch the same ones on there.'
}

# 3. one round now, so a wrong address or token shows here and not in a log file
Write-Host '3/4  Sending what is there to NetTwin'
$ps = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
& $ps -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $Script -Once
$first = $LASTEXITCODE

# 4. and from now on by itself, as the system account, from the moment the computer starts
Write-Host '4/4  Starting the task'
$action = New-ScheduledTaskAction -Execute $ps -Argument "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File `"$Script`""
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -StartWhenAvailable -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
Register-ScheduledTask -TaskName $Task -Action $action -Trigger (New-ScheduledTaskTrigger -AtStartup) -Settings $settings `
    -Principal (New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest) -Description 'Tells NetTwin who signs in where' -Force | Out-Null
Start-ScheduledTask -TaskName $Task

if ($first -eq 0) { Write-Host "Done. $env:COMPUTERNAME is on the People page of NetTwin." -ForegroundColor Green }
else { Write-Warning "The task is running, but the first round failed. The reason is above and in $Dir\forwarder.log" }
