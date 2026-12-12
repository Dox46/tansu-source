using System.IO;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace DynamicIsland.Services;

/// <summary>
/// Adds / removes the island's hook in Google Antigravity's global hooks file (~/.gemini/config/hooks.json; the
/// app, the IDE and the CLI all read it). Antigravity's hooks have a Stop event when the agent's run ends, with
/// whether it is fully done: the island says "Antigravity finished" then. There is no event for a request to
/// approve something, so the island can't answer those. The file maps a hook's name to its events: ours is
/// "atoll", and only that entry (or another whose command is the island's) is ever touched.
/// </summary>
public static class AntigravityHooks
{
    private const string Name = "atoll";

    private static string HooksPath => Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), ".gemini", "config", "hooks.json");

    public static bool IsInstalled
    {
        get
        {
            try { return File.Exists(HooksPath) && ClaudeHooks.IsOurs(File.ReadAllText(HooksPath)); }
            catch { return false; }
        }
    }

    /// <summary>The command our Stop hook runs, as written in the file.</summary>
    public static string? InstalledCommand() =>
        (Load()[Name]?["Stop"] as JsonArray)?.Select(h => h?["command"] is JsonValue v && v.TryGetValue<string>(out var c) ? c : null).FirstOrDefault(ClaudeHooks.IsOurs);

    public static void Install()
    {
        ClaudeHooks.CopyScriptIfUsed();
        var root = Load();
        RemoveOurs(root);
        root[Name] = new JsonObject
        {
            ["enabled"] = true,
            ["Stop"] = new JsonArray
            {
                new JsonObject { ["type"] = "command", ["command"] = ClaudeHooks.HookCommand("Stop", "antigravity"), ["timeout"] = 10 },
            },
        };
        Save(root);
    }

    public static void Uninstall()
    {
        if (!File.Exists(HooksPath)) return;
        var root = Load();
        RemoveOurs(root);
        Save(root);
    }

    private static void RemoveOurs(JsonObject root)
    {
        foreach (var (key, value) in root.ToList())
            if (key == Name || ClaudeHooks.IsOurs(value?.ToJsonString())) root.Remove(key);
    }

    private static JsonObject Load()
    {
        if (!File.Exists(HooksPath)) return new JsonObject();
        var text = File.ReadAllText(HooksPath);
        if (string.IsNullOrWhiteSpace(text)) return new JsonObject();
        return JsonNode.Parse(text, documentOptions: new JsonDocumentOptions { CommentHandling = JsonCommentHandling.Skip, AllowTrailingCommas = true }) as JsonObject
               ?? throw new InvalidDataException(L.T("hooks.json не является JSON-объектом"));
    }

    private static void Save(JsonObject root)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(HooksPath)!);
        var backup = HooksPath + ".before-atoll";
        if (File.Exists(HooksPath) && !File.Exists(backup)) File.Copy(HooksPath, backup);
        File.WriteAllText(HooksPath, root.ToJsonString(new JsonSerializerOptions { WriteIndented = true }));
    }
}
