using System.Numerics;
using System.Windows;
using DynamicIsland.Services;
using Windows.UI.Composition;
using Windows.UI.Composition.Desktop;
using WinColor = Windows.UI.Color;

namespace DynamicIsland.Views;

/// <summary>
/// The snowfall drawn by Windows' composition: each flake is a small soft dot (a crystal, a few thin lines) that DWM
/// draws on the graphics card where it is told. Atoll only moves them: no screen-sized picture is made, copied back
/// or sent over each frame, and WPF's render thread, which draws the island, has nothing to do with it (the old
/// see-through window cost a slower PC its smoothness). The window has no surface of its own and lets clicks through.
/// </summary>
public sealed class ComposedSnowfall : ISnowfall
{
    private readonly SnowSky _sky = new();
    private readonly double _k;   // pixels per DIP
    private IntPtr _hwnd;
    private readonly DesktopWindowTarget _target;
    private readonly Compositor _c;
    private readonly ContainerVisual _root;
    private readonly ShapeVisual _crystals;
    private readonly CompositionBrush[] _soft;
    private readonly CompositionBrush _halo;
    private readonly CompositionGeometry[] _lines;
    private readonly CompositionColorBrush _stroke;
    private readonly List<SpriteVisual> _dots = [];
    private readonly List<int> _dotBorn = [];
    private readonly Dictionary<int, CompositionContainerShape> _crystalShapes = [];
    private bool _hideFromCapture;

    public Rect Monitor { get; private set; }
    public double Density { get; set; } = 1;
    public Func<Point, double, bool>? Land { get; set; }
    public Rect Island { get; set; } = Rect.Empty;
    public IntPtr Handle => _hwnd;
    public bool IsVisible => _hwnd != IntPtr.Zero && Native.IsWindowVisible(_hwnd);
    public event EventHandler? Closed;

    /// <summary>30 a second (light: 20): moving the dots costs next to nothing, whatever the screen's size.</summary>
    public int FrameMs => Density < 1 ? 50 : 33;

    /// <summary>The snowfall on Windows' composition, or null where it can't be had (then the old window is used).</summary>
    public static ComposedSnowfall? TryCreate(Rect monitor, double pixelsPerDip)
    {
        if (Composition.Compositor is not { } compositor) return null;
        IntPtr hwnd = IntPtr.Zero;
        try
        {
            // no surface of its own (only composition draws in it); layered + transparent: clicks pass through
            hwnd = Native.CreateWindowEx(Native.WS_EX_NOREDIRECTIONBITMAP | Native.WS_EX_LAYERED | Native.WS_EX_TRANSPARENT | Native.WS_EX_TOOLWINDOW | Native.WS_EX_NOACTIVATE,
                "Static", "Atoll snow", Native.WS_POPUP, 0, 0, 1, 1, IntPtr.Zero, IntPtr.Zero, Native.GetModuleHandle(null), IntPtr.Zero);
            if (hwnd == IntPtr.Zero) { Log.Write("snowfall: no window for composition"); return null; }
            Native.SetLayeredWindowAttributes(hwnd, 0, 255, Native.LWA_ALPHA);
            if (Composition.TargetFor(hwnd, topmost: false) is not { } target) { Native.DestroyWindow(hwnd); return null; }
            return new ComposedSnowfall(hwnd, target, compositor, monitor, pixelsPerDip);
        }
        catch (Exception e)
        {
            Log.Write("snowfall: composition failed (" + e.GetType().Name + ": " + e.Message + "), drawn the old way");
            if (hwnd != IntPtr.Zero) Native.DestroyWindow(hwnd);
            return null;
        }
    }

    private ComposedSnowfall(IntPtr hwnd, DesktopWindowTarget target, Compositor c, Rect monitor, double k)
    {
        _hwnd = hwnd;
        _target = target;
        _c = c;
        _k = k;
        _root = c.CreateContainerVisual();
        target.Root = _root;
        _crystals = c.CreateShapeVisual();
        _root.Children.InsertAtTop(_crystals);
        // the same soft dots as before, fainter the further away; a softer glow behind each crystal
        _soft = [Soft(0x70), Soft(0xB0), Soft(0xF0)];
        _halo = Soft(0x55);
        _stroke = c.CreateColorBrush(WinColor.FromArgb(0xF2, 0xFF, 0xFF, 0xFF));
        _lines = CrystalLines().Select(l =>
        {
            var g = c.CreateLineGeometry();
            g.Start = new Vector2((float)l.A.X, (float)l.A.Y);
            g.End = new Vector2((float)l.B.X, (float)l.B.Y);
            return (CompositionGeometry)g;
        }).ToArray();
        MoveTo(monitor);
    }

    private CompositionBrush Soft(byte a)
    {
        var b = _c.CreateRadialGradientBrush();
        b.ColorStops.Add(_c.CreateColorGradientStop(0, WinColor.FromArgb(a, 0xFF, 0xFF, 0xFF)));
        b.ColorStops.Add(_c.CreateColorGradientStop(0.45f, WinColor.FromArgb((byte)(a * 0.75), 0xF2, 0xF7, 0xFF)));
        b.ColorStops.Add(_c.CreateColorGradientStop(1, WinColor.FromArgb(0, 0xE8, 0xF1, 0xFF)));
        return b;
    }

    /// <summary>A six-pointed crystal on a unit circle: each arm with two little branches (pairs of points to join).</summary>
    public static IEnumerable<(Point A, Point B)> CrystalLines()
    {
        for (int i = 0; i < 6; i++)
        {
            double a = i * Math.PI / 3;
            System.Windows.Vector d = new(Math.Cos(a), Math.Sin(a)), n = new(-d.Y, d.X);
            yield return (new Point(0, 0), (Point)d);
            var b = (Point)(d * 0.55);
            yield return (b + n * 0.28 + d * 0.18, b);
            yield return (b, b - n * 0.28 + d * 0.18);
        }
    }

    public bool HideFromCapture
    {
        get => _hideFromCapture;
        set
        {
            _hideFromCapture = value;
            if (_hwnd != IntPtr.Zero) Native.SetWindowDisplayAffinity(_hwnd, value ? Native.WDA_EXCLUDEFROMCAPTURE : 0);
        }
    }

    public void Show()
    {
        if (_hwnd == IntPtr.Zero) return;
        Native.ShowWindow(_hwnd, 4);   // SW_SHOWNOACTIVATE
    }

    public void Hide()
    {
        if (_hwnd != IntPtr.Zero) Native.ShowWindow(_hwnd, 0);
    }

    public void Close()
    {
        if (_hwnd == IntPtr.Zero) return;
        Native.DestroyWindow(_hwnd);
        _hwnd = IntPtr.Zero;
        foreach (var v in _dots) v.Dispose();
        _dots.Clear();
        _crystals.Dispose();
        _root.Dispose();
        _target.Dispose();
        Closed?.Invoke(this, EventArgs.Empty);
    }

    public void KeepOnDesktop() => JustAboveDesktop(_hwnd);

    /// <summary>
    /// Down to just above the desktop (the wallpaper and its icons), under every program's window. Nothing about the
    /// desktop is changed.
    /// </summary>
    internal static void JustAboveDesktop(IntPtr h)
    {
        var desk = Native.DesktopWindow();
        if (h == IntPtr.Zero || desk == IntPtr.Zero || Native.NextWindow(h) == desk) return;
        var above = Native.PreviousWindow(desk);
        const uint SWP_NOSIZE = 0x1, SWP_NOMOVE = 0x2, SWP_NOACTIVATE = 0x10, SWP_NOOWNERZORDER = 0x200;
        // under the window that is right above the desktop = right above the desktop
        Native.SetWindowPos(h, above == IntPtr.Zero || above == h ? new IntPtr(1) : above, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOACTIVATE | SWP_NOOWNERZORDER);
    }

    public void MoveTo(Rect monitor)
    {
        Monitor = monitor;
        int x = (int)Math.Round(monitor.Left * _k), y = (int)Math.Round(monitor.Top * _k), w = (int)Math.Round(monitor.Width * _k), h = (int)Math.Round(monitor.Height * _k);
        const uint SWP_NOZORDER = 0x4, SWP_NOACTIVATE = 0x10;
        Native.SetWindowPos(_hwnd, IntPtr.Zero, x, y, w, h, SWP_NOZORDER | SWP_NOACTIVATE);
        _root.Size = new Vector2(w, h);
        _crystals.Size = new Vector2(w, h);
        _sky.Clear();
    }

    public void Step(double dt)
    {
        if (_hwnd == IntPtr.Zero) return;
        _sky.Step(dt, Monitor, Density, Island, Land);
        var flakes = _sky.Flakes;
        float k = (float)_k;
        while (_dots.Count < flakes.Count)
        {
            var v = _c.CreateSpriteVisual();
            _root.Children.InsertBelow(v, _crystals);
            _dots.Add(v);
            _dotBorn.Add(0);
        }
        while (_dots.Count > flakes.Count)
        {
            int last = _dots.Count - 1;
            _root.Children.Remove(_dots[last]);
            _dots[last].Dispose();
            _dots.RemoveAt(last);
            DropCrystal(_dotBorn[last]);
            _dotBorn.RemoveAt(last);
        }
        for (int i = 0; i < flakes.Count; i++)
        {
            var f = flakes[i];
            var v = _dots[i];
            double r = f.Crystal ? f.Size * 1.1 : f.Size;
            if (_dotBorn[i] != f.Born)
            {
                // a new flake in this place: its look (the old one's crystal goes)
                DropCrystal(_dotBorn[i]);
                _dotBorn[i] = f.Born;
                v.Brush = f.Crystal ? _halo : _soft[f.Depth];
                v.Size = new Vector2((float)(r * 2 * k));
                if (f.Crystal) AddCrystal(f.Born);
            }
            v.Offset = new Vector3((float)((f.X - r) * k), (float)((f.Y - r) * k), 0);
            if (f.Crystal && _crystalShapes.TryGetValue(f.Born, out var shape))
            {
                shape.Offset = new Vector2((float)(f.X * k), (float)(f.Y * k));
                shape.Scale = new Vector2((float)(f.Size * k));
                shape.RotationAngle = (float)f.Spin;
            }
        }
    }

    private void AddCrystal(int born)
    {
        var shape = _c.CreateContainerShape();
        foreach (var g in _lines)
        {
            var line = _c.CreateSpriteShape(g);
            line.StrokeBrush = _stroke;
            line.StrokeThickness = 0.2f;
            line.StrokeStartCap = CompositionStrokeCap.Round;
            line.StrokeEndCap = CompositionStrokeCap.Round;
            shape.Shapes.Add(line);
        }
        _crystals.Shapes.Add(shape);
        _crystalShapes[born] = shape;
    }

    private void DropCrystal(int born)
    {
        if (!_crystalShapes.Remove(born, out var shape)) return;
        _crystals.Shapes.Remove(shape);
        foreach (var s in shape.Shapes) s.Dispose();
        shape.Dispose();
    }

    public (int Flakes, int Near) TestState => _sky.TestState;
}
