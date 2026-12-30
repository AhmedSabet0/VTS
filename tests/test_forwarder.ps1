<# The script for the domain controller, without a Windows log behind it: the functions that read the
   log and the directory are replaced, everything else runs as it is and talks to a real NetTwin.

       pwsh tests/test_forwarder.ps1 -Url http://127.0.0.1:8080 -Token TOKEN -Work FOLDER
   tests/test_people.py starts it when it finds PowerShell. #>
param([string]$Url, [string]$Token, [string]$Work)
$ErrorActionPreference = 'Stop'
@{ Url = "$Url/"; Token = $Token; Role = 'dc'; Programs = $false; BackfillHours = 24 } | ConvertTo-Json | Set-Content (Join-Path $Work 'forwarder.json') -Encoding UTF8
. (Join-Path $PSScriptRoot '../tools/windows/NetTwin-Forwarder.ps1') -ConfigFile (Join-Path $Work 'forwarder.json')
$Config = Get-Content (Join-Path $Work 'forwarder.json') -Raw | ConvertFrom-Json
$Config.Url = $Config.Url.TrimEnd('/')
$env:COMPUTERNAME = 'SCA-DC-ISM01'
$fail = 0
function T([string]$Name, $Ok, $Got) { if ($Ok) { "ok   $Name" } else { "FAIL $Name -> $Got"; $script:fail++ } }

function New-Event([int]$Id, [long]$Rec, [hashtable]$Data, [string]$Pc = 'SCA-DC-ISM01.vts.internal', [int]$Ago = 0) {
    $d = ($Data.Keys | ForEach-Object { "<Data Name='$_'>$([Security.SecurityElement]::Escape($Data[$_]))</Data>" }) -join ''
    $body = if ($Id -eq 1102) { "<UserData><LogFileCleared xmlns='http://manifests.microsoft.com/win/2004/08/windows/eventlog'>$(($Data.Keys | ForEach-Object { "<$_>$($Data[$_])</$_>" }) -join '')</LogFileCleared></UserData>" } else { "<EventData>$d</EventData>" }
    [pscustomobject]@{ Id = $Id; RecordId = $Rec; TimeCreated = (Get-Date).AddMinutes(-$Ago); MachineName = $Pc
        Xml = "<Event xmlns='http://schemas.microsoft.com/win/2004/08/events/event'><System><EventID>$Id</EventID></System>$body</Event>" }
}
$script:Log = @(
    (New-Event 4768 101 @{ TargetUserName = 'm.adel'; TargetDomainName = 'VTS.INTERNAL'; ServiceName = 'krbtgt'; Status = '0x0'; IpAddress = '::ffff:10.1.6.1'; ResponseTicket = 'AAAA' } -Ago 50),
    (New-Event 4768 102 @{ TargetUserName = 'VTS-TD1-PS01$'; Status = '0x0'; IpAddress = '::ffff:10.1.6.1' } -Ago 49),
    (New-Event 4771 103 @{ TargetUserName = 't.ragab'; Status = '0x18'; IpAddress = '::ffff:10.1.6.1' } -Ago 48),
    (New-Event 1102 104 @{ SubjectUserName = 'adm.zaki'; SubjectDomainName = 'VTS' } -Ago 47))
$script:Asked = @()
function Get-NewestRecord { ($script:Log | Measure-Object RecordId -Maximum).Maximum }
function Read-SecurityLog([string]$Filter, $Bookmark, [int]$Max) {
    [xml]$Filter | Out-Null   # it has to be well formed
    $script:Asked += , @($Filter, $Bookmark)
    $from = if ($Bookmark) { $Bookmark } elseif ($Filter -match 'EventRecordID &gt; (\d+)') { [long]$Matches[1] } else { 0 }
    $l = New-Object System.Collections.Generic.List[object]
    foreach ($e in $script:Log) { if ($e.RecordId -gt $from -and $l.Count -lt $Max) { $l.Add($e); $Bookmark = $e.RecordId } }
    @{ Events = $l; Bookmark = $Bookmark }
}
function Get-Directory { @{ users = @(@{ sam = 'm.adel'; display = 'Mostafa Adel'; dept = 'Movement'; title = 'Operator'; sid = 'S-1-5-21-1-2-3-1102'; groups = @('VTS Operators'); enabled = $true; locked = $false; admin = $false }); domain = @{ dns = 'vts.internal'; netbios = 'VTS' } } }

T 'the filter asks for sign-ins at the controller' ((Get-Filter 'dc' $false 7) -match '4768' -and (Get-Filter 'dc' $false 7) -match 'EventRecordID &gt; 7') (Get-Filter 'dc' $false 7)
T 'and not on a workstation, where programs are only read when asked for' ((Get-Filter 'pc' $false 0) -notmatch '4768|4688' -and (Get-Filter 'pc' $true 0) -match '4688') (Get-Filter 'pc' $true 0)
$r = ConvertTo-Row $script:Log[0]
T 'the ticket itself is not sent' (-not $r.data.ContainsKey('ResponseTicket') -and $r.data['TargetUserName'] -eq 'm.adel') ($r | ConvertTo-Json -Depth 4)
T 'a computer account is left out' ($null -eq (ConvertTo-Row $script:Log[1])) ''
$n = Invoke-Cycle
T 'the first round sends three of the four' ($n -eq 3) $n
T 'it remembers how far it read' ((Get-Content (Join-Path $Work 'forwarder.state')) -eq '104') (Get-Content (Join-Path $Work 'forwarder.state'))
T 'nothing new, nothing sent' ((Invoke-Cycle) -eq 0) ''
T 'from then on it uses the bookmark of Windows' ($script:Asked[-1][1] -eq 104 -and $script:Asked[-1][0] -notmatch 'EventRecordID') ($script:Asked[-1] -join ' ')

# NetTwin away: the place in the log does not move, and the event goes out later
$script:Log += New-Event 4768 105 @{ TargetUserName = 't.ragab'; Status = '0x0'; IpAddress = '::ffff:10.1.6.1' }
$good = $Config.Url; $Config.Url = 'http://127.0.0.1:9'
$err = ''; try { [void](Invoke-Cycle) } catch { $err = Get-SendError $_ }
T 'NetTwin away: it says so' ($err -match 'cannot be reached at http://127.0.0.1:9') $err
T '  and keeps its place' ((Get-Content (Join-Path $Work 'forwarder.state')) -eq '104') (Get-Content (Join-Path $Work 'forwarder.state'))
$Config.Url = $good
T '  and sends it when it is back' ((Invoke-Cycle) -eq 1) ''
$tok = $Config.Token; $Config.Token = 'wrong'; $script:Log += New-Event 4768 106 @{ TargetUserName = 't.ragab'; Status = '0x0'; IpAddress = '-' }
$err = ''; try { [void](Invoke-Cycle) } catch { $err = Get-SendError $_ }
T 'a token that is not valid any more: it says what to do' ($err -match 'Make a new one in Settings') $err
$Config.Token = $tok
# more than one push can carry
$script:Log += 1..1200 | ForEach-Object { New-Event 4771 (200 + $_) @{ TargetUserName = 'svc.old'; Status = '0x18'; IpAddress = '::ffff:10.9.9.9' } }
T 'a long backlog goes out in parts' ((Invoke-Cycle) -eq 1201) ''
# the log was cleared and counts from one again
$script:Log = @(New-Event 4768 3 @{ TargetUserName = 'm.adel'; Status = '0x0'; IpAddress = '::ffff:10.1.6.1' })
T 'a log that starts again is read from its beginning' ((Invoke-Cycle) -eq 1) ''
exit $fail
