$ErrorActionPreference = "Stop"
Set-Location $PSScriptRoot

$venvPython = Join-Path $PSScriptRoot ".venv\Scripts\python.exe"
$python = if (Test-Path $venvPython) { $venvPython } else { "python" }
$env:FLARECAST_API_URL = "http://127.0.0.1:8000"

Write-Host "[FlareCast] Starting FastAPI backend on $env:FLARECAST_API_URL ..."
$apiProc = Start-Process -FilePath $python -ArgumentList "-m", "uvicorn", "src.backend.app:app", "--host", "127.0.0.1", "--port", "8000", "--log-level", "warning" -PassThru -NoNewWindow

try {
    for ($i = 0; $i -lt 30; $i++) {
        try {
            $resp = Invoke-WebRequest -Uri "$env:FLARECAST_API_URL/health" -UseBasicParsing -TimeoutSec 2
            if ($resp.StatusCode -eq 200) {
                Write-Host "[FlareCast] Backend ready!"
                break
            }
        } catch {
            Start-Sleep -Milliseconds 500
        }
    }
    Write-Host "[FlareCast] Launching Streamlit dashboard on http://127.0.0.1:8501 ..."
    & $python -m streamlit run src/dashboard/app.py --server.port 8501
} finally {
    if ($apiProc -and -not $apiProc.HasExited) {
        Write-Host "[FlareCast] Stopping FastAPI backend..."
        Stop-Process -Id $apiProc.Id -Force -ErrorAction SilentlyContinue
    }
}
