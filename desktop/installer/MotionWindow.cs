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
    [DllImport("user32.dll")] static extern bool PostMessage(IntPtr window, int message, int command, int value);
    [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr window, out uint pid);
    [DllImport("user32.dll")] static extern bool GetClientRect(IntPtr window, out Rectangle rect);
    [DllImport("user32.dll")] static extern bool SetWindowPos(IntPtr window, IntPtr after, int x, int y, int w, int h, uint flags);

    readonly string profile = Path.Combine(Path.GetTempPath(), "NaumiMotion-" + Guid.NewGuid().ToString("N"));
    readonly Timer watcher = new Timer { Interval = 200 };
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
        var window = new MotionWindow();
        Application.SetUnhandledExceptionMode(UnhandledExceptionMode.CatchException);
        Application.ThreadException += (s, e) => Application.ExitThread();
        try {
            window.Start(page, args[2]);
            Application.Run();
        } catch (Exception) {
            // Leaving the child hidden keeps the built-in NSIS progress UI usable.
        } finally {
            window.watcher.Dispose();
            if (window.controller != null) window.controller.Close();
            if (window.Handle != IntPtr.Zero) window.DestroyHandle();
            for (int i = 0; i < 12 && Directory.Exists(window.profile); i++) {
                try { Directory.Delete(window.profile, true); }
                catch (IOException) { System.Threading.Thread.Sleep(100); }
                catch (UnauthorizedAccessException) { break; }
            }
        }
    }

    void Start(IntPtr page, string mode)
    {
        Rectangle bounds;
        var wizard = GetParent(page);
        if (!GetClientRect(wizard, out bounds)) throw new InvalidOperationException();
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
            CoreWebView2Environment env;
            try { env = await CoreWebView2Environment.CreateAsync(null, profile); }
            catch (WebView2RuntimeNotFoundException) { Application.ExitThread(); return; }
            var options = env.CreateCoreWebView2ControllerOptions();
            options.IsInPrivateModeEnabled = true;
            controller = await env.CreateCoreWebView2ControllerAsync(Handle, options);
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
                if (GetParent(page) != wizard) return;
                switch (e.WebMessageAsJson) {
                    case "\"minimize\"": PostMessage(wizard, 0x112, 0xf020, 0); break;
                    case "\"move\"": PostMessage(wizard, 0x112, 0xf012, 0); break;
                }
            };
            view.NewWindowRequested += (s,e) => e.Handled = true;
            // NavigateToString reports its embedded document as a data URL.
            bool initial = true;
            view.NavigationStarting += (s,e) => {
                e.Cancel = !initial || !e.Uri.StartsWith("data:text/html", StringComparison.OrdinalIgnoreCase);
                initial = false;
            };
            view.ProcessFailed += (s,e) => Application.ExitThread();
            view.NavigationCompleted += (s,e) => {
                if (!e.IsSuccess || !IsWindowVisible(page)) Application.ExitThread();
                else {
                    controller.IsVisible = true;
                    SetWindowPos(Handle, IntPtr.Zero, 0, 0, bounds.Width, bounds.Height, 0x50);
                }
            };
            using (var reader = new StreamReader(Assembly.GetExecutingAssembly().GetManifestResourceStream("motion.html")))
                view.NavigateToString(reader.ReadToEnd().Replace("data-setup=\"preview\"", "data-setup=\"" + mode + "\""));
        };
        Application.Idle += load;
    }
}
