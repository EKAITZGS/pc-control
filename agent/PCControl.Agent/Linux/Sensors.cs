using System.Globalization;
using PCControl.Agent.Linux;

namespace PCControl.Agent;

/// <summary>Linux: CPU and GPU temperatures from the kernel's hwmon drivers (NVIDIA's own driver through nvidia-smi).
/// null = this machine does not expose that sensor.</summary>
public static class Sensors
{
    static readonly string[] CpuDrivers = ["coretemp", "k10temp", "zenpower", "cpu_thermal"], GpuDrivers = ["amdgpu", "nouveau", "radeon"];
    static readonly string[] CpuLabels = ["Package id 0", "Tctl", "Tdie"];

    public static (double? Cpu, double? Gpu) Read()
    {
        try
        {
            double? cpu = null, gpu = null;
            foreach (var dir in Directory.EnumerateDirectories("/sys/class/hwmon"))
            {
                var name = ReadText(Path.Combine(dir, "name"));
                if (CpuDrivers.Contains(name)) cpu ??= Temp(dir, CpuLabels);
                else if (GpuDrivers.Contains(name)) gpu ??= Temp(dir, ["edge"]);
            }
            if (gpu is null && Sys.Which("nvidia-smi") is { } smi &&
                double.TryParse(Sys.Run(smi, ["--query-gpu=temperature.gpu", "--format=csv,noheader,nounits"], 5000).Out.Split('\n')[0].Trim(), CultureInfo.InvariantCulture, out var g))
                gpu = g;
            return (Round(cpu), Round(gpu));
        }
        catch { return (null, null); } // a broken sensor driver must never stop status reports
    }

    /// <summary>The labelled input first (the value BIOS and fan curves use), else temp1.</summary>
    static double? Temp(string dir, string[] labels)
    {
        var inputs = Directory.EnumerateFiles(dir, "temp*_input").Order().ToList();
        var labelled = inputs.FirstOrDefault(f => labels.Contains(ReadText(f.Replace("_input", "_label"))));
        foreach (var f in labelled is null ? inputs : [labelled, .. inputs])
            if (double.TryParse(ReadText(f), CultureInfo.InvariantCulture, out var milli) && milli / 1000 is > 0 and < 150) return milli / 1000;
        return null;
    }

    static string ReadText(string path) { try { return File.ReadAllText(path).Trim(); } catch { return ""; } }

    static double? Round(double? v) => v is null ? null : Math.Round(v.Value, 1);
}
