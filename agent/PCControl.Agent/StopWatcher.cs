using Microsoft.Extensions.Hosting.WindowsServices;
using Microsoft.Extensions.Options;

namespace PCControl.Agent;

/// <summary>Windows calls OnStop only when someone stops the service (services.msc, sc stop, Stop-Service); a shutdown goes elsewhere.</summary>
public sealed class StopWatcher(IHostEnvironment env, IHostApplicationLifetime app, ILoggerFactory logs, IOptions<HostOptions> host, IOptions<WindowsServiceLifetimeOptions> svc)
    : WindowsServiceLifetime(env, app, logs, host, svc)
{
    public static volatile bool StoppedByHand;

    protected override void OnStop()
    {
        StoppedByHand = !Updater.Installing;
        base.OnStop();
    }
}
