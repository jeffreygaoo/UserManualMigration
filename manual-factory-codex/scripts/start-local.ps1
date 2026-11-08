param([string]$Python,[int]$Port=8000,[string]$ConfigFile,[switch]$CheckOnly)
$ErrorActionPreference='Stop'
$root=Split-Path -Parent $PSScriptRoot
if (-not $Python) { $Python=Join-Path $root '.venv/Scripts/python.exe' }
Push-Location $root
try {
    if ($ConfigFile -and -not (Test-Path -LiteralPath $ConfigFile)) { throw '指定的本地配置文件不存在。' }
    if (-not $ConfigFile) { $ConfigFile=Join-Path $root '.local/settings.json' }
    if (Test-Path -LiteralPath $ConfigFile) {
        $validated=& $Python -m manual_factory.local_config $ConfigFile
        if ($LASTEXITCODE -ne 0) { throw '本地配置校验失败。' }
        $config=$validated | ConvertFrom-Json
        $env:MF_STORAGE=$config.storage
        $env:MF_ALLOWED_ROOTS=ConvertTo-Json -InputObject @($config.allowed_roots) -Compress
        $env:MF_NODE=$config.node
        $env:MF_NODE_PACKAGES=$config.node_packages
    }
    & $Python -m manual_factory.local_tools doctor --port $Port
    if ($LASTEXITCODE -ne 0) { throw '环境检查未通过，请查看上方检查结果。' }
    if ($CheckOnly) { Write-Host '配置与运行时检查通过；未启动服务，账户尚未验证。'; return }
    if (-not $env:MF_ACCOUNTS) { throw '请通过安全的启动环境配置 MF_ACCOUNTS。' }
    if (-not $env:MF_NODE -or -not $env:MF_NODE_PACKAGES) { throw '请配置 MF_NODE 和 MF_NODE_PACKAGES。' }
    & (Join-Path $PSScriptRoot 'serve.ps1') -Python $Python -Port $Port
} finally { Pop-Location }
