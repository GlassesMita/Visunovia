// Compile with the Windows .NET Framework csc.exe. No runtime shell or modern .NET needed.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

sealed class CheckForm : Form
{
    readonly Label phase = new Label(), headline = new Label(), note = new Label();
    readonly TextBox output = new TextBox(), log = new TextBox();
    readonly ProgressBar progress = new ProgressBar();
    readonly Button finish = new Button();
    bool running = true;
    readonly Verification check = new Verification();
    readonly Color ink = Color.FromArgb(20, 45, 68);

    public CheckForm()
    {
        Text = "Visunovia · 原生播放器环境验证";
        Font = new Font("Microsoft YaHei UI", 10F);
        BackColor = Color.FromArgb(244, 247, 250);
        ForeColor = ink;
        AutoScaleMode = AutoScaleMode.Font;
        StartPosition = FormStartPosition.CenterScreen;
        ClientSize = new Size(690, 495);
        MinimumSize = new Size(610, 465);
        var table = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(22, 16, 22, 14), ColumnCount = 1 };
        table.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
        foreach (int h in new[] { 47, 32, 22, 0, 32, 36, 45 })
            table.RowStyles.Add(h == 0 ? new RowStyle(SizeType.Percent, 100) : new RowStyle(SizeType.Absolute, h));
        Controls.Add(table);
        headline.Font = new Font(Font.FontFamily, 17F, FontStyle.Bold);
        headline.Text = "原生播放器验证";
        phase.Text = "准备检查系统 .NET 环境…";
        note.Text = "验证完成后可复制结果压缩包。";
        note.ForeColor = Color.DimGray;
        log.Multiline = true;
        log.ScrollBars = ScrollBars.Vertical;
        foreach (TextBox box in new[] { log, output }) {
            box.ReadOnly = true;
            box.BackColor = Color.White;
            box.ForeColor = ink;
            box.BorderStyle = BorderStyle.FixedSingle;
        }
        foreach (Control control in new Control[] { headline, phase, progress, log, note, output }) {
            table.Controls.Add(control);
            control.Dock = DockStyle.Fill;
        }
        finish.Text = "停止验证";
        finish.Size = new Size(110, 36);
        finish.Anchor = AnchorStyles.Right;
        finish.Click += delegate { Close(); };
        table.Controls.Add(finish);
        FormClosing += delegate(object sender, FormClosingEventArgs e) {
            if (!running || e.CloseReason != CloseReason.UserClosing) return;
            e.Cancel = true;
            if (!check.StopRequested && MessageBox.Show(this,
                "停止当前测试并保存已经生成的日志和截图？", "停止验证",
                MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) == DialogResult.Yes) {
                check.StopRequested = true;
                finish.Enabled = false;
                phase.Text = "正在停止，等待保存结果…";
            }
        };
        Shown += Run;
    }

    async void Run(object sender, EventArgs args)
    {
        check.Progress = delegate(int percent, string text) {
            BeginInvoke((Action)delegate {
                phase.Text = text;
                progress.Value = percent;
                log.AppendText(DateTime.Now.ToString("HH:mm:ss") + "    " + text + Environment.NewLine);
            });
        };
        try {
            await Task.Run((Action)check.Execute);
            output.Text = check.Archive;
            output.Select(output.TextLength, 0);
            output.ScrollToCaret();
            progress.Value = 100;
            string status = check.Status;
            headline.Text = status == "PASS" ? "全部通过" : status == "BLOCKED" ? "环境不符合要求" :
                status == "PARTIAL" ? "部分通过 · 音频未验证" : status == "CANCELLED" ? "已停止" : "验证失败";
            headline.ForeColor = status == "PASS" ? Color.SeaGreen : Color.DarkOrange;
            phase.Text = check.Detail;
            log.AppendText(status + "    " + check.Detail + Environment.NewLine);
            note.Text = "请将下面的结果压缩包复制回开发机";
        } catch (Exception ex) {
            headline.Text = "无法完成验证";
            phase.Text = "请检查目录权限与剩余磁盘空间，详细错误见下方日志。";
            note.Text = "已生成的文件位于";
            output.Text = check.Results;
            log.AppendText(ex.Message);
        } finally {
            running = false;
            finish.Text = "关闭";
            finish.Enabled = true;
        }
    }

    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new CheckForm());
    }
}

sealed class Verification
{
    const string FixturePassword = "NativeDemo-41-测试";
    static readonly bool Auto = ArchiveTrust.AccessMode == 0;
    static readonly string PackageFormat = "VNPN/" + ArchiveTrust.PackageVersion;
    static readonly string OpenedPackage = PackageFormat + " NativeAOT package opened";
    static readonly int TitleCycles = ArchiveTrust.TitleCycles;
    public volatile bool StopRequested;
    readonly string root = AppDomain.CurrentDomain.BaseDirectory;
    readonly JavaScriptSerializer json = new JavaScriptSerializer();
    static readonly Encoding Utf8 = new UTF8Encoding(false);
    public Action<int,string> Progress;
    public string Archive, Results, Status = "FAIL", Detail = "";

    sealed class Game
    {
        public string name, status = "FAIL", reason = "", runtime;
        public int routes, stops, scriptCalls, audio, screenshots, scenes;
        public int memoryRuns, sceneTransitions;
        public bool restored, audioUnavailable;
        public bool hostVerified;
        public int? runExit, restoreExit;
        public long zipBytes, bytes;
        internal int expectedRoutes, expectedCalls;
        public string expectedSha256, actualSha256;
        public bool archiveVerified;
        public Game(string id, int r, int c, string digest) {
            name = id; expectedRoutes = r; expectedCalls = c; expectedSha256 = digest;
            runtime = c > 0 ? "aot" : "none";
        }
    }

    // The four standard fixtures run independently of the optional paired title stress test.
    readonly Game[] games = {
        new Game("sample", 2, 0, ArchiveTrust.sample),
        new Game("scripted", 2, 2, ArchiveTrust.scripted),
        new Game("canteen", 4, 0, ArchiveTrust.canteen),
        new Game("night", 3, 3, ArchiveTrust.night)
    };

    static void Require(bool ok, string message)
    {
        if (!ok) throw new InvalidDataException(message);
    }

    static object Inventory(List<string> evidence)
    {
        var roots = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        foreach (string key in new[] { "ProgramFiles", "ProgramW6432", "ProgramFiles(x86)" }) {
            string value = Environment.GetEnvironmentVariable(key);
            if (!String.IsNullOrEmpty(value)) roots.Add(Path.Combine(value, "dotnet"));
        }
        roots.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".dotnet"));
        roots.Add(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "Microsoft", "dotnet"));
        foreach (string key in new[] { "DOTNET_ROOT", "DOTNET_ROOT_X64", "DOTNET_ROOT_X86", "DOTNET_ROOT(x86)", "DOTNET_INSTALL_DIR" }) {
            string value = Environment.GetEnvironmentVariable(key);
            if (!String.IsNullOrWhiteSpace(value)) roots.Add(value);
        }
        string explicitHost = Environment.GetEnvironmentVariable("DOTNET_HOST_PATH");
        if (File.Exists(explicitHost)) evidence.Add(explicitHost);
        foreach (var hive in new[] { RegistryHive.LocalMachine, RegistryHive.CurrentUser })
        foreach (var view in new[] { RegistryView.Registry32, RegistryView.Registry64 })
        foreach (string arch in new[] { "x86", "x64" })
        using (var parent = RegistryKey.OpenBaseKey(hive, view))
        using (var key = parent.OpenSubKey(@"SOFTWARE\dotnet\Setup\InstalledVersions\" + arch)) {
            if (key == null) continue;
            var location = key.GetValue("InstallLocation") as string;
            if (!String.IsNullOrWhiteSpace(location)) roots.Add(location);
            if (location != null || key.SubKeyCount != 0)
                evidence.Add(hive + " " + view + " " + arch + " " + location);
        }
        foreach (string entry in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(';')) {
            string path = Environment.ExpandEnvironmentVariables(entry.Trim().Trim('"'));
            if (path.Length == 0) continue;
            var exe = Path.Combine(path, "dotnet.exe");
            if (File.Exists(exe)) evidence.Add(exe);
        }
        foreach (string folder in roots) {
            string exe = Path.Combine(folder, "dotnet.exe");
            if (File.Exists(exe)) evidence.Add(exe);
            foreach (string part in new[] { @"host\fxr", @"shared\Microsoft.NETCore.App", "sdk" }) {
                string path = Path.Combine(folder, part);
                if (Directory.Exists(path) && Directory.EnumerateDirectories(path).Any()) evidence.Add(path);
            }
        }
        return new { installed = evidence.Count != 0, evidence = evidence.Distinct().ToArray(), rootsChecked = roots.ToArray(),
            registryViews = new[] { "x86", "x64" }, pathChecked = true };
    }

    static object GetWindowsVersion()
    {
        using (var machine = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
        using (var version = machine.OpenSubKey(@"SOFTWARE\Microsoft\Windows NT\CurrentVersion", false)) {
            if (version == null) throw new InvalidOperationException("无法读取 Windows 版本信息。");
            return new {
                ProductName = version.GetValue("ProductName"),
                DisplayVersion = version.GetValue("DisplayVersion"),
                CurrentBuildNumber = version.GetValue("CurrentBuildNumber"),
                UBR = version.GetValue("UBR")
            };
        }
    }

    int RunPlayer(string install, string output, string name, bool restore, int cycles = 0,
        int step = 0, string label = "")
    {
        var start = new ProcessStartInfo(Path.Combine(install, "Visunovia.Native.exe"));
        start.UseShellExecute = false;
        start.CreateNoWindow = true;
        start.WorkingDirectory = install;
        start.Arguments = (restore ? "--restore-test " : "--test ") + name + " \"" + output + "\"";
        if (!restore) start.Arguments += " \"" + Path.Combine(install, "game.vnpkg") + "\"";
        var env = start.EnvironmentVariables;
        env["PATH"] = Environment.SystemDirectory;
        foreach (string key in new[] { "DOTNET_ROOT", "DOTNET_ROOT_X64", "DOTNET_ROOT_X86", "DOTNET_ROOT(x86)" })
            env[key] = Path.Combine(install, "no-shared-dotnet");
        env.Remove("DOTNET_STARTUP_HOOKS");
        env.Remove("DOTNET_HOST_PATH");
        env["DOTNET_MULTILEVEL_LOOKUP"] = "0";
        env["VISUNOVIA_NATIVE_TEST"] = output;
        env.Remove("VISUNOVIA_GAME_PASSPHRASE");
        env.Remove("VISUNOVIA_NATIVE_MEMORY");
        env.Remove("VISUNOVIA_NATIVE_TITLE_CYCLES");
        if (!Auto) env["VISUNOVIA_GAME_PASSPHRASE"] = FixturePassword;
        else if (!restore) env["VISUNOVIA_NATIVE_MEMORY"] = "1";
        if (cycles > 0) env["VISUNOVIA_NATIVE_TITLE_CYCLES"] = cycles.ToString(System.Globalization.CultureInfo.InvariantCulture);
        long timeout = cycles > 0 ? 240000L + cycles * 60000L : restore ? 60000 : 240000;
        if (StopRequested) throw new OperationCanceledException();
        using (var child = Process.Start(start)) {
            var elapsed = Stopwatch.StartNew();
            long nextUpdate = 10000;
            while (!child.WaitForExit(250)) {
                if (cycles > 0 && elapsed.ElapsedMilliseconds >= nextUpdate) {
                    Progress(step, label + "    同进程返回标题 " + cycles + " 轮测试中，已用 " + elapsed.ElapsedMilliseconds / 1000 + " 秒");
                    nextUpdate = elapsed.ElapsedMilliseconds + 10000;
                }
                if (!StopRequested && elapsed.ElapsedMilliseconds < timeout) continue;
                if (!child.HasExited) child.Kill();
                child.WaitForExit(5000);
                if (StopRequested) throw new OperationCanceledException();
                throw new TimeoutException("播放器超时");
            }
            return child.ExitCode;
        }
    }

    void ReadMeasurements(Game g, string output, string destination, int trial)
    {
        string path = Path.Combine(output, "memory.json");
        string suffix = trial == 1 ? "" : "-" + trial;
        File.Copy(path, Path.Combine(destination, "memory" + suffix + ".json"));
        var points = json.Deserialize<Dictionary<string,object>[]>(File.ReadAllText(path));
        Require(points != null && points.Length > 0, "缺少内存采样");
        int transitions = 0, scripts = 0;
        foreach (var series in points.GroupBy(p => (int)p["id"])) {
            var first = series.First();
            string kind = (string)first["kind"];
            if (kind == "scene") transitions++;
            if (kind == "script") {
                scripts++;
                Require(Convert.ToInt64(first["hostWs"]) > 0, "脚本调用时未测到宿主");
            }
            string phases = String.Join(",", series.Select(p => (string)p["phase"]));
            Require(phases == (kind == "script" || kind == "initial" ? "current" : "before,unloaded,frame,after250ms"),
                "内存采样阶段不完整");
            foreach (var point in series) {
                bool activeHost = Convert.ToInt64(point["hostWs"]) > 0;
                Require(Convert.ToInt64(point["playerWs"]) > 0 && Convert.ToInt64(point["playerPrivate"]) > 0 &&
                    (g.expectedCalls != 0 || !activeHost) && (Convert.ToInt64(point["hostPrivate"]) > 0) == activeHost, "进程内存采样异常");
                if ((string)point["phase"] != "unloaded") continue;
                Require((int)point["images"] == 0 && (int)point["clips"] == 0, "场景仍持有资源");
                if (kind != "scene") Require(!activeHost, "回到标题后脚本宿主仍在运行");
            }
        }
        Require(transitions == (g.name == "canteen" ? 8 : g.name == "night" ? 0 : 2) &&
            scripts == g.expectedCalls, "切场或脚本采样次数异常");
        g.sceneTransitions += transitions;
        g.memoryRuns++;
    }

    void ExtractFixture(Game g, string archiveName, string install)
    {
        using (var file = File.OpenRead(Path.Combine(root, archiveName + ".zip")))
        using (var sha = SHA256.Create()) {
            g.zipBytes = file.Length;
            g.actualSha256 = BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "");
            g.archiveVerified = g.actualSha256 == g.expectedSha256;
            Require(g.archiveVerified, "测试包与构建时版本不一致，已停止运行该包。");
            file.Position = 0;
            using (var archive = new ZipArchive(file, ZipArchiveMode.Read)) archive.ExtractToDirectory(install);
        }
        bool scripted = g.expectedCalls != 0;
        var host = Path.Combine(install, "Script.Host", "VNScriptHost.exe");
        Require(File.Exists(host) == scripted, "脚本宿主配置异常");
        Require(!Directory.EnumerateFiles(install, "*.dll", SearchOption.AllDirectories).Any(), "测试包不应包含 DLL");
        byte[] digest = new byte[32];
        if (scripted) {
            using (var sha = SHA256.Create())
            using (var stream = File.OpenRead(host)) digest = sha.ComputeHash(stream);
        }
        using (var player = new BinaryReader(File.OpenRead(Path.Combine(install, "Visunovia.Native.exe")))) {
            int slot = archiveName == "baseline" ? ArchiveTrust.BaselineSlot : ArchiveTrust.Slot;
            player.BaseStream.Position = slot + 96;
            g.hostVerified = player.ReadBytes(32).SequenceEqual(digest);
            Require(g.hostVerified, "脚本宿主与播放器的发行信息不符");
        }
        string package = Path.Combine(install, "game.vnpkg");
        Require(!Directory.Exists(Path.Combine(install, "game")) && File.Exists(package), "游戏包结构异常");
        using (var header = new BinaryReader(File.OpenRead(package))) {
            Require(Encoding.ASCII.GetString(header.ReadBytes(4)) == "VNPN" && header.ReadInt32() == ArchiveTrust.PackageVersion,
                "测试包格式与预期的 " + PackageFormat + " 不一致");
            header.BaseStream.Position = 24;
            Require(header.ReadByte() == ArchiveTrust.AccessMode, "测试包的启动模式不符");
        }
    }

    void SaveLogs(string output, string destination)
    {
        foreach (string log in new[] { "run.log", "restore.log" }) {
            string src = Path.Combine(output, log);
            if (File.Exists(src)) File.WriteAllText(Path.Combine(destination, log), Redact(File.ReadAllText(src)), Utf8);
        }
    }

    void GameProgress(int step, string text)
    {
        Progress(TitleCycles == 0 ? step : 8 + (step - 8) * 2 / 3, text);
    }

    void RunGame(Game g, string work, int step)
    {
        string install = Path.Combine(work, g.name), output = install + "-out", destination = Path.Combine(Results, g.name);
        Directory.CreateDirectory(output);
        Directory.CreateDirectory(destination);
        try {
            GameProgress(step, g.name + "    核对测试包并解压");
            ExtractFixture(g, g.name, install);
            var files = Directory.GetFiles(install, "*", SearchOption.AllDirectories);
            g.bytes = files.Sum(x => new FileInfo(x).Length);
            bool scripted = g.expectedCalls != 0;
            GameProgress(step + 4, g.name + "    验证 " + g.expectedRoutes + " 条路线");
            g.runExit = RunPlayer(install, output, g.name, false);
            string text = File.ReadAllText(Path.Combine(output, "run.log"));
            var routes = Regex.Matches(text, @"Route (\d+)/(\d+) complete \((\d+) stops\)");
            g.routes = routes.Count;
            foreach (Match route in routes) g.stops += int.Parse(route.Groups[3].Value);
            g.scriptCalls = Regex.Matches(text, @"AOT invoke [^\r\n]*\.OnEvent").Count;
            var rings = Regex.Matches(text, @"PCM ring: .* = (\d+) bytes");
            g.audio = rings.Count;
            g.audioUnavailable = text.Contains("Decoded only, no audio device") || text.Contains("Audio unavailable");
            if (File.Exists(Path.Combine(output, "slot-1.json"))) {
                GameProgress(step + 13, g.name + "    重启并验证读档");
                g.restoreExit = RunPlayer(install, output, g.name, true);
                string replay = File.ReadAllText(Path.Combine(output, "restore.log"));
                g.restored = g.restoreExit == 0 && replay.Contains(OpenedPackage) &&
                    replay.Contains("PASS restart " + g.name) && !replay.Contains("AOT invoke ");
            }
            bool partial = g.runExit == 1 && text.Contains("Decoded only, no audio device") && text.Contains("Check failed: no decoded audio");
            var pass = Regex.Match(text, @"PASS " + g.name + @" routes=(\d+) stops=(\d+) scenes=(\d+) AOT=(\d+) audio=(\d+)");
            if (!partial) {
                Require(g.runExit == 0 && pass.Success, "播放器退出码 " + g.runExit + " " + Regex.Match(text, @"(?m)^FAIL [^\r\n]+").Value);
                g.scenes = int.Parse(pass.Groups[3].Value);
                Require(int.Parse(pass.Groups[1].Value) == g.expectedRoutes && int.Parse(pass.Groups[2].Value) == g.stops &&
                    int.Parse(pass.Groups[4].Value) == g.expectedCalls && int.Parse(pass.Groups[5].Value) > 0, "统计结果异常");
            }
            Require(g.routes == g.expectedRoutes && g.scriptCalls == g.expectedCalls, "路线或脚本执行次数不符");
            Require(text.Contains("NativeAOT=True") && text.Contains(OpenedPackage), "未验证原生播放器");
            Require(g.restored && text.Contains("Slots OK ") && text.Contains("Restore OK ") &&
                File.Exists(Path.Combine(output, "slot-2.json")), "存读档检查失败");
            Require(text.Contains("Non-IL NativeAOT") == scripted, "脚本加载异常");
            Require(g.name != "night" || text.Contains("night-drive-archive.OnEvent"), "归档事件缺失");
            Require(!Regex.IsMatch(text, "Audio failed|Audio source unavailable|Event skipped"), "音频、资源或事件异常");
            if (!partial) {
                Require(!g.audioUnavailable && rings.Count > 0 && text.Contains("XAudio2 "), "音频设备验证失败");
                foreach (Match r in rings) {
                    int length = int.Parse(r.Groups[1].Value);
                    Require(length > 0 && length <= 262144, "音频缓冲大小异常");
                }
                if (g.name == "night") Require(text.Contains("XAudio2 in_hell_we_live_lament.mp3") &&
                    Regex.IsMatch(text, @"XAudio2 blip\.wav:[^\n]+gain=0\.4"), "音乐或音量检查失败");
            }
            if (Auto && !partial) {
                ReadMeasurements(g, output, destination, 1);
                // Each trial gets a fresh save directory and an independent player process.
                for (int trial = 2; trial <= 3; trial++) {
                    GameProgress(step + 12 + trial * 2, g.name + "    切场内存复测 " + trial + "/3");
                    string scratch = output + "-" + trial;
                    Directory.CreateDirectory(scratch);
                    int code = RunPlayer(install, scratch, g.name, false);
                    string repeat = File.ReadAllText(Path.Combine(scratch, "run.log"));
                    File.WriteAllText(Path.Combine(destination, "run-" + trial + ".log"), Redact(repeat), Utf8);
                    Require(code == 0 && repeat.Contains(pass.Value) && repeat.Contains(OpenedPackage) &&
                        !Regex.IsMatch(repeat, "Audio failed|Audio source unavailable|Event skipped|Audio unavailable"),
                        "切场复测失败 " + trial);
                    ReadMeasurements(g, scratch, destination, trial);
                }
            }
            Require(files.OrderBy(x => x).SequenceEqual(Directory.GetFiles(install, "*", SearchOption.AllDirectories).OrderBy(x => x)),
                "运行后安装目录文件列表变化");
            g.status = partial ? "PARTIAL" : "PASS";
            if (partial) g.reason = "来宾未提供音频设备，已解码但未验证播放。";
        } catch (OperationCanceledException) { g.status = "CANCELLED"; g.reason = "已按要求停止。"; }
        catch (Exception ex) { g.reason = ex.Message; }
        try {
            SaveLogs(output, destination);
            foreach (string shot in Directory.GetFiles(output, "*.bmp")) {
                byte[] bmp = File.ReadAllBytes(shot);
                var colors = new HashSet<int>();
                for (int offset = 54; offset + 4 < bmp.Length && colors.Count < 8; offset += 404)
                    colors.Add(BitConverter.ToInt32(bmp, offset));
                Require(colors.Count == 8 && bmp.Length > 100000, "异常画面 " + Path.GetFileName(shot));
                using (var image = Image.FromFile(shot))
                    image.Save(Path.Combine(destination, Path.GetFileNameWithoutExtension(shot) + ".png"), ImageFormat.Png);
                g.screenshots++;
            }
            if (g.status == "PASS" || g.status == "PARTIAL") Require(g.screenshots >= 4, "截图数量不足");
        } catch (Exception ex) { g.status = "FAIL"; g.reason += " " + ex.Message; }
        g.reason = Redact(g.reason);
        GameProgress(step + 19, g.name + "    " + g.status + "    路线 " + g.routes + "    脚本 " + g.scriptCalls +
            "    音频 " + g.audio + "    截图 " + g.screenshots + "    " + g.reason);
    }

    void CheckTitleSamples(string path)
    {
        var points = json.Deserialize<Dictionary<string,object>[]>(File.ReadAllText(path));
        Require(points != null && points.Length > 0, "缺少标题循环内存数据");
        int completed = 0;
        foreach (var series in points.Where(p => (string)p["kind"] == "cycle").GroupBy(p => (int)p["id"])) {
            completed++;
            var phases = series.Select(p => (string)p["phase"]).ToArray();
            Require(String.Join(",", phases) == "before,unloaded,frame,after250ms",
                "第 " + completed + " 轮标题内存采样不完整");
            foreach (var p in series) {
                bool before = (string)p["phase"] == "before";
                Require((int)p["route"] == completed && Convert.ToInt64(p["playerWs"]) > 0 &&
                    Convert.ToInt64(p["playerPrivate"]) > 0 && (Convert.ToInt64(p["hostWs"]) > 0) == before &&
                    (Convert.ToInt64(p["hostPrivate"]) > 0) == before, "第 " + completed + " 轮进程内存采样异常");
                if ((string)p["phase"] == "unloaded")
                    Require((int)p["images"] == 0 && (int)p["clips"] == 0 && (int)p["voices"] == 0 &&
                        Convert.ToInt64(p["imageBytes"]) == 0, "第 " + completed + " 轮仍持有场景资源");
                if ((string)p["phase"] == "after250ms")
                    Require((int)p["images"] == 1 && (int)p["voices"] == 0 && (int)p["clips"] == 0,
                        "第 " + completed + " 轮标题封面或音轨数异常");
            }
        }
        Require(completed == TitleCycles, "标题采样次数与指定轮数不符");
    }

    void RunTitleTest(Game g, string work, bool baseline)
    {
        int step = baseline ? 64 : 79;
        string label = baseline ? "基准版" : "优化版";
        string install = Path.Combine(work, g.name), output = install + "-out", destination = Path.Combine(Results, g.name);
        try {
            Directory.CreateDirectory(output);
            Directory.CreateDirectory(destination);
            Progress(step, label + "    核对《西梅汁之夜》测试包并单独解压");
            ExtractFixture(g, baseline ? "baseline" : "night", install);
            var files = Directory.GetFiles(install, "*", SearchOption.AllDirectories);
            g.bytes = files.Sum(x => new FileInfo(x).Length);
            Progress(step + 2, label + "    开始同进程返回标题测试，共 " + TitleCycles + " 轮");
            try {
                g.runExit = RunPlayer(install, output, "night", false, TitleCycles, step + 2, label);
            } finally {
                SaveLogs(output, destination);
                string memory = Path.Combine(output, "memory.json");
                if (File.Exists(memory)) File.Copy(memory, Path.Combine(destination, "memory.json"));
            }
            string text = File.ReadAllText(Path.Combine(destination, "run.log"));
            var pass = Regex.Match(text, @"(?m)^PASS title-cycles night cycles=(\d+) AOT=(\d+)\r?$");
            g.scriptCalls = Regex.Matches(text, @"AOT invoke [^\r\n]*\.OnEvent").Count;
            Require(g.runExit == 0 && pass.Success && int.Parse(pass.Groups[1].Value) == TitleCycles &&
                int.Parse(pass.Groups[2].Value) == TitleCycles && g.scriptCalls == TitleCycles,
                "标题循环退出码 " + g.runExit + "，脚本回调 " + g.scriptCalls + "/" + TitleCycles + " " +
                Regex.Match(text, @"(?m)^FAIL [^\r\n]+").Value);
            Require(text.Contains("NativeAOT=True") && text.Contains(OpenedPackage) &&
                text.Contains("Non-IL NativeAOT"), "未验证免口令包或脚本运行时");
            Require(!Regex.IsMatch(text, "Audio failed|Audio source unavailable|Event skipped|Audio unavailable"),
                "音频、资源或事件异常");
            CheckTitleSamples(Path.Combine(destination, "memory.json"));
            g.memoryRuns = 1;
            Require(files.OrderBy(x => x).SequenceEqual(Directory.GetFiles(install, "*", SearchOption.AllDirectories).OrderBy(x => x)),
                "运行后安装目录文件列表变化");
            g.status = "PASS";
        } catch (OperationCanceledException) { g.status = "CANCELLED"; g.reason = "已按要求停止。"; }
        catch (Exception ex) { g.status = "FAIL"; g.reason = Redact(ex.Message); }
        Progress(step + 13, label + "    " + g.status + "    返回标题测试 · 脚本调用 " + g.scriptCalls + "/" +
            TitleCycles + "    " + g.reason);
    }

    static string Redact(string value) { return value.Replace(FixturePassword, "[redacted]"); }

    void SelectOutput(string parent)
    {
        string folder = Path.Combine(parent, "results");
        if (Directory.Exists(folder) || File.Exists(folder) || File.Exists(folder + ".zip"))
            folder += "-" + DateTime.Now.ToString("yyyyMMdd-HHmmss") + "-" + Guid.NewGuid().ToString("N").Substring(0, 4);
        Directory.CreateDirectory(folder);
        Results = folder;
        Archive = Results + ".zip";
    }

    public void Execute()
    {
        try { SelectOutput(root); }
        catch (Exception) { SelectOutput(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory)); }
        string temp = Path.GetFullPath(Path.GetTempPath());
        string work = Path.Combine(temp, "VNCheck-" + Guid.NewGuid().ToString("N"));
        var records = new Dictionary<string,Game>();
        var titleTests = new Dictionary<string,Game>();
        var evidence = new List<string>();
        object inventory = null, windows = null;
        string started = DateTime.UtcNow.ToString("o");
        try {
            Progress(3, "检查系统 .NET 安装、注册表和搜索路径");
            windows = GetWindowsVersion();
            inventory = Inventory(evidence);
            if (evidence.Count != 0) {
                Status = "BLOCKED";
                Detail = "系统已安装现代 .NET，请在干净的 Windows 环境运行。";
                Progress(8, "发现 " + evidence[0]);
            } else {
                Directory.CreateDirectory(work);
                Progress(7, Auto ? "未检测到现代 .NET，开始免口令播放与切场内存验证" : "未检测到现代 .NET，开始口令包验证");
                for (int i = 0; i < games.Length; i++) {
                    if (StopRequested) break;
                    Game g = games[i];
                    RunGame(g, work, 9 + i * 21);
                    records.Add(g.name, g);
                }
                if (TitleCycles > 0) {
                    foreach (bool baseline in new[] { true, false }) {
                        if (StopRequested) break;
                        var g = new Game(baseline ? "baseline" : "optimized", 0, TitleCycles,
                            baseline ? ArchiveTrust.baseline : ArchiveTrust.night);
                        RunTitleTest(g, work, baseline);
                        titleTests.Add(g.name, g);
                    }
                }
                var failed = games.Concat(titleTests.Values).Where(g => g.status == "FAIL").Select(g => g.name).ToArray();
                Status = StopRequested ? "CANCELLED" : failed.Length != 0 ? "FAIL" :
                    games.Any(g => g.status == "PARTIAL") ? "PARTIAL" : "PASS";
                Detail = String.Format("{0} 条路线  ·  {1} 次脚本事件  ·  {2} 次重启读档  ·  {3} 张截图",
                    games.Sum(g => g.routes), games.Sum(g => g.scriptCalls), games.Count(g => g.restored), games.Sum(g => g.screenshots));
                if (Auto) Detail += "  ·  " + games.Sum(g => g.sceneTransitions) + " 次切场采样";
                if (TitleCycles > 0) Detail += "  ·  两版各 " + TitleCycles + " 轮返回标题";
                if (Status == "CANCELLED") Detail = "已停止验证，已保存现有日志与截图。";
                if (Status == "FAIL") Detail = "失败项目：" + String.Join("、", failed) +
                    "。请查看下方记录和 summary.json。";
            }
        } catch (Exception ex) { Status = "FAIL"; Detail = Redact(ex.Message); }
        finally {
            try {
                var target = new DirectoryInfo(work);
                if (target.Exists && target.FullName == work && target.Parent.FullName.TrimEnd('\\') == temp.TrimEnd('\\') &&
                    Regex.IsMatch(target.Name, "^VNCheck-[0-9a-f]{32}$") && (target.Attributes & FileAttributes.ReparsePoint) == 0)
                    target.Delete(true);
            } catch (Exception ex) { Progress(94, "清理临时文件失败 " + ex.Message); }
        }
        Progress(95, "整理截图、日志和验证结果");
        var report = new {
            status = Status, reason = Status == "PASS" ? "" : Detail, startedUtc = started, finishedUtc = DateTime.UtcNow.ToString("o"),
            windows = windows, architecture = Environment.GetEnvironmentVariable("PROCESSOR_ARCHITECTURE"),
            format = PackageFormat, passphraseSupplied = !Auto,
            titleCycles = TitleCycles, baselineSha256 = ArchiveTrust.baseline, titleTests = titleTests,
            memoryRuns = games.Sum(g => g.memoryRuns), sceneTransitions = games.Sum(g => g.sceneTransitions),
            dotnet = inventory, games = records,
            totals = new { routes = games.Sum(g => g.routes), stops = games.Sum(g => g.stops), scriptCalls = games.Sum(g => g.scriptCalls),
                audio = games.Sum(g => g.audio), screenshots = games.Sum(g => g.screenshots) }
        };
        File.WriteAllText(Path.Combine(Results, "summary.json"), json.Serialize(report), Utf8);
        File.WriteAllText(Path.Combine(Results, "DONE.txt"), Status + Environment.NewLine, Utf8);
        ZipFile.CreateFromDirectory(Results, Archive, CompressionLevel.Fastest, false);
    }
}
