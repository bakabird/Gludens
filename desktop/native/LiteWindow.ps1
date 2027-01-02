param([string]$Mode, [string]$Target)

# Windows PowerShell 5.1 and the inbox .NET Framework. Keep the script ASCII
# and write UTF-8 directly on stdout, independent of the console locale.
$ErrorActionPreference = 'Stop'
try {
    Add-Type -ReferencedAssemblies System.dll,System.Core.dll,System.Drawing.dll,System.Web.Extensions.dll -TypeDefinition @'
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;

public sealed class LiteWindow {
    [StructLayout(LayoutKind.Sequential)] struct Rect {
        public int left, top, right, bottom;
        public int Width { get { return right - left; } }
        public int Height { get { return bottom - top; } }
    }
    delegate bool WindowProc(IntPtr window, IntPtr param);
    [DllImport("user32")] static extern bool EnumWindows(WindowProc callback, IntPtr param);
    [DllImport("user32")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int size);
    [DllImport("user32")] static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr hwnd, StringBuilder name, int size);
    [DllImport("shell32", CharSet = CharSet.Unicode)] static extern IntPtr CommandLineToArgvW(string line, out int count);
    [DllImport("kernel32")] static extern IntPtr LocalFree(IntPtr ptr);
    [DllImport("user32")] static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32")] static extern IntPtr GetWindow(IntPtr hwnd, int relation);
    [DllImport("user32")] static extern IntPtr GetShellWindow();
    [DllImport("user32")] static extern int GetWindowLongW(IntPtr hwnd, int index);
    [DllImport("user32")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
    [DllImport("user32")] static extern bool PrintWindow(IntPtr hwnd, IntPtr dc, uint flags);
    [DllImport("user32")] static extern bool SetProcessDPIAware();
    [DllImport("user32")] static extern bool SetProcessDpiAwarenessContext(IntPtr context);
    [DllImport("dwmapi")] static extern int DwmGetWindowAttribute(IntPtr hwnd, int attr, out int value, int size);

    static readonly UTF8Encoding utf8 = new UTF8Encoding(false);
    static readonly StreamWriter output = new StreamWriter(Console.OpenStandardOutput(), utf8) { AutoFlush = true };
    static void Write(string line) { lock (output) output.WriteLine(line); }
    static void Reply(object message) { Write(new JavaScriptSerializer().Serialize(message)); }

    static bool Visible(IntPtr hwnd) {
        int cloaked;
        return IsWindowVisible(hwnd) && !IsIconic(hwnd)
            && DwmGetWindowAttribute(hwnd, 14, out cloaked, 4) == 0 && cloaked == 0;
    }

    static bool Candidate(IntPtr hwnd) {
        return hwnd != IntPtr.Zero && hwnd != GetShellWindow() && Visible(hwnd)
            && GetWindow(hwnd, 4) == IntPtr.Zero // GW_OWNER
            && (GetWindowLongW(hwnd, -20) & 0x08000080) == 0; // no tool or non-activating windows
    }

    // Use the owning process, never page titles or embedded WebView hosts.
    static readonly HashSet<string> Browsers = new HashSet<string>(StringComparer.OrdinalIgnoreCase) {
        "chrome", "chromium", "firefox", "brave", "vivaldi", "opera", "opera_gx", "arc",
        "waterfox", "librewolf", "zen", "iexplore", "360se", "360chrome", "QQBrowser",
        "SogouExplorer", "Maxthon", "UCBrowser"
    };

    static void ListWindows(uint exclude) {
        var windows = new List<object>();
        uint self = (uint)Process.GetCurrentProcess().Id;
        EnumWindows(delegate(IntPtr window, IntPtr unused) {
            uint owner;
            Rect r;
            if (GetWindowThreadProcessId(window, out owner) == 0 || owner == exclude || owner == self ||
                !Candidate(window) || !GetWindowRect(window, out r) || r.Width < 64 || r.Height < 64) return true;
            var title = new StringBuilder(512);
            if (GetWindowText(window, title, title.Capacity) == 0) return true;
            try {
                using (var process = Process.GetProcessById((int)owner)) {
                    var name = process.ProcessName;
                    var kind = String.Equals(name, "msedge", StringComparison.OrdinalIgnoreCase) ? "edge-window" :
                        Browsers.Contains(name) ? "browser-window" : null;
                    windows.Add(new { id = owner + ":" + window.ToInt64(), name = name + " \u2014 " + title, kind });
                }
            } catch (Exception) { /* Window exited or its process is inaccessible. */ }
            return true;
        }, IntPtr.Zero);
        Reply(windows);
    }

    readonly IntPtr handle;
    readonly uint pid, thread;
    readonly int windowW, windowH, width, height;
    readonly ManualResetEvent done = new ManualResetEvent(false);
    readonly Stopwatch clock = Stopwatch.StartNew();
    long lastProgress;
    long resizeSince = -1;
    [DllImport("user32")] static extern IntPtr GetForegroundWindow();
    bool paused, delivered, unity;
    string failure;

    LiteWindow(string target) {
        string[] parts = target.Split(':');
        if (parts.Length != 2) throw new ArgumentException("Invalid window ID.");
        pid = uint.Parse(parts[0]);
        handle = new IntPtr(long.Parse(parts[1]));
        uint owner;
        thread = GetWindowThreadProcessId(handle, out owner);
        Rect r;
        if (pid == 0 || thread == 0 || owner != pid || !Candidate(handle) || !GetWindowRect(handle, out r))
            throw new Exception("Window unavailable. Select the game again.");
        windowW = r.Width;
        windowH = r.Height;
        if (windowW < 64 || windowH < 64 || windowW > 8192 || windowH > 8192 || (long)windowW * windowH > 34000000)
            throw new Exception("Unsupported window size.");
        double scale = Math.Min(1, Math.Min(1440.0 / windowW, 1000.0 / windowH));
        width = (int)Math.Round(windowW * scale);
        height = (int)Math.Round(windowH * scale);
    }

    bool SameWindow() {
        uint owner;
        return GetWindowThreadProcessId(handle, out owner) == thread && owner == pid;
    }

    // Owner and activation styles filter the picker only. An already selected
    // window can change styles during background input or be fully occluded.
    bool CanCapture() {
        if (!SameWindow()) throw new Exception("The application window was closed. Select it again.");
        Rect r;
        // The first frame supplies the input grid before CUA activates the game.
        if ((unity && delivered && GetForegroundWindow() != handle) || !Visible(handle) || !GetWindowRect(handle, out r)) {
            resizeSince = -1;
            return false;
        }
        if (r.Width != windowW || r.Height != windowH) {
            // Minimize/restore animations can transiently change the bounds.
            if (resizeSince < 0) resizeSince = clock.ElapsedMilliseconds;
            if (clock.ElapsedMilliseconds - resizeSince >= 1000)
                throw new Exception("The application window changed size. Start a new task.");
            return false;
        }
        resizeSince = -1;
        return true;
    }

    void Pause() {
        if (!delivered && clock.ElapsedMilliseconds > 5000)
            throw new Exception("Cannot capture this application. Try windowed mode.");
        if (!paused) {
            Reply(new { type = "paused", message = "\u5e94\u7528\u7a97\u53e3\u6682\u65f6\u4e0d\u53ef\u7528\uff0c\u7b49\u5f85\u6062\u590d\u3002" });
            paused = true;
        }
        Interlocked.Exchange(ref lastProgress, clock.ElapsedMilliseconds);
        done.WaitOne(200);
    }

    void Stop(string reason) {
        if (reason != null) Interlocked.CompareExchange(ref failure, reason, null);
        done.Set();
    }

    // PrintWindow can block inside a nonresponsive game. Keep it off the
    // watchdog thread. Never fall back to capturing the desktop.
    void Capture() {
        try {
            using (var source = new Bitmap(windowW, windowH, PixelFormat.Format24bppRgb))
            using (var frame = new Bitmap(width, height, PixelFormat.Format24bppRgb))
            using (var dc = Graphics.FromImage(source))
            using (var bytes = new MemoryStream()) {
                while (!done.WaitOne(0)) {
                    long start = clock.ElapsedMilliseconds;
                    if (!CanCapture()) { Pause(); continue; }
                    dc.Clear(Color.Black);
                    IntPtr hdc = dc.GetHdc();
                    bool captured;
                    try {
                        // Include the non-client area (title bar) for window-relative coordinates.
                        // DWM's invisible resize borders can still differ from a cropped screenshot.
                        captured = PrintWindow(handle, hdc, 2); // PW_RENDERFULLCONTENT
                    } finally { dc.ReleaseHdc(hdc); }
                    if (!CanCapture() || !captured) { Pause(); continue; }
                    using (var g = Graphics.FromImage(frame)) {
                        g.InterpolationMode = InterpolationMode.Bilinear;
                        g.DrawImage(source, 0, 0, width, height);
                    }
                    // Some GPU surfaces return success but paint only black.
                    bool visible = false;
                    for (int y = 0; y < height && !visible; y += Math.Max(1, height / 30))
                        for (int x = 0; x < width; x += Math.Max(1, width / 40))
                            if ((frame.GetPixel(x, y).ToArgb() & 0xffffff) != 0) { visible = true; break; }
                    if (!visible) { Pause(); continue; }
                    bytes.SetLength(0);
                    frame.Save(bytes, ImageFormat.Jpeg);
                    string jpeg = Convert.ToBase64String(bytes.GetBuffer(), 0, (int)bytes.Length);
                    if (done.WaitOne(0)) break;
                    Write("{\"type\":\"frame\",\"width\":" + width + ",\"height\":" + height + ",\"dataBase64\":\"" + jpeg + "\"}");
                    delivered = true;
                    paused = false;
                    Interlocked.Exchange(ref lastProgress, clock.ElapsedMilliseconds);
                    done.WaitOne((int)Math.Max(0, 67 - (clock.ElapsedMilliseconds - start)));
                }
            }
        } catch (Exception ex) { Stop(ex.Message); }
    }

    void WatchParent() {
        try {
            using (var input = Console.OpenStandardInput()) {
                while (input.ReadByte() >= 0) {}
            }
            Stop(null);
        } catch (Exception ex) { Stop(ex.Message); }
    }

    void Run() {
        try {
            new Thread(WatchParent) { IsBackground = true }.Start();
            new Thread(Capture) { IsBackground = true }.Start();
            while (!done.WaitOne(60)) {
                if (!SameWindow()) throw new Exception("The application window was closed. Select it again.");
                if (clock.ElapsedMilliseconds - Interlocked.Read(ref lastProgress) > 5000)
                    throw new Exception("The game stopped delivering frames.");
            }
        } finally {
            done.Set();
        }
        if (failure != null) throw new Exception(failure);
    }

    public string WindowClass() {
        var name = new StringBuilder(256);
        if (GetClassName(handle, name, name.Capacity) == 0) throw new Exception("Window unavailable.");
        return name.ToString();
    }

    public static string Inspect(string target) { return new LiteWindow(target).WindowClass(); }

    public static bool IsChromium(string cls) {
        return cls.StartsWith("Chrome_WidgetWin_", StringComparison.Ordinal) ||
            cls.StartsWith("CefBrowser", StringComparison.Ordinal) || cls == "Chrome_RenderWidgetHostHWND";
    }

    // Match CUA's Windows delivery exemption. Never send process arguments to Electron.
    public static bool DisablesOcclusion(string line) {
        if (String.IsNullOrEmpty(line)) return false;
        int count;
        IntPtr argv = CommandLineToArgvW(line, out count);
        if (argv == IntPtr.Zero) return false;
        try {
            const string prefix = "--disable-features=";
            for (int i = 1; i < count; i++) {
                string arg = Marshal.PtrToStringUni(Marshal.ReadIntPtr(argv, i * IntPtr.Size));
                if (!arg.StartsWith(prefix, StringComparison.Ordinal)) continue;
                foreach (string feature in arg.Substring(prefix.Length).Split(','))
                    if (feature.Trim() == "CalculateNativeWinOcclusion") return true;
            }
            return false;
        } finally { LocalFree(argv); }
    }

    public static int Start(string mode, string target) {
        try {
            try { SetProcessDpiAwarenessContext(new IntPtr(-4)); } // per-monitor DPI aware
            catch (EntryPointNotFoundException) { SetProcessDPIAware(); }
            if (mode == "list") ListWindows(uint.Parse(target));
            else if (mode == "run" || mode == "unity") {
                var window = new LiteWindow(target);
                window.unity = window.WindowClass() == "UnityWndClass";
                if (window.unity != (mode == "unity")) throw new Exception("Window type changed. Confirm the selected game again.");
                window.Run();
            }
            else throw new ArgumentException("Unknown application mode.");
            return 0;
        } catch (Exception ex) {
            if (mode == "list") Console.Error.WriteLine(ex.Message);
            else {
                // The consumer may have stalled with a full pipe. Never let the
                // terminal error wait indefinitely behind a blocked frame write.
                var report = new Thread(delegate() {
                    try { Reply(new { type = "error", message = ex.Message }); }
                    catch (IOException) { /* Parent has already closed the pipe. */ }
                }) { IsBackground = true };
                report.Start();
                report.Join(300);
            }
            return 1;
        }
    }
}
'@
    if ($Mode -eq 'inspect') {
        $className = [LiteWindow]::Inspect($Target)
        if ($className -ceq 'UnityWndClass') {
            [Console]::WriteLine('unity')
            exit 0
        }
        $needsFront = [LiteWindow]::IsChromium($className)
        if ($needsFront) {
            $ownerId = [uint32]$Target.Split(':')[0]
            try {
                $line = (Get-CimInstance Win32_Process -Filter "ProcessId=$ownerId" -Property CommandLine).CommandLine
                $needsFront = -not [LiteWindow]::DisablesOcclusion($line)
            } catch { $needsFront = $true }
        }
        [Console]::WriteLine(($needsFront | ConvertTo-Json -Compress))
        exit 0
    }
    exit ([LiteWindow]::Start($Mode, $Target))
} catch {
    [Console]::Error.WriteLine($_.Exception.GetBaseException().Message)
    exit 1
}
