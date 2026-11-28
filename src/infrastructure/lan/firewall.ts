import { execFile } from 'node:child_process';
import { AppError } from '../../domain/errors';
import { isAuthorizedLanIpv4, lanPortSchema, type FirewallStatus } from '../../shared/lan';

export const FIREWALL_RULE_NAME = 'MesaCloudLocal-LAN-In';
export const FIREWALL_DISPLAY_NAME = 'MesaCloud Local LAN (Red privada)';

export interface PowerShellRunner {
  (script: string, envVars: Record<string, string>): Promise<string>;
}

const defaultRunner: PowerShellRunner = (script, envVars) =>
  new Promise((resolve, reject) => {
    execFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command', script],
      {
        windowsHide: true,
        timeout: 25000,
        maxBuffer: 131072,
        env: { ...process.env, ...envVars },
      },
      (error, stdout, stderr) => {
        if (error) reject(new Error(stderr?.trim() || error.message));
        else resolve(stdout);
      },
    );
  });

export class WindowsFirewallManager {
  constructor(
    private readonly executablePath: string,
    private readonly runner: PowerShellRunner = defaultRunner,
    private readonly platform: NodeJS.Platform = process.platform,
  ) {}

  async status(): Promise<FirewallStatus> {
    if (this.platform !== 'win32') {
      return {
        supported: false,
        rulePresent: false,
        ruleEnabled: false,
        profilePrivateOnly: false,
        localPort: null,
        localAddresses: [],
        activeNetworkProfiles: [],
        warning: 'Administración de Firewall disponible únicamente en Windows.',
      };
    }

    const script = `
$ErrorActionPreference = 'Stop'
$profiles = @()
try {
  $profiles = @(Get-NetConnectionProfile -ErrorAction SilentlyContinue | ForEach-Object {
    @{ alias = [string]$_.InterfaceAlias; category = [string]$_.NetworkCategory }
  })
} catch {}
$rule = Get-NetFirewallRule -Name $env:MESACLOUD_FW_NAME -ErrorAction SilentlyContinue | Select-Object -First 1
if ($null -eq $rule) {
  @{ present = $false; profiles = $profiles } | ConvertTo-Json -Compress -Depth 4
  exit 0
}
$portFilter = $rule | Get-NetFirewallPortFilter -ErrorAction SilentlyContinue
$addrFilter = $rule | Get-NetFirewallAddressFilter -ErrorAction SilentlyContinue
@{
  present = $true
  enabled = ($rule.Enabled.ToString() -eq 'True')
  profile = [string]$rule.Profile
  localPort = [string]$portFilter.LocalPort
  localAddress = @($addrFilter.LocalAddress | ForEach-Object { [string]$_ })
  remoteAddress = @($addrFilter.RemoteAddress | ForEach-Object { [string]$_ })
  profiles = $profiles
} | ConvertTo-Json -Compress -Depth 4
`;

    try {
      const raw = await this.runner(script, { MESACLOUD_FW_NAME: FIREWALL_RULE_NAME });
      const parsed = JSON.parse(raw.replace(/^\uFEFF/, '').trim()) as {
        present?: boolean;
        enabled?: boolean;
        profile?: string;
        localPort?: string;
        localAddress?: string[];
        remoteAddress?: string[];
        profiles?: { alias: string; category: string }[];
      };

      const activeProfiles = parsed.profiles ?? [];
      const hasPublicProfile = activeProfiles.some((p) => p.category === 'Public');
      const profileStr = parsed.profile ?? '';
      const privateOnly = Boolean(parsed.present) && profileStr.includes('Private') && !profileStr.includes('Public') && !profileStr.includes('Any');

      let warning: string | null = null;
      if (hasPublicProfile) {
        warning = 'Windows clasifica una red activa como Pública. Cambia el perfil de red Wi-Fi/Ethernet a Red privada en Configuración de Windows para permitir conexiones locales.';
      } else if (parsed.present && !privateOnly) {
        warning = 'La regla existente incluye un perfil distinto a Red privada; vuelve a aplicarla para restringir su alcance.';
      }

      return {
        supported: true,
        rulePresent: Boolean(parsed.present),
        ruleEnabled: Boolean(parsed.enabled),
        profilePrivateOnly: privateOnly,
        localPort: parsed.localPort ?? null,
        localAddresses: parsed.localAddress ?? [],
        activeNetworkProfiles: activeProfiles,
        warning,
      };
    } catch {
      return {
        supported: true,
        rulePresent: false,
        ruleEnabled: false,
        profilePrivateOnly: false,
        localPort: null,
        localAddresses: [],
        activeNetworkProfiles: [],
        warning: 'No se pudo consultar el estado actual del Firewall de Windows.',
      };
    }
  }

  async applyRule(port: number, bindAddresses: string[]): Promise<FirewallStatus> {
    if (this.platform !== 'win32') {
      throw new AppError('VALIDATION', 'La configuración de Firewall de Windows solo está disponible en Windows.');
    }
    const validPort = lanPortSchema.parse(port);
    const validAddresses = Array.from(new Set(bindAddresses.filter((ip) => ip !== '127.0.0.1')));
    if (!validAddresses.length) {
      throw new AppError('VALIDATION', 'Selecciona al menos una dirección IPv4 privada de red local antes de crear la regla del firewall.');
    }
    for (const ip of validAddresses) {
      if (!isAuthorizedLanIpv4(ip)) {
        throw new AppError('VALIDATION', 'No se permite abrir reglas de firewall hacia direcciones públicas o comodín.');
      }
    }

    // Strict security controls:
    // - Direction Inbound, Action Allow, Protocol TCP
    // - Profile STRICTLY Private (never Public, never Domain/Any unless Private)
    // - RemoteAddress STRICTLY LocalSubnet (never Any / Internet)
    // - LocalAddress STRICTLY authorized private LAN IPs
    // - Program STRICTLY bound to this executable
    // - Never disables Windows Firewall
    const script = `
$ErrorActionPreference = 'Stop'
$name = $env:MESACLOUD_FW_NAME
$display = $env:MESACLOUD_FW_DISPLAY
$port = [uint16]$env:MESACLOUD_FW_PORT
$addrs = $env:MESACLOUD_FW_ADDRS -split ','
$prog = $env:MESACLOUD_FW_PROG

Remove-NetFirewallRule -Name $name -ErrorAction SilentlyContinue
New-NetFirewallRule -Name $name -DisplayName $display -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port -LocalAddress $addrs -RemoteAddress LocalSubnet -Profile Private -Program $prog -Enabled True | Out-Null
Write-Output 'OK'
`;

    try {
      await this.runner(script, {
        MESACLOUD_FW_NAME: FIREWALL_RULE_NAME,
        MESACLOUD_FW_DISPLAY: FIREWALL_DISPLAY_NAME,
        MESACLOUD_FW_PORT: String(validPort),
        MESACLOUD_FW_ADDRS: validAddresses.join(','),
        MESACLOUD_FW_PROG: this.executablePath,
      });
    } catch {
      throw new AppError(
        'FORBIDDEN',
        'Windows requiere permisos de administrador para crear la regla de red privada en el Firewall. Ejecuta la autorización con privilegios elevados o aplica la regla documentada.',
      );
    }
    return this.status();
  }

  async removeRule(): Promise<FirewallStatus> {
    if (this.platform !== 'win32') {
      throw new AppError('VALIDATION', 'La configuración de Firewall de Windows solo está disponible en Windows.');
    }
    const script = `
$ErrorActionPreference = 'Stop'
Remove-NetFirewallRule -Name $env:MESACLOUD_FW_NAME -ErrorAction SilentlyContinue
Write-Output 'OK'
`;
    try {
      await this.runner(script, { MESACLOUD_FW_NAME: FIREWALL_RULE_NAME });
    } catch {
      throw new AppError(
        'FORBIDDEN',
        'Windows requiere permisos de administrador para retirar la regla del Firewall.',
      );
    }
    return this.status();
  }
}
