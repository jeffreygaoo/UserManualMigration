using System;
using System.IO;
using System.Text;
using System.Net;
using System.Diagnostics;
using System.Collections.Generic;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Threading;

class Backend : IDisposable {
    public string Root=AppDomain.CurrentDomain.BaseDirectory, Config, Url;
    Process process; IntPtr job=IntPtr.Zero; object logGate=new object();
    public Backend(string config) { Config=config; }
    public string Python {get{return Path.Combine(Root,"runtime","python","python.exe");}}
    public void RefreshRuntimes() {
        var settings=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(Config));
        settings["node"]=Path.Combine(Root,"runtime","node","node.exe");
        settings["node_packages"]=Path.Combine(Root,"runtime","node","node_modules");
        settings["git"]=Path.Combine(Root,"runtime","git","cmd","git.exe");
        string temporary=Config+"."+Guid.NewGuid().ToString("N")+".tmp";
        try {File.WriteAllText(temporary,new JavaScriptSerializer().Serialize(settings),new UTF8Encoding(false));File.Replace(temporary,Config,null);}
        finally {if(File.Exists(temporary))File.Delete(temporary);}
    }
    public ProcessStartInfo Command(string module,string arguments) {
        var p=new ProcessStartInfo(Python,"-m "+module+" "+arguments);
        p.WorkingDirectory=Path.Combine(Root,"app");p.UseShellExecute=false;p.CreateNoWindow=true;
        p.RedirectStandardInput=true;p.RedirectStandardOutput=true;p.RedirectStandardError=true;
        p.StandardOutputEncoding=Encoding.UTF8;p.StandardErrorEncoding=Encoding.UTF8;
        var inherited=new List<string>();foreach(string name in p.EnvironmentVariables.Keys)if(name.StartsWith("MF_"))inherited.Add(name);
        foreach(string name in inherited)p.EnvironmentVariables.Remove(name);
        p.EnvironmentVariables["MF_CONFIG_FILE"]=Config;p.EnvironmentVariables["PYTHONUTF8"]="1";
        return p;
    }
    public string Run(string operation,string input=null) {
        using(var p=Process.Start(Command("manual_factory.deployment",operation+" --config "+Quote(Config)))) {
            if(input!=null)p.StandardInput.Write(input);p.StandardInput.Close();
            string output=p.StandardOutput.ReadToEnd(),error=p.StandardError.ReadToEnd();p.WaitForExit();
            if(p.ExitCode!=0)throw new Exception("操作未完成："+output+"\n"+error);
            return output.Trim();
        }
    }
    public static string Quote(string value){return "\""+value.Replace("\"","\\\"")+"\"";}
    public void Start() {
        var settings=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(File.ReadAllText(Config));
        Url="http://127.0.0.1:"+settings["port"].ToString();
        string logs=Path.Combine(Path.GetDirectoryName(Config),"logs");Directory.CreateDirectory(logs);
        string log=Path.Combine(logs,"service.log");
        if(File.Exists(log)&&new FileInfo(log).Length>5*1024*1024){if(File.Exists(log+".1"))File.Delete(log+".1");File.Move(log,log+".1");}
        job=CreateJobObject(IntPtr.Zero,null);
        var limits=new ExtendedLimits();limits.Basic.LimitFlags=0x2000;
        int size=Marshal.SizeOf(limits);IntPtr memory=Marshal.AllocHGlobal(size);
        try {Marshal.StructureToPtr(limits,memory,false);if(!SetInformationJobObject(job,9,memory,(uint)size))throw new Exception("无法创建进程托管。");}
        finally {Marshal.FreeHGlobal(memory);}
        process=new Process();process.StartInfo=Command("manual_factory.launcher","--startup-handshake");
        process.OutputDataReceived+=(s,e)=>{if(e.Data!=null)lock(logGate)File.AppendAllText(log,e.Data+Environment.NewLine,Encoding.UTF8);};
        process.ErrorDataReceived+=(s,e)=>{if(e.Data!=null)lock(logGate)File.AppendAllText(log,e.Data+Environment.NewLine,Encoding.UTF8);};
        process.Start();
        if(!AssignProcessToJobObject(job,process.Handle)){process.Kill();throw new Exception("进程托管失败，未启动工作台。");}
        process.BeginOutputReadLine();process.BeginErrorReadLine();
        process.StandardInput.WriteLine("START");process.StandardInput.Flush();
        for(int i=0;i<120;i++){
            if(process.HasExited)throw new Exception("后台服务启动失败，请查看日志："+log);
            try {var request=(HttpWebRequest)WebRequest.Create(Url+"/health");request.Timeout=500;request.Proxy=null;using(var response=request.GetResponse()){return;}}
            catch {Thread.Sleep(250);}
        }
        throw new Exception("后台启动超时，请查看日志："+log);
    }
    public bool Exited {get{return process!=null&&process.HasExited;}}
    public void Dispose(){if(job!=IntPtr.Zero){CloseHandle(job);job=IntPtr.Zero;}if(process!=null){process.WaitForExit(10000);process.Dispose();process=null;}}
    [StructLayout(LayoutKind.Sequential)]struct BasicLimits{public long ProcessTime,JobTime;public uint LimitFlags;public UIntPtr Min,Max;public uint Active;public UIntPtr Affinity;public uint Priority,Scheduling;}
    [StructLayout(LayoutKind.Sequential)]struct IoCounters{public ulong ReadOp,WriteOp,OtherOp,ReadBytes,WriteBytes,OtherBytes;}
    [StructLayout(LayoutKind.Sequential)]struct ExtendedLimits{public BasicLimits Basic;public IoCounters Io;public UIntPtr ProcessMemory,JobMemory,PeakProcessMemory,PeakJobMemory;}
    [DllImport("kernel32.dll",CharSet=CharSet.Unicode)]static extern IntPtr CreateJobObject(IntPtr attributes,string name);
    [DllImport("kernel32.dll")]static extern bool SetInformationJobObject(IntPtr job,int type,IntPtr information,uint size);
    [DllImport("kernel32.dll")]static extern bool AssignProcessToJobObject(IntPtr job,IntPtr process);
    [DllImport("kernel32.dll")]static extern bool CloseHandle(IntPtr handle);
}

class ToolContext : ApplicationContext {
    Backend backend;NotifyIcon tray;System.Windows.Forms.Timer monitor;
    public ToolContext(Backend service){
        backend=service;var menu=new ContextMenuStrip();
        menu.Items.Add("打开工作台",null,(s,e)=>Process.Start(backend.Url));
        menu.Items.Add("备份项目数据",null,(s,e)=>Backup());
        menu.Items.Add("打开日志目录",null,(s,e)=>Process.Start(Path.Combine(Path.GetDirectoryName(backend.Config),"logs")));
        menu.Items.Add("退出",null,(s,e)=>Exit());
        tray=new NotifyIcon{Icon=SystemIcons.Application,Text="项目手册管理工具",Visible=true,ContextMenuStrip=menu};
        tray.DoubleClick+=(s,e)=>Process.Start(backend.Url);
        monitor=new System.Windows.Forms.Timer{Interval=1500};monitor.Tick+=(s,e)=>{if(backend.Exited){MessageBox.Show("后台服务已退出，请查看日志后重新启动。");Close();}};monitor.Start();
        Process.Start(backend.Url);
    }
    void Backup(){
        bool stopped=false;
        monitor.Stop();tray.ContextMenuStrip.Enabled=false;
        try {
            backend.Run("maintenance-on");backend.Run("wait-idle --timeout 300");backend.Dispose();stopped=true;
            string result=backend.Run("backup --offline");
            MessageBox.Show("备份完成：\n"+result,"项目手册管理工具");
        }catch(Exception error){MessageBox.Show(error.Message,"备份未完成");}
        finally {
            try {backend.Run("maintenance-off");if(stopped)backend.Start();monitor.Start();tray.ContextMenuStrip.Enabled=true;}
            catch(Exception error){MessageBox.Show(error.Message);Close();}
        }
    }
    void Exit(){
        try {var status=new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(backend.Run("status"));if(Convert.ToInt32(status["pending_jobs"])>0&&MessageBox.Show("仍有导出任务，退出会中断任务。确认退出？","退出",MessageBoxButtons.YesNo)!=DialogResult.Yes)return;}
        catch{}
        Close();
    }
    void Close(){monitor.Stop();tray.Visible=false;tray.Dispose();backend.Dispose();ExitThread();}
}

class Program {
    [STAThread]static int Main(string[] args){
        Application.EnableVisualStyles();
        string profile=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"ManualManager");
        string config=Path.Combine(profile,"runtime.json");
        if(args.Length==2&&args[0]=="--smoke"){try{using(var smoke=new Backend(args[1])){smoke.RefreshRuntimes();smoke.Start();}Console.WriteLine("native-job-start-stop: passed");return 0;}catch(Exception e){Console.Error.WriteLine(e.Message);return 1;}}
        bool created;using(var mutex=new Mutex(true,@"Local\ManualManager",out created)){
            if(!created){MessageBox.Show("工具已经运行，请从系统托盘打开工作台。");return 0;}
            try {
                Directory.CreateDirectory(profile);var backend=new Backend(config);
                bool needs=!File.Exists(config);
                if(!needs)needs=!(bool)new JavaScriptSerializer().Deserialize<Dictionary<string,object>>(backend.Run("status"))["initialized"];
                if(needs&&!Setup(backend,profile))return 0;
                backend.RefreshRuntimes();backend.Run("ready");backend.Run("doctor");backend.Start();Application.Run(new ToolContext(backend));return 0;
            }catch(Exception error){MessageBox.Show(error.Message,"项目手册管理工具启动失败");return 1;}
        }
    }
    static bool Setup(Backend backend,string profile){
        var form=new Form{Text="项目手册管理工具 · 首次设置",Width=620,Height=300,StartPosition=FormStartPosition.CenterScreen,FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,MinimizeBox=false};
        var storage=new TextBox{Left=150,Top=25,Width=420,Text=Path.Combine(profile,"data")};
        var source=new TextBox{Left=150,Top=70,Width=330};
        var browse=new Button{Left=490,Top=68,Width=80,Text="选择目录"};
        browse.Click+=(s,e)=>{using(var dialog=new FolderBrowserDialog()){if(dialog.ShowDialog()==DialogResult.OK)source.Text=dialog.SelectedPath;}};
        var password=new TextBox{Left=150,Top=120,Width=420,UseSystemPasswordChar=true};
        var submit=new Button{Left=420,Top=195,Width=150,Text="初始化并启动"};
        form.Controls.AddRange(new Control[]{new Label{Left=20,Top=28,Width=120,Text="数据保存目录"},storage,new Label{Left=20,Top=73,Width=120,Text="手册源目录（可空）"},source,browse,new Label{Left=20,Top=123,Width=130,Text="systemuser 初始密码"},password,new Label{Left=150,Top=155,Width=420,Text="密码 10～256 字符，仅在初始化时设置，不写入配置。"},submit});
        bool result=false;submit.Click+=(s,e)=>{
            if(password.Text.Length<10||password.Text.Length>256){MessageBox.Show("密码长度须为 10～256 字符。");return;}
            submit.Enabled=false;
            try {
                var settings=new Dictionary<string,object>{{"format",1},{"mode","windows"},{"host","127.0.0.1"},{"port",8765},{"storage",storage.Text},{"backups",Path.Combine(profile,"backups")},{"allowed_roots",String.IsNullOrWhiteSpace(source.Text)?new string[0]:new[]{source.Text}},{"node",Path.Combine(backend.Root,"runtime","node","node.exe")},{"node_packages",Path.Combine(backend.Root,"runtime","node","node_modules")},{"git",Path.Combine(backend.Root,"runtime","git","cmd","git.exe")},{"git_hosts",new[]{"github.com"}},{"secret_backend","windows"}};
                string input=new JavaScriptSerializer().Serialize(new Dictionary<string,object>{{"config",settings},{"password",password.Text}});
                backend.Run("setup-stdin",input);password.Clear();result=true;form.Close();
            }catch(Exception error){MessageBox.Show(error.Message,"初始化失败");submit.Enabled=true;}
        };
        if(File.Exists(backend.Config)){storage.Enabled=false;source.Enabled=false;browse.Enabled=false;}
        form.AcceptButton=submit;form.ShowDialog();return result;
    }
}
