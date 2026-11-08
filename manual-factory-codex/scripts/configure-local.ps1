param([string]$Python,[string]$ConfigFile)
$ErrorActionPreference='Stop'
[Console]::InputEncoding=[System.Text.UTF8Encoding]::new($false)
[Console]::OutputEncoding=[System.Text.UTF8Encoding]::new($false)
$root=Split-Path -Parent $PSScriptRoot
if (-not $Python) { $Python=Join-Path $root '.venv/Scripts/python.exe' }
$target=if ($ConfigFile) { [IO.Path]::GetFullPath($ConfigFile) } else { Join-Path $root '.local/settings.json' }
if (Test-Path -LiteralPath $target) { throw '配置已存在，请先审查原配置；向导不会覆盖。' }
$sourcePath=Read-Host '允许导入的手册根目录（不能是整个磁盘）'
$storagePath=Read-Host '项目存储目录（须与手册源分开）'
$nodePath=Read-Host 'Node 可执行文件完整路径'
$packagesPath=Read-Host '包含 marked 的 node_modules 目录'
$value=@{storage=$storagePath;allowed_roots=@($sourcePath);node=$nodePath;node_packages=$packagesPath}
$temporary=Join-Path (Split-Path -Parent $target) ('setup-'+[guid]::NewGuid().ToString('N')+'.json')
New-Item -ItemType Directory -Force (Split-Path -Parent $target) | Out-Null
Push-Location $root
try {
    $value | ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $temporary -Encoding utf8
    & $Python -m manual_factory.local_config $temporary
    if ($LASTEXITCODE -ne 0) { throw '配置校验未通过，未保存 settings.json。' }
    Move-Item -LiteralPath $temporary -Destination $target -ErrorAction Stop
    Write-Host '本地非敏感配置已保存。请另行通过启动环境配置 MF_ACCOUNTS，再运行 start-local.ps1。'
} finally {
    if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary }
    Pop-Location
}
