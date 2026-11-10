$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Windows.Forms
$programRoot=[IO.Path]::GetFullPath((Join-Path $env:LOCALAPPDATA 'Programs/ManualManager'))
$target=[IO.Path]::GetFullPath($PSScriptRoot)
if (-not $target.StartsWith($programRoot+[IO.Path]::DirectorySeparatorChar,[StringComparison]::OrdinalIgnoreCase)) { throw '卸载目录不在工具安装目录内。' }
$running=$null
if ([Threading.Mutex]::TryOpenExisting('Local\ManualManager',[ref]$running)) { $running.Dispose();[Windows.Forms.MessageBox]::Show('请先从托盘退出工具。');exit 1 }
if ([Windows.Forms.MessageBox]::Show('卸载程序文件？项目数据、备份和配置会保留。','卸载',[Windows.Forms.MessageBoxButtons]::YesNo) -ne 'Yes') { exit }
Set-Location $env:TEMP
Remove-Item -LiteralPath $target -Recurse -Force
foreach($directory in @([Environment]::GetFolderPath('DesktopDirectory'),[Environment]::GetFolderPath('Programs'))) {
    $shortcut=Join-Path $directory '项目手册管理工具.lnk'
    if(Test-Path -LiteralPath $shortcut){Remove-Item -LiteralPath $shortcut}
}
Remove-Item -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\ManualManager' -ErrorAction SilentlyContinue
[Windows.Forms.MessageBox]::Show('程序已卸载。项目数据仍保存在原数据目录。')
