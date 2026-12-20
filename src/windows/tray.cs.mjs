/**
 * The tray icon program (see tray.mjs), compiled once with the C# compiler that comes with .NET
 * Framework 4 on every Windows 10 and 11. It's a program of its own so that Windows lists the icon
 * (in Settings, and on its notifications) as "ED Journal Tool" rather than as the program showing
 * it. It reads everything from the same environment variables as tray.ps1.mjs, and writes "ready"
 * and "quit" to stdout in the same way.
 *
 * Unlike the PowerShell one, it also reads lines from the app on stdin, as the app can't answer
 * anything while it's opening or shrinking its database (both hold up everything in it, the web
 * server too), and this program, running on its own, still can:
 *
 *   busy <text>    the app is doing <text> (shown in the tooltip); "Open Dashboard" waits for it
 *   idle           done: the dashboard answers (and opens, if it was asked for meanwhile)
 *   notify <text>  shows <text> as a notification
 *
 * EDJT_TRAY_BUSY is the text it starts busy with (none: not busy).
 *
 * C# 5: no string interpolation or ?. (that's the compiler .NET Framework has).
 */
export const TRAY_PROGRAM = String.raw`
using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Reflection;
using System.Windows.Forms;

[assembly: AssemblyTitle("ED Journal Tool")]
[assembly: AssemblyProduct("ED Journal Tool")]
[assembly: AssemblyDescription("ED Journal Tool tray icon")]

static class EdjtTray {
  static NotifyIcon tray;
  static string title;
  // Kept here so the garbage collector can't take it (and its wait for the exit) away.
  static Process parent;
  static volatile bool parentExited;
  // Runs the app's messages on this (the icon's) thread; they're read on another.
  static Control messageInvoker;
  // What the app is doing while it can't answer ("" when it can).
  static string busyText = "";
  static bool isDashboardWanted;
  static bool isQuitting;

  static string Setting(string name) {
    return Environment.GetEnvironmentVariable(name) ?? "";
  }

  static void Say(string line) {
    Console.Out.WriteLine(line);
    Console.Out.Flush();
  }

  static void OpenDashboard() {
    try { Process.Start(Setting("EDJT_TRAY_URL")); } catch (Exception) { }
  }

  // While the app is busy, its dashboard wouldn't load (the browser would wait, or find nothing
  // there): it's opened once the app says it's done instead.
  static void AskForDashboard() {
    if (isQuitting) return;
    if (busyText.Length == 0) {
      OpenDashboard();
      return;
    }
    isDashboardWanted = true;
    tray.ShowBalloonTip(5000, title, busyText + ". The dashboard opens once that's done.", ToolTipIcon.Info);
  }

  static void ShowLog() {
    // A console window following the log; it reads the path from the environment it inherits.
    // Passed as plain text, not -EncodedCommand (which antivirus treats as suspicious): it has no
    // double quotes, so wrapped in them it arrives as one argument, and nothing in it is substituted.
    string command = "$host.UI.RawUI.WindowTitle = $env:EDJT_TRAY_TITLE + ' Log'; Get-Content -LiteralPath $env:EDJT_TRAY_LOG -Encoding UTF8 -Tail 200 -Wait";
    try { Process.Start("powershell.exe", "-NoProfile -NoExit -Command \"" + command + "\""); } catch (Exception) { }
  }

  static void ShowTooltip() {
    string text = isQuitting ? title + " - Quitting" : busyText.Length > 0 ? title + " - " + busyText : title;
    tray.Text = text.Length > 63 ? text.Substring(0, 63) : text;
  }

  static void HandleMessage(string line) {
    if (line.StartsWith("busy ")) {
      busyText = line.Substring(5);
    } else if (line == "idle") {
      busyText = "";
      if (isDashboardWanted && !isQuitting) OpenDashboard();
      isDashboardWanted = false;
    } else if (line.StartsWith("notify ")) {
      tray.ShowBalloonTip(5000, title, line.Substring(7), ToolTipIcon.Info);
    }
    ShowTooltip();
  }

  static void ReadMessages() {
    try {
      string line;
      while ((line = Console.In.ReadLine()) != null) {
        string message = line;
        messageInvoker.BeginInvoke((MethodInvoker)delegate { HandleMessage(message); });
      }
    } catch (Exception) {
      // The app is gone (the icon goes with it), or the icon is already being removed.
    }
  }

  static void RemoveIcon() {
    tray.Visible = false;
    tray.Dispose();
    Application.Exit();
  }

  [STAThread]
  static void Main() {
    Application.EnableVisualStyles();
    title = Setting("EDJT_TRAY_TITLE");
    string iconPath = Setting("EDJT_TRAY_ICON");
    int parentId = int.Parse(Setting("EDJT_TRAY_PARENT_PID"));
    busyText = Setting("EDJT_TRAY_BUSY");

    tray = new NotifyIcon();
    tray.Icon = iconPath.Length > 0 && File.Exists(iconPath)
      ? new Icon(iconPath)
      : Icon.ExtractAssociatedIcon(Application.ExecutablePath);
    ShowTooltip();

    ContextMenuStrip menu = new ContextMenuStrip();
    ToolStripItem openItem = menu.Items.Add("Open Dashboard");
    openItem.Font = new Font(openItem.Font, FontStyle.Bold);
    openItem.Click += delegate { AskForDashboard(); };
    if (Setting("EDJT_TRAY_LOG").Length > 0) {
      menu.Items.Add("Show Log").Click += delegate { ShowLog(); };
    }
    menu.Items.Add(new ToolStripSeparator());
    ToolStripItem quitItem = menu.Items.Add("Quit");
    quitItem.Click += delegate {
      Say("quit");
      if (busyText.Length == 0) {
        RemoveIcon();
        return;
      }
      // The app only hears it once it's done, so the icon stays until then (it goes with the app),
      // rather than looking as if the app had quit.
      isQuitting = true;
      openItem.Enabled = false;
      quitItem.Enabled = false;
      ShowTooltip();
      tray.ShowBalloonTip(5000, title, busyText + ". Quitting once that's done.", ToolTipIcon.Info);
    };
    tray.ContextMenuStrip = menu;
    tray.MouseClick += delegate(object sender, MouseEventArgs e) {
      if (e.Button == MouseButtons.Left) AskForDashboard();
    };

    // Gone with the app, however it ended. The app's process is opened once and Windows says when
    // it ends: looking it up every second made a new Process object each time (a handle, and an
    // object the garbage collector only frees late), so the memory in use kept growing.
    try {
      parent = Process.GetProcessById(parentId);
      parent.Exited += delegate { parentExited = true; };
      parent.EnableRaisingEvents = true; // fires Exited at once if it already ended
    } catch (Exception) {
      return; // already gone, or can't be watched
    }
    // Exited comes on another thread; the icon is removed on this one.
    Timer timer = new Timer();
    timer.Interval = 1000;
    timer.Tick += delegate {
      if (parentExited) RemoveIcon();
    };
    timer.Start();

    messageInvoker = new Control();
    IntPtr invokerHandle = messageInvoker.Handle; // made now, on this thread, for BeginInvoke
    System.Threading.Thread reader = new System.Threading.Thread(ReadMessages);
    reader.IsBackground = true;
    reader.Start();

    tray.Visible = true;
    string notification = Setting("EDJT_TRAY_NOTIFY");
    if (notification.Length > 0) tray.ShowBalloonTip(5000, title, notification, ToolTipIcon.Info);
    Say("ready");
    Application.Run();
  }
}
`;
