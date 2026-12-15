using System;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;

// A child of the native progress page, never an installer or a second wizard.
internal sealed class MotionWindow : NativeWindow
{
    [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr GetParent(IntPtr window);
    [DllImport("user32.dll")] static extern IntPtr SetParent(IntPtr window, IntPtr parent);
    [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr window, int command);
    [DllImport("user32.dll")] static extern bool ReleaseCapture();
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, int message, int command, int value);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rectangle rect);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);

    readonly string profile = Path.Combine(Path.GetTempPath(), "NaumiMotion-" + Guid.NewGuid().ToString("N"));
    readonly Timer watcher = new Timer { Interval = 200 };
    readonly Panel header = new Panel { BackColor = Color.White };
    Bitmap minimizeIcon;
    CoreWebView2Controller controller;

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
            window.Start(page, args[2]);
            Application.Run();
        } catch (Exception) {
            // Leaving the child hidden keeps the built-in NSIS progress UI usable.
        } finally {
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

    void Start(IntPtr page, string mode)
    {
        Rectangle bounds;
        var wizard = GetParent(page);
        if (!GetClientRect(wizard, out bounds)) throw new InvalidOperationException();
        Action minimize = () => { if (GetParent(page) == wizard) PostMessage(wizard, 0x112, 0xf020, 0); };
        Action move = () => {
            if (GetParent(page) != wizard) return;
            // WebView2 captures the mouse on pointer-down, blocking the wizard's move loop.
            ReleaseCapture();
            PostMessage(wizard, 0x112, 0xf012, 0);
        };
        MountHeader(page, bounds.Width, minimize, move);
        CreateHandle(new CreateParams {
            ClassName = "STATIC", Caption = "Naumi.Motion", Parent = page,
            Style = 0x46000006, Width = bounds.Width, Height = bounds.Height
        });
        watcher.Tick += (s,e) => {
            if (Handle == IntPtr.Zero || GetParent(Handle) != page || !IsWindowVisible(page)) Application.ExitThread();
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
                return;
            }
            controller.Bounds = bounds;
            var view = controller.CoreWebView2;
            view.Settings.AreDevToolsEnabled = false;
            view.Settings.AreDefaultContextMenusEnabled = false;
            view.Settings.AreBrowserAcceleratorKeysEnabled = false;
            view.Settings.IsZoomControlEnabled = false;
            view.Settings.AreHostObjectsAllowed = false;
            view.Settings.IsStatusBarEnabled = false;
            // The fixed-size wizard permits only move and minimize during file operations.
            view.WebMessageReceived += (s,e) => {
                switch (e.WebMessageAsJson) {
                    case "\"minimize\"": minimize(); break;
                    case "\"move\"": move(); break;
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
                ShowWindow(Handle, 0);
                header.Show();
            };
            view.NavigationCompleted += (s,e) => {
                if (!e.IsSuccess || !IsWindowVisible(page)) return;
                controller.IsVisible = true;
                SetWindowPos(Handle, IntPtr.Zero, 0, 0, bounds.Width, bounds.Height, 0x50);
                header.Hide();
            };
            using (var reader = new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("motion.html")))
                view.NavigateToString(reader.ReadToEnd().Replace("data-setup=\"preview\"", "data-setup=\"" + mode + "\""));
        };
        Application.Idle += load;
    }
}
