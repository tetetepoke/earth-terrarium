# EARTH TERRARIUM PC compute engine launcher (Windows PowerShell 5+)
# Keeps the PC awake while computing (the display may turn off), then runs the engine.
param([Parameter(ValueFromRemainingArguments = $true)] $Rest)
$sig = '[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint esFlags);'
$power = Add-Type -MemberDefinition $sig -Name Power -Namespace EarthTerrarium -PassThru
# ES_CONTINUOUS (0x80000000) | ES_SYSTEM_REQUIRED (0x00000001): no sleep, display can turn off
$null = $power::SetThreadExecutionState([uint32]2147483649)
try {
  & node "--max-old-space-size=4096" (Join-Path $PSScriptRoot 'earth-pc.mjs') @Rest
  if ($LASTEXITCODE -ne 0) { Write-Host "計算エンジンがエラーで止まりました。記録は %LOCALAPPDATA%\EARTH TERRARIUM\pc\errors.log にあります。"; Read-Host "Enter で閉じます" }
} finally {
  $null = $power::SetThreadExecutionState([uint32]2147483648)
}
