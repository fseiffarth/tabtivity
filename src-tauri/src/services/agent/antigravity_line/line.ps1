# @DISPLAY@: Antigravity's status-line command (1.5.29+): records the tab's own
# conversation's context left, effort and title in <uid>.agyline and an approval
# wait in the turn record <uid>.turn - see the POSIX twin (line.sh) for the rule.
# Prints nothing, always exits 0. Managed by @DISPLAY@; do not edit.
$dir = @LIVE_DIR@
if ($env:@ENV@TAB_AGENT -ne 'agy' -or $env:ANTIGRAVITY_AGENT) { exit 0 }
$uuid = '^[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}$'
$uid = [string]$env:@ENV@TAB_UID
if ($uid -notmatch $uuid) { exit 0 }
try { $call = [Console]::In.ReadToEnd() | ConvertFrom-Json } catch { exit 0 }
if ($null -eq $call) { exit 0 }
$conv = [string]$call.conversation_id
if ($conv -notmatch $uuid) { exit 0 }
try {
  $recordFile = Join-Path $dir $uid
  if (-not (Test-Path -LiteralPath $recordFile -PathType Leaf)) { exit 0 }
  if ([IO.File]::ReadAllText($recordFile).Trim() -ne $conv) { exit 0 }
  # The approval wait: only from working, and only back from decision.
  $turnFile = Join-Path $dir "$uid.turn"
  $cur = ''
  if (Test-Path -LiteralPath $turnFile -PathType Leaf) { $cur = ([IO.File]::ReadAllText($turnFile) -split '\s+')[0] }
  $want = ''
  $pending = $call.tool_confirmation_pending -eq $true
  if (-not $pending -and $call.subagents) {
    foreach ($sub in $call.subagents) { if ($sub.tool_confirmation_pending -eq $true) { $pending = $true } }
  }
  if ($pending) {
    if ($cur -eq 'working') { $want = 'decision' }
  } elseif ($cur -eq 'decision') {
    $want = if ([string]$call.agent_state -eq 'idle') { 'done' } else { 'working' }
  }
  if ($want) {
    $now = [DateTimeOffset]::UtcNow.ToUnixTimeSeconds()
    [IO.File]::WriteAllText($turnFile, "$want $now")
  }
  # The figures.
  $size = $null; $left = $null; $effort = ''
  if ($call.context_window) {
    $size = $call.context_window.context_window_size
    $left = $call.context_window.remaining_percentage
  }
  if ($call.model -and $call.model.effort -is [string] -and $call.model.effort -match '^[A-Za-z0-9_-]{1,24}$') { $effort = $call.model.effort }
  $title = ''
  if ($call.conversation_title -is [string] -and $call.conversation_title.Length -le 600) { $title = $call.conversation_title }
  $lineFile = Join-Path $dir "$uid.agyline"
  $old = $null
  if (Test-Path -LiteralPath $lineFile -PathType Leaf) {
    try { $old = [IO.File]::ReadAllText($lineFile) } catch {}
  }
  if (-not $title -and $old) {
    try { $prev = $old | ConvertFrom-Json; if ($prev.c -eq $conv -and $prev.t -is [string]) { $title = $prev.t } } catch {}
  }
  function J($v) { if ($null -eq $v) { 'null' } else { ConvertTo-Json -InputObject $v -Compress } }
  $w = if ($size -is [ValueType]) { [long]$size } else { $null }
  $p = if ($left -is [ValueType]) { [double]$left } else { $null }
  $text = ('{{"c":{0},"w":{1},"p":{2},"e":{3},"t":{4}}}' -f (J $conv), (J $w), (J $p), (J $effort), (J $title)) + "`n"
  if ($text -ne $old) {
    $tmp = Join-Path $dir ".$uid.agyline.$PID"
    [IO.File]::WriteAllText($tmp, $text)
    Move-Item -LiteralPath $tmp -Destination $lineFile -Force
  }
} catch {}
exit 0
