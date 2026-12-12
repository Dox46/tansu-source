using System.Windows;

namespace DynamicIsland.Views;

/// <summary>
/// The New Year snowfall over a screen, whoever draws it (<see cref="ComposedSnowfall"/> on the graphics card,
/// <see cref="SnowfallWindow"/> where that can't be had). It lies just above the wallpaper, under every program's
/// window, lets every click through and never takes the keyboard.
/// </summary>
public interface ISnowfall
{
    /// <summary>The screen it covers, in DIPs.</summary>
    Rect Monitor { get; }
    /// <summary>How many flakes, 1 = the usual ("light" snowfall: half).</summary>
    double Density { get; set; }
    /// <summary>How often it is stepped (ms).</summary>
    int FrameMs { get; }
    /// <summary>A near flake reached this point (screen DIPs, with its size): true when the island took it.</summary>
    Func<Point, double, bool>? Land { get; set; }
    /// <summary>The island's box on the screen (DIPs): only flakes inside it are offered to <see cref="Land"/>.</summary>
    Rect Island { get; set; }
    /// <summary>Left out of screenshots and recordings together with the island.</summary>
    bool HideFromCapture { get; set; }
    IntPtr Handle { get; }
    bool IsVisible { get; }
    event EventHandler Closed;
    void Show();
    void Hide();
    void Close();
    /// <summary>Another screen (the island moved there): the snow goes along.</summary>
    void MoveTo(Rect monitor);
    /// <summary>Down to just above the desktop, under every program's window (called now and then).</summary>
    void KeepOnDesktop();
    /// <summary>Moves the snow on by dt seconds and shows it.</summary>
    void Step(double dt);
    /// <summary>Tests: flakes in the air, and how many of them are near enough to land.</summary>
    (int Flakes, int Near) TestState { get; }
}

/// <summary>
/// The flakes themselves: three depths (far ones small, faint and slow, near ones bigger, with a few six-pointed
/// crystals) drifting in a soft wind; the near two depths land on the island when they reach its top. Pure: it only
/// moves numbers, the drawing is someone else's.
/// </summary>
public sealed class SnowSky
{
    public struct Flake { public double X, Y, Vy, Phase, Size, Spin; public int Depth; public bool Crystal; public int Born; }

    public readonly List<Flake> Flakes = [];
    private readonly Random _rnd = new();
    private double _t, _wind;
    private int _born;

    public void Clear() => Flakes.Clear();

    private Flake NewFlake(Size screen, bool anywhere)
    {
        // more far flakes than near ones; the near ones are bigger and fall faster
        double r = _rnd.NextDouble();
        int depth = r < 0.5 ? 0 : r < 0.85 ? 1 : 2;
        double size = depth switch { 0 => 1.5 + _rnd.NextDouble() * 1.1, 1 => 2.4 + _rnd.NextDouble() * 1.6, _ => 3.6 + _rnd.NextDouble() * 2.4 };
        bool crystal = depth == 2 && _rnd.NextDouble() < 0.3;
        if (crystal) size = 6 + _rnd.NextDouble() * 4;
        return new Flake
        {
            X = _rnd.NextDouble() * screen.Width,
            Y = anywhere ? _rnd.NextDouble() * screen.Height : -8 - _rnd.NextDouble() * 30,
            Vy = depth switch { 0 => 18 + _rnd.NextDouble() * 12, 1 => 30 + _rnd.NextDouble() * 18, _ => 46 + _rnd.NextDouble() * 24 },
            Phase = _rnd.NextDouble() * 6.3, Size = size, Depth = depth, Crystal = crystal, Spin = _rnd.NextDouble() * 6.3, Born = ++_born,
        };
    }

    /// <summary>Moves the snow on by dt seconds over this screen (DIPs); flakes over the island are offered to land.</summary>
    public void Step(double dt, Rect monitor, double density, Rect island, Func<Point, double, bool>? land)
    {
        _t += dt;
        var screen = monitor.Size;
        // a soft wind that turns now and then
        _wind = Math.Sin(_t * 0.11) * 14 + Math.Sin(_t * 0.37 + 1.3) * 6;
        int want = (int)Math.Clamp(screen.Width * screen.Height / 9500 * density, 20, 320);
        while (Flakes.Count < want) Flakes.Add(NewFlake(screen, anywhere: Flakes.Count < want / 2 && _t < 1));
        if (Flakes.Count > want) Flakes.RemoveRange(want, Flakes.Count - want);
        bool near = !island.IsEmpty && land != null;
        for (int i = 0; i < Flakes.Count; i++)
        {
            var f = Flakes[i];
            double depth = 0.45 + f.Depth * 0.3;
            f.X += (_wind * depth + Math.Sin(_t * (0.8 + f.Depth * 0.2) + f.Phase) * (6 + f.Depth * 4)) * dt;
            f.Y += f.Vy * dt;
            if (f.Crystal) f.Spin += dt * 0.6;
            if (near && f.Depth > 0)
            {
                double sx = f.X + monitor.Left, sy = f.Y + monitor.Top;
                if (sx >= island.Left && sx <= island.Right && sy >= island.Top - 10 && sy <= island.Bottom && land!(new Point(sx, sy), f.Size))
                {
                    Flakes[i] = NewFlake(screen, anywhere: false);
                    continue;
                }
            }
            if (f.Y > screen.Height + 10 || f.X < -30 || f.X > screen.Width + 30) f = NewFlake(screen, anywhere: false);
            Flakes[i] = f;
        }
    }

    public (int Flakes, int Near) TestState => (Flakes.Count, Flakes.Count(f => f.Depth > 0));
}
