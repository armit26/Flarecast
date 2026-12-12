$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$venvPython = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
$python = if (Test-Path $venvPython) { $venvPython } else { "python" }
$apiUrl = "http://127.0.0.1:8000"
$dashUrl = "http://127.0.0.1:8080/src/dashboard/?api=$apiUrl"

Write-Host "[FlareCast] Starting FastAPI backend on $apiUrl ..."
$apiProc = Start-Process -FilePath $python -ArgumentList "-m", "uvicorn", "src.backend.app:app", "--host", "127.0.0.1", "--port", "8000", "--log-level", "warning" -PassThru -NoNewWindow

Write-Host "[FlareCast] Starting dashboard server on http://127.0.0.1:8080 ..."
$webProc = Start-Process -FilePath $python -ArgumentList "-m", "http.server", "8080", "--bind", "127.0.0.1" -PassThru -NoNewWindow

try {
    for ($i = 0; $i -lt 30; $i++) {
        try {
            $resp = Invoke-WebRequest -Uri "$apiUrl/health" -UseBasicParsing -TimeoutSec 2
            if ($resp.StatusCode -eq 200) {
                Write-Host "[FlareCast] Backend ready! Opening $dashUrl"
                break
            }
        } catch {
            Start-Sleep -Milliseconds 500
        }
    }
    Start-Process $dashUrl
    Write-Host "[FlareCast] Running live. Press Ctrl+C to stop."
    Wait-Process -Id $apiProc.Id
} finally {
    foreach ($p in @($apiProc, $webProc)) {
        if ($p -and -not $p.HasExited) {
            Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
        }
    }
}
