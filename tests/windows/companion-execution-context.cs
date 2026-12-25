using System;
using System.IO;

public static class CompanionExecutionContextSmoke
{
    static void Check(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }

    public static void Main()
    {
        string previousLabMode = Environment.GetEnvironmentVariable("MEL_LAB_MODE");
        try {
        Environment.SetEnvironmentVariable("MEL_LAB_MODE", null);
        string root = Path.GetFullPath(Path.GetTempPath());
        var production = CompanionExecutionContext.FromArguments(new string[0], root);
        var laboratory = CompanionExecutionContext.FromArguments(new[] { "--LAB" }, root);
        var alias = CompanionExecutionContext.FromArguments(new[] { "--max3-lab" }, root);
        Check(!production.IsLaboratory && laboratory.IsLaboratory && alias.IsLaboratory, "mode");
        Check(production.DataDirectory == Path.Combine(root, "MEL"), "production directory");
        Check(laboratory.DataDirectory == Path.Combine(root, "MEL-Max3-Lab"), "laboratory directory");
        Check(production.ConfigPath == Path.Combine(production.DataDirectory, "computer.json"), "production configuration");
        Check(laboratory.ConfigPath == Path.Combine(laboratory.DataDirectory, "computer.json"), "laboratory configuration");
        Check(production.EnginePath != laboratory.EnginePath, "engine separation");
        Check(production.DesktopMutexName == @"Global\MEL.Companion.Desktop.v2", "production mutex");
        Check(laboratory.DesktopMutexName != production.DesktopMutexName, "mutex separation");
        Check(production.RequiredServer == null && production.RequiredComputerIdPrefix == null, "production restrictions");
        Check(laboratory.RequiredServer == "http://127.0.0.1:17693", "laboratory worker");
        Check(laboratory.RequiredComputerIdPrefix == "max3-lab-", "laboratory identity");
        Check(production.IsConfigurationAllowed("https://production.example", "existing-device"), "production configuration");
        Check(laboratory.IsConfigurationAllowed("http://127.0.0.1:17693", "max3-lab-pc-1"), "laboratory configuration");
        Check(!laboratory.IsConfigurationAllowed("https://production.example", "max3-lab-pc-1"), "production URL");
        Check(!laboratory.IsConfigurationAllowed("http://localhost:17693", "max3-lab-pc-1"), "worker alias");
        Check(!laboratory.IsConfigurationAllowed("http://127.0.0.1:17693/", "max3-lab-pc-1"), "non-exact worker URL");
        Check(!laboratory.IsConfigurationAllowed("http://127.0.0.1:17693", "production-pc"), "production identity");
        Check(!laboratory.IsConfigurationAllowed("http://127.0.0.1:17693", "max3-lab-"), "empty laboratory identity");
        Check(!laboratory.IsConfigurationAllowed("http://127.0.0.1:17693", "max3-lab-../pc"), "invalid laboratory identity");
        Check(!CompanionExecutionContext.IsLaboratoryRequested(null), "default mode");
        Check(!CompanionExecutionContext.IsLaboratoryRequested(new[] { "--laboratory" }), "explicit option");
        bool rejected = false;
        try { CompanionExecutionContext.FromArguments(new[] { "--lab" }, ""); }
        catch (ArgumentException) { rejected = true; }
        Check(rejected, "invalid root");
        string fixture = Path.Combine(root, "mel-lab-context-" + Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(fixture);
        try {
            var clean = CompanionExecutionContext.FromArguments(new[] { "--lab" }, fixture);
            Check(!Directory.Exists(clean.DataDirectory), "preflight must not create storage");
            rejected = false;
            try { CompanionExecutionContext.FromArguments(new[] { "--lab" }, Path.Combine(fixture, "..")); }
            catch (ArgumentException) { rejected = true; }
            Check(rejected, "noncanonical lab root");
            File.WriteAllText(clean.DataDirectory, "fixture");
            rejected = false;
            try { CompanionExecutionContext.FromArguments(new[] { "--lab" }, fixture); }
            catch (IOException) { rejected = true; }
            Check(rejected, "laboratory path must be directory");
            File.Delete(clean.DataDirectory);
            Directory.CreateDirectory(clean.DataDirectory);
            Directory.CreateDirectory(clean.ConfigPath);
            rejected = false;
            try { CompanionExecutionContext.FromArguments(new[] { "--lab" }, fixture); }
            catch (IOException) { rejected = true; }
            Check(rejected, "configuration must be a regular file");
            Directory.Delete(clean.ConfigPath);
            Directory.Delete(clean.DataDirectory);
            if (Environment.OSVersion.Platform == PlatformID.Win32NT) {
                string target = Path.Combine(fixture, "junction-target");
                Directory.CreateDirectory(target);
                var psi = new System.Diagnostics.ProcessStartInfo(Path.Combine(Environment.SystemDirectory, "cmd.exe"),
                    "/d /c mklink /J \"" + clean.DataDirectory + "\" \"" + target + "\"");
                psi.UseShellExecute = false;
                psi.CreateNoWindow = true;
                using (var proc = System.Diagnostics.Process.Start(psi)) {
                    proc.WaitForExit();
                    Check(proc.ExitCode == 0, "temporary junction creation");
                }
                try {
                    rejected = false;
                    try { CompanionExecutionContext.FromArguments(new[] { "--lab" }, fixture); }
                    catch (IOException error) { rejected = error.Message == "MAX3_LAB_REPARSE_POINT"; }
                    Check(rejected, "laboratory junction is rejected");
                } finally { Directory.Delete(clean.DataDirectory); }
            }
        } finally { Directory.Delete(fixture, true); }
        Environment.SetEnvironmentVariable("MEL_LAB_MODE", "1");
        Check(CompanionExecutionContext.IsLaboratoryRequested(null), "environment laboratory gate");
        var inherited = CompanionExecutionContext.FromArguments(new string[0], root);
        Check(inherited.IsLaboratory && inherited.DataDirectory == laboratory.DataDirectory, "inherited laboratory context");
        Environment.SetEnvironmentVariable("MEL_LAB_MODE", "0");
        Check(!CompanionExecutionContext.IsLaboratoryRequested(new string[0]), "non-laboratory environment");
        Console.WriteLine("COMPANION_EXECUTION_CONTEXT_OK");
        } finally { Environment.SetEnvironmentVariable("MEL_LAB_MODE", previousLabMode); }
    }
}
