$ErrorActionPreference = "Stop"

$logDir = Join-Path $PSScriptRoot "logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$logFile = Join-Path $logDir "helpline-$(Get-Date -Format 'yyyy-MM-dd_HHmmss').log"

Write-Host "Starting diabetic foot helpline..." -ForegroundColor Green
Add-Content $logFile "=== Mee Aarogyam Helpline ==="
Add-Content $logFile "Started: $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"

Get-Process cloudflared -ErrorAction SilentlyContinue | Stop-Process -Force

$job = Start-Job -ScriptBlock {
  cloudflared tunnel --url http://localhost:4000 2>&1
}

$tunnelUrl = $null
$deadline = (Get-Date).AddSeconds(30)
while ((Get-Date) -lt $deadline -and -not $tunnelUrl) {
  $output = Receive-Job $job 2>$null
  foreach ($line in $output) {
    if ($line -match 'https://[a-zA-Z0-9-]+\.trycloudflare\.com') {
      $tunnelUrl = $matches[0]
      break
    }
  }
  if (-not $tunnelUrl) { Start-Sleep -Milliseconds 500 }
}

if (-not $tunnelUrl) {
  Write-Host "ERROR: Could not detect tunnel URL" -ForegroundColor Red
  exit 1
}

$envPath = Join-Path $PSScriptRoot ".env"
$envContent = Get-Content $envPath -Raw
$envContent = $envContent -replace 'PUBLIC_BASE_URL=.*', "PUBLIC_BASE_URL=$tunnelUrl"
Set-Content $envPath $envContent

Write-Host "Tunnel: $tunnelUrl" -ForegroundColor Cyan
Write-Host "Log file: $logFile" -ForegroundColor Yellow
Write-Host "Update VOBiz -> POST $tunnelUrl/voice" -ForegroundColor Magenta
Write-Host "Dial +918071387306" -ForegroundColor Green
Write-Host "----------------------------------------" -ForegroundColor DarkGray
Add-Content $logFile "Tunnel: $tunnelUrl"

npm start 2>&1 | ForEach-Object {
  $line = "$_"
  Write-Host $line
  Add-Content $logFile "$(Get-Date -Format 'HH:mm:ss') $line"
}
