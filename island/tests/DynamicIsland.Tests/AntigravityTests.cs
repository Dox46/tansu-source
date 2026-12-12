using System.Text.Json.Nodes;
using DynamicIsland.Services;
using Xunit;

namespace DynamicIsland.Tests;

/// <summary>Antigravity's Stop hook: "finished" only when it is done for good.</summary>
public class AntigravityTests
{
    private static JsonObject Stop(string reason, bool idle = true, bool goingOn = false, string error = "") => new()
    {
        ["hookEventName"] = "Stop", ["conversationId"] = "c1", ["workspacePaths"] = new JsonArray("D:\\code\\shop"), ["cwd"] = "",
        ["lastUserInput"] = "Add a dark theme", ["terminationReason"] = reason, ["fullyIdle"] = idle, ["continuationActive"] = goingOn, ["error"] = error,
    };

    [Fact]
    public void Done_for_good_says_finished_with_the_task()
    {
        var n = ClaudeBridge.AntigravityNotice(Stop("NO_TOOL_CALL"), "shop");
        Assert.NotNull(n);
        Assert.Equal("stop", n.Kind);
        Assert.Equal("Antigravity", n.Agent);
        Assert.Equal("Add a dark theme", n.Message);
        Assert.Equal("shop", n.Project);
    }

    [Fact]
    public void A_run_that_goes_on_or_was_cancelled_says_nothing()
    {
        Assert.Null(ClaudeBridge.AntigravityNotice(Stop("NO_TOOL_CALL", goingOn: true), "shop"));
        Assert.Null(ClaudeBridge.AntigravityNotice(Stop("NO_TOOL_CALL", idle: false), "shop"));
        Assert.Null(ClaudeBridge.AntigravityNotice(Stop("USER_CANCELED"), "shop"));
    }

    [Fact]
    public void A_broken_run_says_so()
    {
        var n = ClaudeBridge.AntigravityNotice(Stop("ERROR", error: "quota exceeded"), "shop");
        Assert.NotNull(n);
        Assert.Equal("error", n.Kind);
        Assert.Equal("quota exceeded", n.Message);
    }
}
