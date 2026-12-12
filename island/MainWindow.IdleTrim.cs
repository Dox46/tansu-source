using System.Runtime;
using System.Runtime.InteropServices;
using System.Windows.Threading;

namespace DynamicIsland;

/// <summary>
/// Tansu Island: once the island has stayed folded for 30 s, the managed heap is compacted and the process's
/// working set handed back to Windows; it is paged in again as soon as the island is used. Once per fold.
/// </summary>
public partial class MainWindow
{
    private readonly DispatcherTimer _idleTrim = new(DispatcherPriority.ApplicationIdle) { Interval = TimeSpan.FromSeconds(10) };
    private DateTime _foldedSince = DateTime.UtcNow;
    private bool _trimmed;

    [DllImport("kernel32.dll", SetLastError = true)]
    private static extern bool SetProcessWorkingSetSize(IntPtr process, nint min, nint max);

    private void InitIdleTrim()
    {
        _idleTrim.Tick += (_, _) =>
        {
            if (_mode != Mode.Compact) { _foldedSince = DateTime.UtcNow; _trimmed = false; return; }
            if (_trimmed || DateTime.UtcNow - _foldedSince < TimeSpan.FromSeconds(30)) return;
            _trimmed = true;
            GCSettings.LargeObjectHeapCompactionMode = GCLargeObjectHeapCompactionMode.CompactOnce;
            GC.Collect(GC.MaxGeneration, GCCollectionMode.Aggressive, blocking: true, compacting: true);
            GC.WaitForPendingFinalizers();
            SetProcessWorkingSetSize(System.Diagnostics.Process.GetCurrentProcess().Handle, -1, -1);
        };
        _idleTrim.Start();
    }
}
