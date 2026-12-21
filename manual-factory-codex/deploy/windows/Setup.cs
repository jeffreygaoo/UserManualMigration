using System;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Windows.Forms;
using System.Diagnostics;
using System.Text;
using System.Threading;
using Microsoft.Win32;

class Setup {
    const string Hash="__PAYLOAD_SHA__";
    const string Version="__RELEASE_VERSION__";
    [STAThread]static int Main(string[] args){
        Application.EnableVisualStyles();
        try {
            string payload=Path.Combine(AppDomain.CurrentDomain.BaseDirectory,"payload.zip");
            using(var file=File.OpenRead(payload))using(var sha=SHA256.Create()){
                if(BitConverter.ToString(sha.ComputeHash(file)).Replace("-","").ToLowerInvariant()!=Hash)throw new Exception("安装包校验失败，请重新下载。");
            }
            if(args.Length==1&&args[0]=="--verify-only"){Console.WriteLine("installer-payload: passed");return 0;}
            bool smoke=args.Length==2&&args[0]=="--smoke-install";
            string target=smoke?Path.GetFullPath(args[1]):Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"Programs","ManualManager",Version);
            if(Directory.Exists(target))throw new Exception("该版本目录已存在，请先退出并卸载此版本后重试。项目数据不会随卸载删除。");
            if(!smoke){
                Mutex running;if(Mutex.TryOpenExisting(@"Local\ManualManager",out running)){running.Dispose();throw new Exception("请先从系统托盘退出项目手册管理工具，再安装。");}
                if(MessageBox.Show("将安装项目手册管理工具 "+Version+"。\n安装位置："+target+"\n已有项目数据保留。","安装",MessageBoxButtons.OKCancel)!=DialogResult.OK)return 0;
                using(var key=Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\ManualManager")){
                    string previous=key==null?null:key.GetValue("InstallLocation") as string;
                    string config=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"ManualManager","runtime.json");
                    if(previous!=null&&File.Exists(config)&&File.Exists(Path.Combine(previous,"runtime","python","python.exe"))){
                        var p=new ProcessStartInfo(Path.Combine(previous,"runtime","python","python.exe"),"-m manual_factory.deployment prepare-upgrade --offline --config \""+config+"\"");
                        p.WorkingDirectory=Path.Combine(previous,"app");p.UseShellExecute=false;p.CreateNoWindow=true;
                        var inherited=new System.Collections.Generic.List<string>();foreach(string name in p.EnvironmentVariables.Keys)if(name.StartsWith("MF_"))inherited.Add(name);
                        foreach(string name in inherited)p.EnvironmentVariables.Remove(name);
                        using(var process=Process.Start(p)){process.WaitForExit();if(process.ExitCode!=0)throw new Exception("升级前备份未完成，未安装新版本。请先处理导出队列和运行状态。");}
                    }
                }
            }
            Directory.CreateDirectory(target);
            using(var archive=ZipFile.OpenRead(payload))foreach(var entry in archive.Entries){
                string path=Path.GetFullPath(Path.Combine(target,entry.FullName));
                if(!path.StartsWith(target.TrimEnd(Path.DirectorySeparatorChar)+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new Exception("安装包路径无效。");
                if(entry.FullName.EndsWith("/")){Directory.CreateDirectory(path);continue;}
                Directory.CreateDirectory(Path.GetDirectoryName(path));entry.ExtractToFile(path);
            }
            if(!smoke){
                string executable=Path.Combine(target,"ManualManager.exe");
                Type shellType=Type.GetTypeFromProgID("WScript.Shell");dynamic shell=Activator.CreateInstance(shellType);
                foreach(string folder in new[]{Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory),Environment.GetFolderPath(Environment.SpecialFolder.Programs)}){
                    dynamic link=shell.CreateShortcut(Path.Combine(folder,"项目手册管理工具.lnk"));link.TargetPath=executable;link.WorkingDirectory=target;link.Save();
                }
                using(var key=Registry.CurrentUser.CreateSubKey(@"Software\Microsoft\Windows\CurrentVersion\Uninstall\ManualManager")){
                    key.SetValue("DisplayName","项目手册管理工具");key.SetValue("DisplayVersion",Version);key.SetValue("Publisher","Manual Manager");
                    key.SetValue("InstallLocation",target);key.SetValue("UninstallString","powershell.exe -NoProfile -ExecutionPolicy Bypass -File \""+Path.Combine(target,"uninstall.ps1")+"\"");
                }
                if(MessageBox.Show("安装完成，是否立即打开工具？","项目手册管理工具",MessageBoxButtons.YesNo)==DialogResult.Yes)Process.Start(executable);
            }
            return 0;
        }catch(Exception error){if(args.Length>0)Console.Error.WriteLine(error.Message);else MessageBox.Show(error.Message,"安装未完成");return 1;}
    }
}
