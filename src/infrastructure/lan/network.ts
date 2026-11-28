import { networkInterfaces, type NetworkInterfaceInfo as OsInterface } from 'node:os';
import { isAuthorizedLanIpv4, type NetworkInterfaceInfo } from '../../shared/lan';

export function normalizeRemoteIp(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (trimmed.startsWith('::ffff:')) return trimmed.slice(7);
  return trimmed;
}

export function ipv4ToUint32(address: string): number | null {
  const match = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(address.trim());
  if (!match) return null;
  const parts = match.slice(1).map(Number);
  if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return null;
  const [a, b, c, d] = parts as [number, number, number, number];
  return (((a << 24) | (b << 16) | (c << 8) | d) >>> 0);
}

export function classifyIpv4Address(address: string): { kind: 'private' | 'loopback' | 'blocked'; reason?: string } {
  const num = ipv4ToUint32(address);
  if (num === null) return { kind: 'blocked', reason: 'Formato IPv4 inválido.' };
  const a = (num >>> 24) & 0xff;
  const b = (num >>> 16) & 0xff;
  const c = (num >>> 8) & 0xff;
  const d = num & 0xff;

  if (address === '0.0.0.0') return { kind: 'blocked', reason: 'No se permite escuchar en todas las interfaces (0.0.0.0).' };
  if (a === 127) {
    if (b === 0 && c === 0 && d >= 1 && d <= 254) return { kind: 'loopback' };
    return { kind: 'blocked', reason: 'Dirección loopback fuera de rango operativo.' };
  }
  if (a === 169 && b === 254) return { kind: 'blocked', reason: 'Dirección automática sin router (APIPA 169.254.0.0/16).' };
  if (a === 100 && b >= 64 && b <= 127) return { kind: 'blocked', reason: 'Dirección compartida de proveedor (CGNAT 100.64.0.0/10).' };
  if (d === 0 || d === 255) return { kind: 'blocked', reason: 'Dirección de red o broadcast no utilizable.' };
  if (isAuthorizedLanIpv4(address)) return { kind: 'private' };
  return { kind: 'blocked', reason: 'Dirección pública o fuera de rangos privados RFC 1918.' };
}

export type OsInterfacesMap = NodeJS.Dict<OsInterface[]>;

export function isVirtualAdapterName(name: string): boolean {
  return /vethernet|wsl|hyper-v|docker|vbox|virtualbox|vmware|tailscale|zerotier|hamachi|loopback/i.test(name);
}

export function discoverNetworkInterfaces(provider: () => OsInterfacesMap = networkInterfaces): NetworkInterfaceInfo[] {
  const raw = provider();
  const list: NetworkInterfaceInfo[] = [];
  for (const [name, entries] of Object.entries(raw)) {
    if (!entries) continue;
    for (const entry of entries) {
      if (entry.family !== 'IPv4') continue;
      const classification = classifyIpv4Address(entry.address);
      const virtual = classification.kind === 'private' && isVirtualAdapterName(name);
      list.push({
        name,
        address: entry.address,
        netmask: entry.netmask,
        cidr: entry.cidr ?? `${entry.address}/24`,
        kind: classification.kind,
        ...(virtual ? { virtual: true } : {}),
        ...(classification.reason ? { reason: classification.reason } : {}),
      });
    }
  }
  const hasLoopback = list.some((i) => i.address === '127.0.0.1');
  if (!hasLoopback) {
    list.push({
      name: 'Loopback',
      address: '127.0.0.1',
      netmask: '255.0.0.0',
      cidr: '127.0.0.1/8',
      kind: 'loopback',
    });
  }
  return list.sort((left, right) => {
    const rank = (item: NetworkInterfaceInfo) =>
      item.kind === 'private' && !item.virtual ? 0 : item.kind === 'loopback' ? 1 : item.kind === 'private' ? 2 : 3;
    return rank(left) - rank(right) || left.name.localeCompare(right.name) || left.address.localeCompare(right.address);
  });
}

export function isRemoteInAuthorizedSubnet(remoteRaw: string | undefined, localRaw: string | undefined, netmask: string): boolean {
  const remote = normalizeRemoteIp(remoteRaw);
  const local = normalizeRemoteIp(localRaw);
  if (!isAuthorizedLanIpv4(remote) || !isAuthorizedLanIpv4(local)) return false;
  const remoteInt = ipv4ToUint32(remote);
  const localInt = ipv4ToUint32(local);
  const maskInt = ipv4ToUint32(netmask);
  if (remoteInt === null || localInt === null || maskInt === null || maskInt === 0) return false;
  return ((remoteInt & maskInt) >>> 0) === ((localInt & maskInt) >>> 0);
}
