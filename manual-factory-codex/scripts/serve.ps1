param(
    [string]$Python,
    [int]$Port = 8000,
    [switch]$BuildFrontend
)
$ErrorActionPreference = 'Stop'
$workspace = Split-Path -Parent $PSScriptRoot
if ([string]::IsNullOrWhiteSpace($Python)) { $Python = Join-Path $workspace '.venv/Scripts/python.exe' }
if (-not $env:MF_ACCOUNTS) { throw '请先设置 MF_ACCOUNTS；服务不启用匿名编辑。' }
if ($Port -lt 1024 -or $Port -gt 65535) { throw 'Port 必须在 1024 到 65535 之间。' }
Push-Location $workspace
$worker = $null
try {
    if ($BuildFrontend) {
        Push-Location (Join-Path $workspace 'frontend')
        try {
            & npm.cmd run build
            if ($LASTEXITCODE -ne 0) { throw '前端构建失败；请先在 frontend 执行 npm ci --ignore-scripts。' }
        } finally { Pop-Location }
    }
    & $Python -m manual_factory.launcher --port $Port
    if ($LASTEXITCODE -ne 0) { throw '本机服务或 worker 异常退出，已尝试停止同组进程。' }
} finally {
    if ($null -ne $worker -and -not $worker.HasExited) {
        & "$env:SystemRoot/System32/taskkill.exe" /PID $worker.Id /T /F | Out-Null
    }
    Pop-Location
}
