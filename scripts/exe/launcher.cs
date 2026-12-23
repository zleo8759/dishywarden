// Copyright (C) 2026 Leo Zhang <zleo8759@gmail.com>
// SPDX-License-Identifier: LGPL-3.0-or-later

// DishyWarden Windows launcher (compiled by scripts/pack-exe.mjs with the csc.exe
// that ships with .NET Framework 4.x, so C# 5 syntax only).
//
// Runs the bundled runtime\node.exe on app\scripts\start.mjs:
//   no arguments -> start the background service (or reuse a running one), then
//                   open the dashboard in the default browser;
//   arguments    -> passed through (stop, status, restart, autostart enable|...,
//                   uninstall [--purge])
//                   and the output is shown in a message box.
// SL_MONITOR_HEADLESS=1 opens no browser and no message boxes (pack smoke test);
// output then goes to the exit code only.
//
// Starting is never silent: the exe has no console, and a first start can take
// a while (Defender scans the freshly unpacked node.exe and native module), so
// a small "starting" window stays up until the browser opens or an error shows.
// Only one launcher starts the service at a time; a second double-click waits
// for the first and then just opens the page.
using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;

[assembly: AssemblyTitle("DishyWarden")]
[assembly: AssemblyProduct("DishyWarden")]
[assembly: AssemblyDescription("DishyWarden launcher")]
[assembly: AssemblyVersion("@VERSION@.0")]
[assembly: AssemblyFileVersion("@VERSION@.0")]
[assembly: AssemblyInformationalVersion("@VERSION@")]

static class Launcher
{
    const string Title = "DishyWarden";
    const int TimeoutMs = 60000;

    [STAThread]
    static int Main(string[] args)
    {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        string node = Path.Combine(baseDir, "runtime", "node.exe");
        string appDir = Path.Combine(baseDir, "app");
        string script = Path.Combine(appDir, Path.Combine("scripts", "start.mjs"));
        if (!File.Exists(node) || !File.Exists(script))
        {
            Show("Required files are missing:\n" + node + "\n" + script + "\n\nUnpack the complete archive and run it again.", false);
            return 2;
        }

        bool startMode = args.Length == 0;
        string output;
        int code;
        // One launcher at a time starts the service; a later one waits for it
        // (then finds the service running and just opens the page).
        bool owner;
        Mutex gate = new Mutex(true, @"Local\DishyWarden.Launcher", out owner);
        try
        {
            if (!owner)
            {
                try { gate.WaitOne(TimeoutMs + 10000); }
                catch (AbandonedMutexException) { }
            }
            try
            {
                code = startMode
                    ? RunWithSplash(node, script, appDir, out output)
                    : Run(node, script, appDir, args, out output);
            }
            catch (Exception e)
            {
                Show(Zh ? "无法启动 Node 运行时：" + e.Message
                        : "Could not start the Node runtime: " + e.Message, false);
                return 2;
            }
        }
        finally
        {
            try { gate.ReleaseMutex(); } catch (ApplicationException) { }
            gate.Close();
        }

        if (!startMode)
        {
            string text = output.Trim();
            Show(text.Length > 0 ? text : "exit " + code, code == 0);
            return code;
        }
        if (code != 0)
        {
            Show((Zh ? "DishyWarden 启动失败：\n\n" : "DishyWarden failed to start:\n\n")
                + Tail(output, 1500), false);
            return code;
        }

        // start.mjs prints "Started <url> (PID n)" or "Already running <url> (PID n)".
        Match m = Regex.Match(output, @"(?:Started|Already running) (https?://\S+)");
        string url = m.Success ? m.Groups[1].Value : "http://localhost:8731";
        if (!Headless)
        {
            try
            {
                OpenBrowser(url);
            }
            catch (Exception e)
            {
                // No default browser (or it refused): say where the page is
                // instead of crashing without a word.
                Show((Zh ? "DishyWarden 已启动，但无法打开浏览器（" + e.Message + "）。\n请在浏览器中打开：\n\n"
                         : "DishyWarden is running, but the browser could not be opened (" + e.Message
                           + ").\nOpen this address in a browser:\n\n") + url, true);
            }
        }
        return 0;
    }

    /// Open the page in the default browser. Windows without one (a server, a
    /// removed browser) refuses the address, so then try the usual browsers by
    /// name; the first error is reported when none of them is there either.
    static void OpenBrowser(string url)
    {
        try
        {
            Process.Start(new ProcessStartInfo(url) { UseShellExecute = true });
        }
        catch (Exception)
        {
            foreach (string exe in new[] { "msedge.exe", "chrome.exe", "firefox.exe" })
            {
                try
                {
                    Process.Start(new ProcessStartInfo(exe, url) { UseShellExecute = true });
                    return;
                }
                catch (Exception) { } // not installed
            }
            throw;
        }
    }

    /// Run "start" while a small window says so; closes when start.mjs exits.
    static int RunWithSplash(string node, string script, string appDir, out string output)
    {
        string[] args = new[] { "start" };
        if (Headless) return Run(node, script, appDir, args, out output);

        int code = 1;
        string result = "";
        Exception error = null;
        Form splash = MakeSplash();
        Thread worker = new Thread(delegate ()
        {
            try
            {
                string o;
                code = Run(node, script, appDir, args, out o);
                result = o;
            }
            catch (Exception e)
            {
                error = e;
            }
            try { splash.BeginInvoke(new MethodInvoker(splash.Close)); }
            catch (Exception) { } // window already gone
        });
        worker.IsBackground = true;
        splash.Shown += delegate { worker.Start(); };
        Application.EnableVisualStyles();
        Application.Run(splash);
        worker.Join();
        splash.Dispose();
        if (error != null) throw error;
        output = result;
        return code;
    }

    static Form MakeSplash()
    {
        Form f = new Form();
        f.Text = Title;
        f.FormBorderStyle = FormBorderStyle.FixedDialog;
        f.ControlBox = false; // closes itself when done
        f.StartPosition = FormStartPosition.CenterScreen;
        f.ClientSize = new Size(380, 96);
        f.TopMost = true;
        f.ShowInTaskbar = true;
        try { f.Icon = Icon.ExtractAssociatedIcon(Application.ExecutablePath); }
        catch (Exception) { }

        Label text = new Label();
        text.Text = Zh ? "DishyWarden 正在启动…\n首次启动可能需要一分钟，完成后会自动打开浏览器。"
                       : "DishyWarden is starting…\nThe first start can take a minute; the browser opens when it is ready.";
        text.SetBounds(16, 12, 348, 40);
        f.Controls.Add(text);

        ProgressBar bar = new ProgressBar();
        bar.Style = ProgressBarStyle.Marquee;
        bar.MarqueeAnimationSpeed = 30;
        bar.SetBounds(16, 60, 348, 18);
        f.Controls.Add(bar);
        return f;
    }

    static bool Zh
    {
        get { return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh"; }
    }

    /// Run node with the launcher script and collect stdout + stderr.
    static int Run(string node, string script, string workDir, string[] args, out string output)
    {
        StringBuilder sb = new StringBuilder();
        StringBuilder cmd = new StringBuilder(Quote(script));
        foreach (string a in args) cmd.Append(' ').Append(Quote(a));

        ProcessStartInfo psi = new ProcessStartInfo(node, cmd.ToString());
        psi.WorkingDirectory = workDir;
        psi.UseShellExecute = false;
        psi.CreateNoWindow = true;
        psi.RedirectStandardOutput = true;
        psi.RedirectStandardError = true;
        psi.StandardOutputEncoding = Encoding.UTF8;
        psi.StandardErrorEncoding = Encoding.UTF8;

        using (Process p = new Process())
        using (ManualResetEvent outDone = new ManualResetEvent(false))
        using (ManualResetEvent errDone = new ManualResetEvent(false))
        {
            p.StartInfo = psi;
            p.OutputDataReceived += delegate (object s, DataReceivedEventArgs e)
            {
                if (e.Data == null) outDone.Set();
                else lock (sb) sb.AppendLine(e.Data);
            };
            p.ErrorDataReceived += delegate (object s, DataReceivedEventArgs e)
            {
                if (e.Data == null) errDone.Set();
                else lock (sb) sb.AppendLine(e.Data);
            };
            p.Start();
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            if (!p.WaitForExit(TimeoutMs))
            {
                try { p.Kill(); } catch (InvalidOperationException) { }
                lock (sb) output = sb.ToString() + "\n(timed out after " + TimeoutMs / 1000 + " s)";
                return 1;
            }
            // Drain the last lines; bounded so a handle held by a child cannot hang us.
            outDone.WaitOne(2000);
            errDone.WaitOne(2000);
            lock (sb) output = sb.ToString();
            return p.ExitCode;
        }
    }

    /// Quote one argument for the Windows command line (CommandLineToArgvW rules).
    static string Quote(string a)
    {
        if (a.Length > 0 && a.IndexOfAny(new[] { ' ', '\t', '"' }) < 0) return a;
        StringBuilder sb = new StringBuilder("\"");
        int slashes = 0;
        foreach (char c in a)
        {
            if (c == '\\') { slashes++; continue; }
            sb.Append('\\', c == '"' ? slashes * 2 + 1 : slashes);
            slashes = 0;
            sb.Append(c);
        }
        sb.Append('\\', slashes * 2).Append('"');
        return sb.ToString();
    }

    static string Tail(string s, int max)
    {
        s = s.Trim();
        return s.Length <= max ? s : "…" + s.Substring(s.Length - max);
    }

    static bool Headless
    {
        get { return Environment.GetEnvironmentVariable("SL_MONITOR_HEADLESS") == "1"; }
    }

    static void Show(string text, bool ok)
    {
        if (Headless) return;
        MessageBox.Show(text, Title, MessageBoxButtons.OK,
            ok ? MessageBoxIcon.Information : MessageBoxIcon.Error);
    }
}
