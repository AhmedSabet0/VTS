<#
  NetTwin-Forwarder: tells NetTwin who signs in where.

  On a domain controller it sends the list of accounts and the Security log events about sign-ins,
  wrong passwords, lockouts and changes to accounts. On a workstation it sends the sessions of that
  computer: sign-in, sign-out, locked screen and, only if asked for, the programs that were started.

  It only sends. It changes nothing on this computer, opens no port, and takes no order from NetTwin.
  Install-NetTwinForwarder.ps1 puts it in place as a scheduled task. Its log is forwarder.log beside it.
#>
[CmdletBinding()]
param(
    [string]$ConfigFile,
    [switch]$Once
)
$ErrorActionPreference = 'Stop'
$Version = '1.0'
$Folder = Split-Path -Parent $MyInvocation.MyCommand.Path
if (-not $ConfigFile) { $ConfigFile = Join-Path $Folder 'forwarder.json' }
$LogFile = Join-Path (Split-Path -Parent $ConfigFile) 'forwarder.log'
$StateFile = Join-Path (Split-Path -Parent $ConfigFile) 'forwarder.state'
$Batch = 500
try { [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12 } catch { }

function Write-Log([string]$Text) {
    $line = '{0:yyyy-MM-dd HH:mm:ss}  {1}' -f (Get-Date), $Text
    if ($Once) { Write-Host $line }
    try {
        if ((Test-Path $LogFile) -and (Get-Item $LogFile).Length -gt 1MB) { Move-Item $LogFile "$LogFile.old" -Force }
        Add-Content -Path $LogFile -Value $line -Encoding UTF8
    } catch { }
}

# ------------------------------------------------------------------ which events
function Get-Filter([string]$Role, [bool]$Programs, [long]$After) {
    $rec = if ($After -gt 0) { " and (EventRecordID &gt; $After)" } else { '' }
    $ids = { param($list) '(' + (($list | ForEach-Object { "EventID=$_" }) -join ' or ') + ')' }
    $type = "*[EventData[Data[@Name='LogonType']='2' or Data[@Name='LogonType']='7' or Data[@Name='LogonType']='10' or Data[@Name='LogonType']='11' or Data[@Name='LogonType']='12' or Data[@Name='LogonType']='13']]"
    $part = New-Object System.Collections.Generic.List[string]
    # sessions at this computer. Network and service logons are left out: they are programs, not people
    $part.Add("*[System[(EventID=4624 or EventID=4634)$rec]] and $type")
    $part.Add("*[System[$(& $ids @(4625,4647,4778,4779,4800,4801,4608,1102))$rec]]")
    # accounts: created, disabled, password reset, unlocked, added to a group or taken out of it
    $part.Add("*[System[$(& $ids @(4720,4722,4723,4724,4725,4726,4740,4767))$rec]]")
    $part.Add("*[System[$(& $ids @(4728,4729,4732,4733,4756,4757))$rec]]")
    if ($Role -eq 'dc') { $part.Add("*[System[$(& $ids @(4768,4771,4776))$rec]]") }
    if ($Programs) { $part.Add("*[System[(EventID=4688)$rec]]") }
    '<QueryList><Query Id="0" Path="Security">' + (($part | ForEach-Object { "<Select Path=""Security"">$_</Select>" }) -join '') + '</Query></QueryList>'
}

# Reads the next events after the bookmark. Returns @{ Events; Bookmark }. The bookmark lets Windows go
# straight to the place; without it (the first time, or after a restart) the record number is used.
function Read-SecurityLog([string]$Filter, $Bookmark, [int]$Max) {
    # the filter names the log itself, so the path has to be a real null, as Get-WinEvent -FilterXml passes it
    $query = [System.Diagnostics.Eventing.Reader.EventLogQuery]::new([NullString]::Value, [System.Diagnostics.Eventing.Reader.PathType]::LogName, $Filter)
    $reader = [System.Diagnostics.Eventing.Reader.EventLogReader]::new($query, [System.Diagnostics.Eventing.Reader.EventBookmark]$Bookmark)
    $list = New-Object System.Collections.Generic.List[object]
    try {
        while ($list.Count -lt $Max) {
            $e = $reader.ReadEvent()
            if ($null -eq $e) { break }
            $Bookmark = $e.Bookmark
            $list.Add([pscustomobject]@{ Id = $e.Id; RecordId = $e.RecordId; TimeCreated = $e.TimeCreated; MachineName = $e.MachineName; Xml = $e.ToXml() })
            $e.Dispose()
        }
    } finally { $reader.Dispose() }
    @{ Events = $list; Bookmark = $Bookmark }
}

function Get-NewestRecord {
    $e = Get-WinEvent -LogName Security -MaxEvents 1 -ErrorAction SilentlyContinue
    if ($e) { [long]$e.RecordId } else { 0 }
}

# One event as NetTwin wants it, or nothing when it is about a computer account or a service
function ConvertTo-Row($Event) {
    $x = ([xml]$Event.Xml).Event
    $data = @{}
    if ($x.EventData) { foreach ($d in @($x.EventData.Data)) { if ($d.Name) { $data[$d.Name] = [string]$d.'#text' } } }
    if ($x.UserData) { foreach ($n in @($x.UserData.ChildNodes)) { foreach ($c in @($n.ChildNodes)) { if ($c.LocalName -ne '#text') { $data[$c.LocalName] = [string]$c.InnerText } } } }
    $who = [string]$data['TargetUserName']
    if ($Event.Id -eq 4688) { $who = [string]$data['SubjectUserName']; if ($data['TargetUserName'] -and $data['TargetUserName'] -ne '-') { $who = [string]$data['TargetUserName'] } }
    if ($who.EndsWith('$') -and $Event.Id -in 4624, 4625, 4634, 4647, 4688, 4768, 4771, 4776) { return }
    # the fields that hold keys and hashes of tickets are of no use here
    foreach ($k in @('LogonGuid', 'ResponseTicket', 'CertThumbprint', 'CertSerialNumber', 'CertIssuerName')) { $data.Remove($k) }
    @{ id = [int]$Event.Id; rec = [long]$Event.RecordId; time = $Event.TimeCreated.ToUniversalTime().ToString('yyyy-MM-ddTHH:mm:ss.ffffffZ'); computer = [string]$Event.MachineName; data = $data }
}

# ------------------------------------------------------------------ the list of accounts
function ConvertTo-Sid([byte[]]$b) {
    $auth = 0L
    for ($i = 2; $i -lt 8; $i++) { $auth = $auth * 256 + $b[$i] }
    $sid = "S-$($b[0])-$auth"
    for ($i = 0; $i -lt $b[1]; $i++) { $sid += '-' + [BitConverter]::ToUInt32($b, 8 + 4 * $i) }
    $sid
}
function Get-First($Entry, [string]$Name) {
    if ($Entry.Attributes.Contains($Name)) { $v = $Entry.Attributes[$Name].GetValues([string]); if ($v.Count) { return [string]$v[0] } }
    ''
}
function Connect-Directory {
    Add-Type -AssemblyName System.DirectoryServices.Protocols
    $net = [System.Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties()
    $name = if ($net.DomainName) { "$($net.HostName).$($net.DomainName)" } else { $net.HostName }
    $c = New-Object System.DirectoryServices.Protocols.LdapConnection((New-Object System.DirectoryServices.Protocols.LdapDirectoryIdentifier($name, 389)))
    $c.AuthType = [System.DirectoryServices.Protocols.AuthType]::Negotiate   # as this computer: no password anywhere
    $c.SessionOptions.ProtocolVersion = 3
    $c.SessionOptions.Signing = $true
    $c.SessionOptions.Sealing = $true
    $c.Bind()
    $c
}
function Search-Directory($Connection, [string]$Base, [string]$Filter, [string[]]$Attributes, [string]$Scope = 'Subtree') {
    $page = New-Object System.DirectoryServices.Protocols.PageResultRequestControl(500)
    $req = New-Object System.DirectoryServices.Protocols.SearchRequest($Base, $Filter, [System.DirectoryServices.Protocols.SearchScope]$Scope, $Attributes)
    if ($Scope -eq 'Subtree') { [void]$req.Controls.Add($page) }
    while ($true) {
        $res = $Connection.SendRequest($req)
        foreach ($e in $res.Entries) { $e }
        $back = $res.Controls | Where-Object { $_ -is [System.DirectoryServices.Protocols.PageResultResponseControl] } | Select-Object -First 1
        if (-not $back -or -not $back.Cookie -or $back.Cookie.Length -eq 0) { break }
        $page.Cookie = $back.Cookie
    }
}
function Get-Directory {
    $c = Connect-Directory
    try {
        $root = @(Search-Directory $c '' '(objectClass=*)' @('defaultNamingContext', 'configurationNamingContext') 'Base')[0]
        $base = Get-First $root 'defaultNamingContext'
        $dns = (($base -split ',' | Where-Object { $_ -like 'DC=*' } | ForEach-Object { $_.Substring(3) }) -join '.')
        $ref = @(Search-Directory $c (Get-First $root 'configurationNamingContext') "(&(objectClass=crossRef)(nCName=$base))" @('nETBIOSName'))
        $netbios = if ($ref.Count) { Get-First $ref[0] 'nETBIOSName' } else { '' }
        # who can change the domain: members of Administrators, also through another group
        $admins = @{}
        $g = @(Search-Directory $c $base '(&(objectClass=group)(objectSid=S-1-5-32-544))' @('distinguishedName'))
        if ($g.Count) {
            $dn = (Get-First $g[0] 'distinguishedName') -replace '\\', '\5c' -replace '\(', '\28' -replace '\)', '\29' -replace '\*', '\2a'
            foreach ($e in (Search-Directory $c $base "(&(objectCategory=person)(objectClass=user)(memberOf:1.2.840.113556.1.4.1941:=$dn))" @('sAMAccountName'))) { $admins[(Get-First $e 'sAMAccountName')] = $true }
        }
        $users = New-Object System.Collections.Generic.List[object]
        $want = @('sAMAccountName', 'displayName', 'department', 'title', 'objectSid', 'memberOf', 'userAccountControl', 'msDS-User-Account-Control-Computed')
        foreach ($e in (Search-Directory $c $base '(&(objectCategory=person)(objectClass=user))' $want)) {
            $sam = Get-First $e 'sAMAccountName'
            if (-not $sam -or $sam -eq 'krbtgt') { continue }
            $sid = if ($e.Attributes.Contains('objectSid')) { ConvertTo-Sid ([byte[]]$e.Attributes['objectSid'].GetValues([byte[]])[0]) } else { '' }
            $groups = @()
            if ($e.Attributes.Contains('memberOf')) { $groups = @($e.Attributes['memberOf'].GetValues([string]) | ForEach-Object { if ($_ -match '^CN=((?:\\.|[^,])+)') { $Matches[1] -replace '\\(.)', '$1' } }) }
            $uac = 0; [void][int]::TryParse((Get-First $e 'userAccountControl'), [ref]$uac)
            $now = 0; [void][int]::TryParse((Get-First $e 'msDS-User-Account-Control-Computed'), [ref]$now)
            $users.Add(@{ sam = $sam; display = (Get-First $e 'displayName'); dept = (Get-First $e 'department'); title = (Get-First $e 'title'); sid = $sid
                    groups = $groups; enabled = -not ($uac -band 2); locked = [bool]($now -band 16); admin = $admins.ContainsKey($sam) })
        }
        @{ users = $users.ToArray(); domain = @{ dns = $dns; netbios = $netbios } }
    } finally { $c.Dispose() }
}

# ------------------------------------------------------------------ sending
function Send-ToNetTwin($Body) {
    $json = ConvertTo-Json -InputObject $Body -Depth 6 -Compress
    Invoke-RestMethod -Uri "$($Config.Url)/api/ingest/windows" -Method Post -Headers @{ Authorization = "Bearer $($Config.Token)" } `
        -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($json)) -TimeoutSec 60 -UseBasicParsing
}
function Get-SendError($Record) {
    $code = 0
    try { $code = [int]$Record.Exception.Response.StatusCode } catch { }
    if ($code -eq 401) { return 'NetTwin refused the token. Make a new one in Settings, Active Directory, and run the installer again.' }
    if ($code) { return "NetTwin answered with an error, HTTP $code. $($Record.ErrorDetails.Message)" }
    "NetTwin cannot be reached at $($Config.Url): $($Record.Exception.Message)"
}
function Save-State { Set-Content -Path $StateFile -Value ([string]$script:After) -Encoding ASCII }

$script:After = 0L; $script:Mark = $null; $script:Told = [datetime]::MinValue; $script:Listed = [datetime]::MinValue; $script:Problem = ''

function Invoke-Cycle {
    $me = $env:COMPUTERNAME
    if (-not $me) { $me = [Net.Dns]::GetHostName() }
    $hello = @{ computer = $me; role = $Config.Role; version = $Version; programs = [bool]$Config.Programs }
    $sent = 0; $script:Problem = ''

    if ($Config.Role -eq 'dc' -and ((Get-Date) - $script:Listed).TotalMinutes -ge 15) {
        $dir = $null
        try { $dir = Get-Directory } catch { $script:Problem = "The list of accounts could not be read: $($_.Exception.Message)"; Write-Log $script:Problem }
        $script:Listed = Get-Date
        if ($dir) {
            [void](Send-ToNetTwin ($hello + $dir))
            $script:Told = Get-Date
            if ($Once) { Write-Log "Sent $($dir.users.Count) accounts of $($dir.domain.dns)." }
        }
    }
    while ($true) {
        try {
            $newest = Get-NewestRecord
            if ($newest -gt 0 -and $newest -lt $script:After) { Write-Log 'The Security log starts again from the beginning.'; $script:After = 0L; $script:Mark = $null }
            $got = Read-SecurityLog (Get-Filter $Config.Role ([bool]$Config.Programs) $(if ($script:Mark) { 0 } else { $script:After })) $script:Mark $Batch
        } catch {
            $script:Problem = "The Security log could not be read: $($_.Exception.Message)"
            $script:Mark = $null
            Write-Log $script:Problem
            break
        }
        $n = $got.Events.Count
        if (-not $n) { break }
        $rows = New-Object System.Collections.Generic.List[object]
        foreach ($e in $got.Events) { $r = ConvertTo-Row $e; if ($r) { $rows.Add($r) } }
        if ($rows.Count) { [void](Send-ToNetTwin ($hello + @{ events = $rows.ToArray() })); $script:Told = Get-Date; $sent += $rows.Count }
        # only now: what was not taken is read again the next time
        $script:After = [long]$got.Events[$n - 1].RecordId
        $script:Mark = $got.Bookmark
        Save-State
        if ($n -lt $Batch) { break }
    }
    if (((Get-Date) - $script:Told).TotalSeconds -ge 60 -or $script:Problem) {
        [void](Send-ToNetTwin ($hello + @{ error = $script:Problem }))
        $script:Told = Get-Date
    }
    $sent
}

# ------------------------------------------------------------------ run
if ($MyInvocation.InvocationName -eq '.') { return }   # only the functions are wanted
$Config = Get-Content -Path $ConfigFile -Raw -Encoding UTF8 | ConvertFrom-Json
$Config.Url = ([string]$Config.Url).TrimEnd('/')
if (Test-Path $StateFile) { $script:After = [long](Get-Content $StateFile -TotalCount 1) }
else {
    # the first time: go back a day, so there is something to see at once
    $ms = [long]$Config.BackfillHours * 3600000
    $first = Get-WinEvent -FilterXml "<QueryList><Query Id=""0"" Path=""Security""><Select Path=""Security"">*[System[TimeCreated[timediff(@SystemTime) &lt;= $ms]]]</Select></Query></QueryList>" -MaxEvents 1 -Oldest -ErrorAction SilentlyContinue
    $script:After = if ($first) { [Math]::Max(0L, [long]$first.RecordId - 1) } else { Get-NewestRecord }
    Save-State
}
if ($Once) {
    try { $n = Invoke-Cycle; Write-Log "Sent $n events."; if ($script:Problem) { exit 2 }; exit 0 }
    catch { Write-Log (Get-SendError $_); exit 1 }
}
Write-Log "Started, version $Version, for $($Config.Url)"
$wait = 10; $last = ''
while ($true) {
    try {
        [void](Invoke-Cycle)
        if ($last) { Write-Log 'Contact with NetTwin is back.' }
        $wait = 10; $last = ''
    } catch {
        $text = Get-SendError $_
        if ($text -ne $last) { Write-Log $text }
        $last = $text
        $wait = [Math]::Min(300, $wait * 2)
    }
    Start-Sleep -Seconds $wait
}
