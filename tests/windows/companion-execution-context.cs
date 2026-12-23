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
        Check(!CompanionExecutionContext.IsLaboratoryRequested(null), "default mode");
        Check(!CompanionExecutionContext.IsLaboratoryRequested(new[] { "--laboratory" }), "explicit option");
        bool rejected = false;
        try { CompanionExecutionContext.FromArguments(new[] { "--lab" }, ""); }
        catch (ArgumentException) { rejected = true; }
        Check(rejected, "invalid root");
        Console.WriteLine("COMPANION_EXECUTION_CONTEXT_OK");
    }
}
