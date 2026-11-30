using System.Net.Http.Json;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.Json;

namespace PCControl.Agent;

public sealed record AgentConfig(string ApiBase, Guid DeviceId);

/// <summary>Device identity: ECDSA P-256 key (DPAPI, machine scope) + config in %ProgramData%\PCControl, readable only by SYSTEM/Administrators.</summary>
public static class Identity
{
    public static readonly string Dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "PCControl");
    static string ConfigPath => Path.Combine(Dir, "agent.json");
    static string KeyPath => Path.Combine(Dir, "key.bin");
    static readonly byte[] Entropy = "PCControl.Agent.v1"u8.ToArray();

    public static AgentConfig? LoadConfig() =>
        File.Exists(ConfigPath) ? JsonSerializer.Deserialize<AgentConfig>(File.ReadAllText(ConfigPath)) : null;

    public static ECDsa LoadKey()
    {
        var key = ECDsa.Create();
        key.ImportPkcs8PrivateKey(ProtectedData.Unprotect(File.ReadAllBytes(KeyPath), Entropy, DataProtectionScope.LocalMachine), out _);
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
        File.WriteAllBytes(KeyPath, ProtectedData.Protect(key.ExportPkcs8PrivateKey(), Entropy, DataProtectionScope.LocalMachine));
        File.WriteAllText(ConfigPath, JsonSerializer.Serialize(cfg));
        return cfg;
    }

    public static void Delete()
    {
        if (Directory.Exists(Dir)) Directory.Delete(Dir, recursive: true);
    }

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
}
