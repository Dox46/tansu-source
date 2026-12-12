using System.IO;

namespace DynamicIsland.Services;

/// <summary>
/// Atoll as shipped inside Tansu ("Tansu Island"). Tansu's installer and updater ship this build, so it never updates,
/// autostarts or uninstalls itself; Tansu starts it and stops it. Its data lives under %APPDATA%\Tansu\island and
/// %LOCALAPPDATA%\Tansu\island (TANSU_ISLAND_DATA / TANSU_ISLAND_LOCAL override both, for Tansu's test runs).
/// </summary>
public static class TansuHost
{
    public const string Name = "Tansu Island";
    public const string Credit = "Based on Atoll by mykolaichechelnytskyi (MIT)";
    public const string ReleasesPage = "https://github.com/Dox46/tansu/releases";

    public static string Roaming { get; } = Folder("TANSU_ISLAND_DATA", Environment.SpecialFolder.ApplicationData);
    public static string Local { get; } = Folder("TANSU_ISLAND_LOCAL", Environment.SpecialFolder.LocalApplicationData);

    private static string Folder(string variable, Environment.SpecialFolder root)
    {
        var set = Environment.GetEnvironmentVariable(variable);
        return string.IsNullOrWhiteSpace(set) ? Path.Combine(Environment.GetFolderPath(root), "Tansu", "island") : set;
    }

    /// <summary>The product name people see. The credit line keeps Atoll's name.</summary>
    public static string Brand(string text) =>
        text.Contains("Atoll", StringComparison.Ordinal) && !text.Contains("mykolaichechelnytskyi", StringComparison.Ordinal)
            ? text.Replace("Atoll", Name, StringComparison.Ordinal)
            : text;

    /// <summary>Signalled by "--settings" from a second start (Tansu's "Open island settings" button).</summary>
    public const string OpenSettingsEvent = @"Local\TansuIsland.OpenSettings";
    /// <summary>Signalled by "--quit" from a second start: Tansu is quitting or the island was switched off.</summary>
    public const string QuitEvent = @"Local\TansuIsland.Quit";
}
