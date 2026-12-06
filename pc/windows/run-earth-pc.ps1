# EARTH TERRARIUM PC compute engine launcher (Windows PowerShell 5+)
# Keeps the PC awake while computing (the display may turn off), then runs the engine with the memory limit from the config.
param([Parameter(ValueFromRemainingArguments = $true)] $Rest)
$sig = '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'
$power = Add-Type -MemberDefinition $sig -Name Power -Namespace EarthTerrarium -PassThru
# ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001): no sleep, display can turn off
$null = $power::SetThreadExecutionState([uint32]2147483649)
$mem = 2048
$cfg = Join-Path $env:APPDATA 'EARTH TERRARIUM\pc-config.json'
if (Test-Path $cfg) { try { $mem = [int]((Get-Content -Raw -Encoding UTF8 $cfg | ConvertFrom-Json).memoryMB) } catch { } }
$heap = [Math]::Max(512, $mem)
try {
  & node "--max-old-space-size=$heap" (Join-Path $PSScriptRoot 'earth-pc.mjs') @Rest
} finally {
  $null = $power::SetThreadExecutionState([uint32]2147483648)
}
