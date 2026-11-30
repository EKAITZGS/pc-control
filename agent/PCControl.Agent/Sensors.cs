using LibreHardwareMonitor.Hardware;

namespace PCControl.Agent;

/// <summary>CPU and GPU temperatures via LibreHardwareMonitor. null = this machine does not expose that sensor.
/// GPU (NVIDIA/AMD driver APIs) works everywhere; CPU on AMD/Intel needs the PawnIO driver to be installed.</summary>
public static class Sensors
{
    static readonly Lock gate = new();
    static Computer? computer;

    public static (double? Cpu, double? Gpu) Read()
    {
        lock (gate)
        {
            try
            {
                if (computer is null) { computer = new Computer { IsCpuEnabled = true, IsGpuEnabled = true }; computer.Open(); }
                double? cpu = null, gpu = null;
                foreach (var hw in computer.Hardware)
                {
                    hw.Update();
                    var temps = hw.Sensors.Where(s => s.SensorType == SensorType.Temperature && s.Value is > 0 and < 150).ToList();
                    if (hw.HardwareType == HardwareType.Cpu)
                        // Package/Tctl first: the value BIOS and fan curves use.
                        cpu ??= (temps.FirstOrDefault(s => s.Name.Contains("Tctl") || s.Name.Contains("Package")) ?? temps.FirstOrDefault())?.Value;
                    else if (hw.HardwareType is HardwareType.GpuNvidia or HardwareType.GpuAmd or HardwareType.GpuIntel)
                        gpu ??= (temps.FirstOrDefault(s => s.Name == "GPU Core") ?? temps.FirstOrDefault())?.Value;
                }
                return (Round(cpu), Round(gpu));
            }
            catch { return (null, null); } // a broken sensor driver must never stop status reports
        }
    }

    static double? Round(double? v) => v is null ? null : Math.Round(v.Value, 1);
}
