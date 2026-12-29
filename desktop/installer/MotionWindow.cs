using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

// A child of the native installer window, never an installer or a second wizard.
internal sealed class MotionWindow : NativeWindow
{
    const int WM_COMMAND = 0x0111;
    const int WM_NAUMI_PHASE = 0x8001;
    const int GWL_EXSTYLE = -20;
    const int WS_EX_LAYERED = 0x00080000;

    [DllImport("user32.dll")] static extern bool IsWindow(IntPtr window);
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetTopWindow(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr SetParent(IntPtr window, IntPtr parent);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, int message, int command, int value);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rectangle rect);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);
    [DllImport("user32.dll", EntryPoint = "GetWindowLongW")] static extern int GetWindowLong(IntPtr window, int index);
    [DllImport("user32.dll", EntryPoint = "SetWindowLongW")] static extern int SetWindowLong(IntPtr window, int index, int value);
    [DllImport("user32.dll")] static extern bool SetLayeredWindowAttributes(IntPtr window, uint key, byte alpha, uint flags);
    [DllImport("user32.dll")] static extern bool RedrawWindow(IntPtr window, IntPtr rect, IntPtr region, uint flags);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern IntPtr FindWindowEx(IntPtr parent, IntPtr after, string className, string title);
    [DllImport("user32.dll")] static extern int GetDlgCtrlID(IntPtr control);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)] static extern IntPtr OpenEvent(uint access, bool inherit, string name);
    [DllImport("kernel32.dll")] static extern bool SetEvent(IntPtr handle);
    [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);

    readonly string profile = Path.Combine(Path.GetTempPath(), "NaumiMotion-" + Guid.NewGuid().ToString("N"));
    readonly Timer watcher = new Timer { Interval = 200 };
    readonly Timer fallbackTimer = new Timer { Interval = 2400 };
    readonly Timer paintTimer = new Timer { Interval = 250 };
    readonly Timer revealTimer = new Timer { Interval = 180 };
    readonly Panel header = new Panel { BackColor = Color.White };
    Bitmap minimizeIcon;
    CoreWebView2Controller controller;
    IntPtr page;
    IntPtr wizard;
    IntPtr hostParent;
    IntPtr retryButton;
    Rectangle bounds;
    uint ownerPid;
    bool isUpdate;
    bool webviewShown;
    bool webviewFailed;
    bool processFailed;
    bool wizardRevealed;
    bool eventSignaled;
    bool canClose;
    bool canReopen;
    string pendingPhase;

    [STAThread]
    static void Main(string[] args)
    {
        if (args.Length != 3 || (args[2] != "install" && args[2] != "update" && args[2] != "remove")) return;
        int handle;
        uint pid, owner;
        if (!int.TryParse(args[0], out handle) || !uint.TryParse(args[1], out pid)) return;
        var page = new IntPtr(handle);
        if (GetWindowThreadProcessId(page, out owner) == 0 || owner != pid) return;
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += (s, e) => Application.ExitThread();
        var window = new MotionWindow();
        try {
            window.Start(page, pid, args[2]);
            Application.Run();
        } catch (Exception) {
            window.RevealFallback();
        } finally {
            window.fallbackTimer.Dispose();
            window.paintTimer.Dispose();
            window.revealTimer.Dispose();
            window.watcher.Dispose();
            window.header.Dispose();
            if (window.minimizeIcon != null) window.minimizeIcon.Dispose();
            if (window.controller != null) window.controller.Close();
            if (window.Handle != IntPtr.Zero) window.DestroyHandle();
            for (int i = 0; i < 12 && Directory.Exists(window.profile); i++) {
                try { Directory.Delete(window.profile, true); }
                catch (IOException) { System.Threading.Thread.Sleep(100); }
                catch (UnauthorizedAccessException) { break; }
            }
        }
    }

    void SignalReady()
    {
        if (eventSignaled || ownerPid == 0) return;
        eventSignaled = true;
        var evt = OpenEvent(0x0002, false, "Local\\NaumiMotionReady-" + ownerPid);
        if (evt != IntPtr.Zero) {
            try { SetEvent(evt); } finally { CloseHandle(evt); }
        }
    }

    void RevealWizard()
    {
        if (!wizardRevealed && wizard != IntPtr.Zero && IsWindow(wizard)) {
            wizardRevealed = true;
            int ex = GetWindowLong(wizard, GWL_EXSTYLE);
            if ((ex & WS_EX_LAYERED) != 0) {
                SetLayeredWindowAttributes(wizard, 0, 255, 2);
                SetWindowLong(wizard, GWL_EXSTYLE, ex & ~WS_EX_LAYERED);
                SetWindowPos(wizard, IntPtr.Zero, 0, 0, 0, 0, 0x0037);
                RedrawWindow(wizard, IntPtr.Zero, IntPtr.Zero, 0x0185);
            }
        }
        SignalReady();
    }

    void RevealNativeIndicator()
    {
        if (page == IntPtr.Zero || !IsWindow(page)) return;
        var anim = FindWindowEx(page, IntPtr.Zero, "SysAnimate32", null);
        if (anim != IntPtr.Zero) ShowWindow(anim, 5);
    }

    void RevealFallback()
    {
        fallbackTimer.Stop();
        paintTimer.Stop();
        revealTimer.Stop();
        if (Handle != IntPtr.Zero && !webviewShown) ShowWindow(Handle, 0);
        RevealNativeIndicator();
        RevealWizard();
    }

    void EnsureTopmostChild()
    {
        if (!isUpdate || !webviewShown || processFailed || Handle == IntPtr.Zero || !IsWindow(wizard)) return;
        if (GetTopWindow(wizard) != Handle)
            SetWindowPos(Handle, IntPtr.Zero, 0, 0, bounds.Width, bounds.Height, 0x0050);
    }

    void DeliverPhase(string phase)
    {
        pendingPhase = phase;
        if (controller == null || controller.CoreWebView2 == null || processFailed) return;
        try {
            controller.CoreWebView2.PostWebMessageAsJson("{\"phase\":\"" + phase + "\"}");
        } catch (Exception) {
            // Keep native fallback controls underneath intact.
        }
    }

    void ShowWebView()
    {
        if (webviewShown || processFailed || controller == null) return;
        if (Handle == IntPtr.Zero || !IsWindow(wizard)) return;
        if (!isUpdate && !IsWindowVisible(page)) return;
        webviewShown = true;
        fallbackTimer.Stop();
        paintTimer.Stop();
        controller.IsVisible = true;
        SetWindowPos(Handle, IntPtr.Zero, 0, 0, bounds.Width, bounds.Height, 0x50);
        header.Hide();
        if (pendingPhase != null) DeliverPhase(pendingPhase);
        if (isUpdate && !wizardRevealed) revealTimer.Start();
        else RevealWizard();
    }

    protected override void WndProc(ref Message m)
    {
        if (m.Msg == WM_NAUMI_PHASE) {
            int code = m.WParam.ToInt32();
            if (code == 1) {
                retryButton = m.LParam;
                canClose = true;
                canReopen = false;
                DeliverPhase("launching");
                EnsureTopmostChild();
                return;
            }
            if (code == 2) {
                retryButton = m.LParam;
                canClose = true;
                canReopen = true;
                DeliverPhase("timeout");
                EnsureTopmostChild();
                return;
            }
            if (code == 3) {
                processFailed = true;
                ShowWindow(Handle, 0);
                RevealFallback();
                Application.ExitThread();
                return;
            }
            if (code == 4) {
                Application.ExitThread();
                return;
            }
        }
        base.WndProc(ref m);
    }

    // The stock file page is not an nsDialogs page, so its buttons cannot use NSD_OnClick.
    void MountHeader(IntPtr page, int width, Action minimize, Action move)
    {
        Func<int, int> scale = x => x * width / 820;
        header.Bounds = new Rectangle(scale(399), 0, width - scale(399), scale(84));
        header.MouseDown += (s,e) => {
            if (e.Button != MouseButtons.Left) return;
            move();
        };
        using (var stream = Assembly.GetExecutingAssembly().GetManifestResourceStream("minimize.bmp"))
        using (var source = new Bitmap(stream))
            minimizeIcon = new Bitmap(source, scale(32), scale(32));
        var button = new Button {
            Bounds = new Rectangle(scale(704) - scale(399), scale(32), scale(32), scale(32)),
            AccessibleName = "最小化", BackgroundImage = minimizeIcon, FlatStyle = FlatStyle.Flat
        };
        button.FlatAppearance.BorderSize = 0;
        button.Click += (s,e) => minimize();
        header.Controls.Add(button);
        header.CreateControl();
        SetParent(header.Handle, page);
        SetWindowPos(header.Handle, IntPtr.Zero, scale(399), 0, header.Width, header.Height, 0x50);
    }

    void Start(IntPtr page, uint pid, string mode)
    {
        this.page = page;
        ownerPid = pid;
        isUpdate = mode == "update";
        wizard = GetParent(page);
        if (!GetClientRect(wizard, out bounds)) throw new InvalidOperationException();
        hostParent = isUpdate ? wizard : page;
        Action minimize = () => { if (IsWindow(wizard)) PostMessage(wizard, 0x112, 0xf020, 0); };
        Action move = () => {
            if (!IsWindow(wizard)) return;
            // WebView2 captures the mouse on pointer-down, blocking the wizard's move loop.
            ReleaseCapture();
            PostMessage(wizard, 0x112, 0xf012, 0);
        };
        MountHeader(page, bounds.Width, minimize, move);
        CreateHandle(new CreateParams {
            ClassName = "STATIC", Caption = "Naumi.Motion", Parent = hostParent,
            Style = 0x46000006, Width = bounds.Width, Height = bounds.Height
        });
        fallbackTimer.Tick += (s,e) => {
            fallbackTimer.Stop();
            if (!webviewShown) RevealFallback();
        };
        fallbackTimer.Start();
        paintTimer.Tick += (s,e) => {
            paintTimer.Stop();
            ShowWebView();
        };
        revealTimer.Tick += (s,e) => {
            revealTimer.Stop();
            RevealWizard();
        };
        watcher.Tick += (s,e) => {
            if (Handle == IntPtr.Zero || GetParent(Handle) != hostParent || !IsWindow(wizard)) {
                Application.ExitThread();
                return;
            }
            if (!isUpdate || webviewFailed || processFailed) {
                if (!IsWindowVisible(page)) {
                    Application.ExitThread();
                    return;
                }
            } else {
                EnsureTopmostChild();
            }
        };
        watcher.Start();
        EventHandler load = null;
        load = async (sender, args) => {
            Application.Idle -= load;
            try {
                var env = await CoreWebView2Environment.CreateAsync(null, profile);
                var options = env.CreateCoreWebView2ControllerOptions();
                options.IsInPrivateModeEnabled = true;
                controller = await env.CreateCoreWebView2ControllerAsync(Handle, options);
            } catch (Exception) {
                // Keep the native header and the page lifetime watcher without a browser.
                webviewFailed = true;
                RevealFallback();
                return;
            }
            controller.Bounds = bounds;
            if (isUpdate && !wizardRevealed) {
                // Pre-composite frame 1 on the hidden layered wizard so the first revealed frame is never blank white.
                SetWindowPos(Handle, IntPtr.Zero, 0, 0, bounds.Width, bounds.Height, 0x50);
                controller.IsVisible = true;
            }
            var view = controller.CoreWebView2;
            view.Settings.AreDevToolsEnabled = false;
            view.Settings.AreDefaultContextMenusEnabled = false;
            view.Settings.AreBrowserAcceleratorKeysEnabled = false;
            view.Settings.IsZoomControlEnabled = false;
            view.Settings.AreHostObjectsAllowed = false;
            view.Settings.IsStatusBarEnabled = false;
            // The fixed-size wizard permits only bounded window/update actions.
            view.WebMessageReceived += (s,e) => {
                switch (e.WebMessageAsJson) {
                    case "\"ready\"": ShowWebView(); break;
                    case "\"minimize\"": minimize(); break;
                    case "\"move\"": move(); break;
                    case "\"close\"":
                        if (isUpdate && canClose && IsWindow(wizard))
                            PostMessage(wizard, WM_COMMAND, new IntPtr(1), IntPtr.Zero);
                        break;
                    case "\"reopen\"":
                        if (isUpdate && canReopen && retryButton != IntPtr.Zero && IsWindow(retryButton)) {
                            canReopen = false;
                            var btnParent = GetParent(retryButton);
                            int ctrlId = GetDlgCtrlID(retryButton);
                            if (btnParent != IntPtr.Zero && ctrlId != 0)
                                PostMessage(btnParent, WM_COMMAND, new IntPtr(ctrlId), retryButton);
                        }
                        break;
                }
            };
            view.NewWindowRequested += (s,e) => e.Handled = true;
            // NavigateToString reports its embedded document as a data URL.
            bool initial = true;
            view.NavigationStarting += (s,e) => {
                e.Cancel = !initial || !e.Uri.StartsWith("data:text/html", StringComparison.OrdinalIgnoreCase);
                initial = false;
            };
            view.ProcessFailed += (s,e) => {
                processFailed = true;
                ShowWindow(Handle, 0);
                RevealFallback();
                if (IsWindowVisible(page)) header.Show();
                else Application.ExitThread();
            };
            view.NavigationCompleted += (s,e) => {
                if (!e.IsSuccess) {
                    webviewFailed = true;
                    RevealFallback();
                    return;
                }
                if (!isUpdate && !IsWindowVisible(page)) return;
                if (!webviewShown) paintTimer.Start();
            };
            using (var reader = new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("motion.html")))
                view.NavigateToString(reader.ReadToEnd().Replace("data-setup=\"preview\"", "data-setup=\"" + mode + "\""));
        };
        Application.Idle += load;
    }
}
