using System.Net.Http.Json;
using System.Security.Cryptography;
#if WINDOWS
using System.Security.AccessControl;
using System.Security.Principal;
#endif
using System.Text;
using System.Text.Json;

namespace PCControl.Agent;

public sealed record AgentConfig(string ApiBase, Guid DeviceId);

/// <summary>Device identity: ECDSA P-256 key + config, readable only by SYSTEM/Administrators (%ProgramData%\PCControl, key under
/// DPAPI) or only by root (/var/lib/pccontrol, mode 700).</summary>
public static class Identity
{
    public static readonly string Dir = OperatingSystem.IsWindows()
        ? Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "PCControl") : "/var/lib/pccontrol";
    static string ConfigPath => Path.Combine(Dir, "agent.json");
    static string KeyPath => Path.Combine(Dir, "key.bin");
    static readonly byte[] Entropy = "PCControl.Agent.v1"u8.ToArray();

    public static AgentConfig? LoadConfig() =>
        File.Exists(ConfigPath) ? JsonSerializer.Deserialize<AgentConfig>(File.ReadAllText(ConfigPath)) : null;

    public static ECDsa LoadKey()
    {
        var key = ECDsa.Create();
        key.ImportPkcs8PrivateKey(Unprotect(File.ReadAllBytes(KeyPath)), out _);
        return key;
    }

    /// <summary>Handshake headers: signature over "PCCONTROL-AUTH-v1\n{device}\n{ts}\n{nonce}" (IEEE P1363, matches WebCrypto).</summary>
    public static Dictionary<string, string> Handshake(AgentConfig cfg, ECDsa key)
    {
        var ts = DateTimeOffset.UtcNow.ToUnixTimeMilliseconds().ToString();
        var nonce = Convert.ToBase64String(RandomNumberGenerator.GetBytes(16));
        var sig = key.SignData(Encoding.UTF8.GetBytes($"PCCONTROL-AUTH-v1\n{cfg.DeviceId}\n{ts}\n{nonce}"), HashAlgorithmName.SHA256);
        return new() { ["X-Device-Id"] = cfg.DeviceId.ToString(), ["X-Timestamp"] = ts, ["X-Nonce"] = nonce, ["X-Signature"] = Convert.ToBase64String(sig) };
    }

    /// <summary>Generates a fresh key pair and redeems the pairing code. The private key never leaves this machine.</summary>
    public static async Task<AgentConfig> PairAsync(string apiBase, string code)
    {
        using var key = ECDsa.Create(ECCurve.NamedCurves.nistP256);
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(20) };
        var res = await http.PostAsJsonAsync($"{apiBase.TrimEnd('/')}/api/agent/pair", new
        {
            code,
            public_key = Convert.ToBase64String(key.ExportSubjectPublicKeyInfo()),
            device_name = Environment.MachineName,
            os_version = Machine.OsName(),
            agent_version = Machine.AgentVersion,
        });
        var body = await res.Content.ReadAsStringAsync();
        if (!res.IsSuccessStatusCode) throw new InvalidOperationException($"Pairing failed ({(int)res.StatusCode}): {body}");
        var deviceId = JsonDocument.Parse(body).RootElement.GetProperty("device_id").GetGuid();

        var cfg = new AgentConfig(apiBase.TrimEnd('/'), deviceId);
        CreateLockedDir();
        File.WriteAllBytes(KeyPath, Protect(key.ExportPkcs8PrivateKey()));
        File.WriteAllText(ConfigPath, JsonSerializer.Serialize(cfg));
        return cfg;
    }

    public static void Delete()
    {
        if (Directory.Exists(Dir)) Directory.Delete(Dir, recursive: true);
    }

#if WINDOWS
    static byte[] Protect(byte[] b) => ProtectedData.Protect(b, Entropy, DataProtectionScope.LocalMachine);
    static byte[] Unprotect(byte[] b) => ProtectedData.Unprotect(b, Entropy, DataProtectionScope.LocalMachine);

    // DPAPI machine scope lets any local user decrypt, so the folder ACL is what keeps the key private.
    static void CreateLockedDir()
    {
        var acl = new DirectorySecurity();
        acl.SetAccessRuleProtection(isProtected: true, preserveInheritance: false);
        foreach (var sid in new[] { WellKnownSidType.LocalSystemSid, WellKnownSidType.BuiltinAdministratorsSid })
            acl.AddAccessRule(new FileSystemAccessRule(new SecurityIdentifier(sid, null), FileSystemRights.FullControl,
                InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit, PropagationFlags.None, AccessControlType.Allow));
        var dir = Directory.CreateDirectory(Dir);
        dir.SetAccessControl(acl);
    }
#else
    // No DPAPI on Linux: as on Windows, the folder (root only) is what keeps the key private.
    static byte[] Protect(byte[] b) => b;
    static byte[] Unprotect(byte[] b) => b;
    static void CreateLockedDir() =>
        Directory.CreateDirectory(Dir, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
#endif
}
