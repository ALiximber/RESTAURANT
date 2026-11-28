import {
  X509Certificate,
  createHash,
  createPrivateKey,
  generateKeyPairSync,
  randomBytes,
  sign,
  type KeyObject,
} from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TlsCertificateInfo } from '../../shared/lan';

// Minimal RFC 5280 / X.690 strict DER encoder for ECDSA P-256 Local PKI.
function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  if (length <= 0xff) return Buffer.from([0x81, length]);
  if (length <= 0xffff) return Buffer.from([0x82, (length >> 8) & 0xff, length & 0xff]);
  return Buffer.from([0x83, (length >> 16) & 0xff, (length >> 8) & 0xff, length & 0xff]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSequence(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derSet(...items: Buffer[]): Buffer {
  return derTag(0x31, Buffer.concat(items));
}

function derOctetString(content: Buffer): Buffer {
  return derTag(0x04, content);
}

function derBitString(content: Buffer, unusedBits = 0): Buffer {
  return derTag(0x03, Buffer.concat([Buffer.from([unusedBits]), content]));
}

function derUtf8String(value: string): Buffer {
  return derTag(0x0c, Buffer.from(value, 'utf8'));
}

function derBooleanTrue(): Buffer {
  return Buffer.from([0x01, 0x01, 0xff]);
}

function derInteger(value: number | Buffer): Buffer {
  let bytes: Buffer;
  if (typeof value === 'number') {
    if (value === 0) return Buffer.from([0x02, 0x01, 0x00]);
    const list: number[] = [];
    let n = value;
    while (n > 0) {
      list.unshift(n & 0xff);
      n = Math.floor(n / 256);
    }
    bytes = Buffer.from(list);
  } else {
    bytes = Buffer.from(value);
  }
  let offset = 0;
  while (offset < bytes.length - 1 && bytes[offset] === 0x00 && (bytes[offset + 1]! & 0x80) === 0) {
    offset++;
  }
  bytes = bytes.subarray(offset);
  if ((bytes[0]! & 0x80) !== 0) bytes = Buffer.concat([Buffer.from([0x00]), bytes]);
  return derTag(0x02, bytes);
}

function derOid(oid: string): Buffer {
  const arcs = oid.split('.').map(Number);
  const out: number[] = [40 * arcs[0]! + arcs[1]!];
  for (let i = 2; i < arcs.length; i++) {
    let v = arcs[i]!;
    if (v === 0) {
      out.push(0);
      continue;
    }
    const bytes: number[] = [];
    while (v > 0) {
      bytes.unshift(v & 0x7f);
      v = Math.floor(v / 128);
    }
    for (let j = 0; j < bytes.length - 1; j++) bytes[j]! |= 0x80;
    out.push(...bytes);
  }
  return derTag(0x06, Buffer.from(out));
}

function derTime(date: Date): Buffer {
  const year = date.getUTCFullYear();
  const pad = (n: number) => String(n).padStart(2, '0');
  const tail =
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    'Z';
  if (year < 2050) {
    return derTag(0x17, Buffer.from(pad(year % 100) + tail, 'ascii'));
  }
  return derTag(0x18, Buffer.from(String(year) + tail, 'ascii'));
}

function derName(organization: string, commonName: string): Buffer {
  const attr = (oid: string, val: string) => derSet(derSequence(derOid(oid), derUtf8String(val)));
  return derSequence(attr('2.5.4.10', organization), attr('2.5.4.3', commonName));
}

// X.690 DER: critical BOOLEAN DEFAULT FALSE must be omitted when false.
function derExtension(oid: string, critical: boolean, extnValueDer: Buffer): Buffer {
  return critical
    ? derSequence(derOid(oid), derBooleanTrue(), derOctetString(extnValueDer))
    : derSequence(derOid(oid), derOctetString(extnValueDer));
}

function extractPublicKeySki(spkiDer: Buffer): Buffer {
  // P-256 SPKI DER ends with BIT STRING 03 42 00 <65-byte uncompressed point>.
  const point = spkiDer.subarray(spkiDer.length - 65);
  return createHash('sha1').update(point).digest();
}

function toPem(label: string, der: Buffer): string {
  const b64 = der.toString('base64');
  const lines = b64.match(/.{1,64}/g) ?? [];
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`;
}

function randomSerial(): Buffer {
  const serial = randomBytes(16);
  serial[0] = (serial[0]! & 0x7f) | 0x01;
  return serial;
}

const OID_ECDSA_SHA256 = '1.2.840.10045.4.3.2';

export interface TlsMaterials {
  caCertPem: string;
  leafKeyPem: string;
  leafCertPem: string;
  info: TlsCertificateInfo;
}

export function generateRootCa(installationShortId: string, now = Date.now()): { caKeyPem: string; caCertPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const spkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const ski = extractPublicKeySki(spkiDer);
  const subject = derName('MesaCloud Local', `MesaCloud Local Root CA (${installationShortId})`);
  const notBefore = new Date(now - 5 * 60 * 1000);
  const notAfter = new Date(now + 3650 * 24 * 60 * 60 * 1000);

  const extensions = derSequence(
    derExtension('2.5.29.19', true, derSequence(derBooleanTrue(), derInteger(0))), // BasicConstraints CA:TRUE, pathlen:0
    derExtension('2.5.29.15', true, derBitString(Buffer.from([0x06]), 1)), // KeyUsage: keyCertSign | cRLSign
    derExtension('2.5.29.14', false, derOctetString(ski)), // SubjectKeyIdentifier
  );

  const tbs = derSequence(
    derTag(0xa0, derInteger(2)),
    derInteger(randomSerial()),
    derSequence(derOid(OID_ECDSA_SHA256)),
    subject,
    derSequence(derTime(notBefore), derTime(notAfter)),
    subject,
    spkiDer,
    derTag(0xa3, extensions),
  );

  const signature = sign('sha256', tbs, privateKey);
  const certDer = derSequence(tbs, derSequence(derOid(OID_ECDSA_SHA256)), derBitString(signature, 0));
  const caCertPem = toPem('CERTIFICATE', certDer);
  const caKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  const parsed = new X509Certificate(caCertPem);
  if (!parsed.ca || !parsed.verify(parsed.publicKey)) {
    throw new Error('Falló la autoverificación criptográfica de la CA raíz local.');
  }
  return { caKeyPem, caCertPem };
}

export function issueLeafCertificate(
  caKeyPem: string,
  caCertPem: string,
  ipAddresses: string[],
  now = Date.now(),
  validityDays = 365,
): { leafKeyPem: string; leafCertPem: string } {
  const uniqueIps = Array.from(new Set(ipAddresses));
  if (!uniqueIps.length) throw new Error('El certificado del servidor requiere al menos una dirección IP autorizada.');
  if (validityDays > 397) throw new Error('La vigencia del certificado hoja no debe exceder 397 días.');

  const caCert = new X509Certificate(caCertPem);
  const caKey: KeyObject = createPrivateKey(caKeyPem);
  const caSpkiDer = caCert.publicKey.export({ type: 'spki', format: 'der' });
  const caSki = extractPublicKeySki(caSpkiDer);

  // Extract exact issuer Name DER from CA certificate to guarantee byte-for-byte Issuer match.
  const issuerCommonNameMatch = /CN=([^\n,]+)/.exec(caCert.subject);
  const issuerCn = issuerCommonNameMatch?.[1] ?? 'MesaCloud Local Root CA';
  const issuer = derName('MesaCloud Local', issuerCn);
  const subject = derName('MesaCloud Local', 'MesaCloud Local LAN Server');

  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const leafSpkiDer = publicKey.export({ type: 'spki', format: 'der' });
  const leafSki = extractPublicKeySki(leafSpkiDer);

  const notBefore = new Date(now - 5 * 60 * 1000);
  const notAfter = new Date(now + validityDays * 24 * 60 * 60 * 1000);

  const sanEntries: Buffer[] = [];
  if (uniqueIps.includes('127.0.0.1')) {
    sanEntries.push(derTag(0x82, Buffer.from('localhost', 'ascii')));
  }
  for (const ip of uniqueIps) {
    const octets = ip.split('.').map(Number);
    if (octets.length !== 4 || octets.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
      throw new Error(`Dirección IP inválida para certificado TLS: ${ip}`);
    }
    sanEntries.push(derTag(0x87, Buffer.from(octets)));
  }

  const extensions = derSequence(
    derExtension('2.5.29.19', true, derSequence()), // BasicConstraints CA:FALSE (default omitted per X.690 DER)
    derExtension('2.5.29.15', true, derBitString(Buffer.from([0x80]), 7)), // KeyUsage: digitalSignature
    derExtension('2.5.29.37', false, derSequence(derOid('1.3.6.1.5.5.7.3.1'))), // ExtendedKeyUsage: serverAuth
    derExtension('2.5.29.14', false, derOctetString(leafSki)), // SubjectKeyIdentifier
    derExtension('2.5.29.35', false, derSequence(derTag(0x80, caSki))), // AuthorityKeyIdentifier
    derExtension('2.5.29.17', false, derSequence(...sanEntries)), // SubjectAlternativeName
  );

  const tbs = derSequence(
    derTag(0xa0, derInteger(2)),
    derInteger(randomSerial()),
    derSequence(derOid(OID_ECDSA_SHA256)),
    issuer,
    derSequence(derTime(notBefore), derTime(notAfter)),
    subject,
    leafSpkiDer,
    derTag(0xa3, extensions),
  );

  const signature = sign('sha256', tbs, caKey);
  const certDer = derSequence(tbs, derSequence(derOid(OID_ECDSA_SHA256)), derBitString(signature, 0));
  const leafCertPem = toPem('CERTIFICATE', certDer);
  const leafKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  const parsedLeaf = new X509Certificate(leafCertPem);
  if (parsedLeaf.ca || !parsedLeaf.verify(caCert.publicKey)) {
    throw new Error('Falló la verificación del certificado hoja contra la CA raíz local.');
  }
  for (const ip of uniqueIps) {
    if (parsedLeaf.checkIP(ip) !== ip) {
      throw new Error(`El certificado generado no cubre la IP autorizada ${ip}.`);
    }
  }
  return { leafKeyPem, leafCertPem };
}

export function describeCertificates(caCertPem: string, leafCertPem: string): TlsCertificateInfo {
  const ca = new X509Certificate(caCertPem);
  const leaf = new X509Certificate(leafCertPem);
  const sanRaw = leaf.subjectAltName ?? '';
  const sanAddresses = sanRaw
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part.startsWith('IP Address:'))
    .map((part) => part.slice('IP Address:'.length).trim());

  return {
    caFingerprintSha256: ca.fingerprint256,
    caSubject: ca.subject.replace(/\n/g, ', '),
    caValidUntil: new Date(ca.validTo).toISOString(),
    leafFingerprintSha256: leaf.fingerprint256,
    leafValidFrom: new Date(leaf.validFrom).toISOString(),
    leafValidUntil: new Date(leaf.validTo).toISOString(),
    sanAddresses,
  };
}

export class LocalPkiStore {
  private readonly tlsDir: string;
  private readonly caKeyPath: string;
  private readonly caCertPath: string;
  private readonly leafKeyPath: string;
  private readonly leafCertPath: string;

  constructor(userDataDir: string, private readonly installationId: string, private readonly clock: () => number = Date.now) {
    this.tlsDir = join(userDataDir, 'tls');
    this.caKeyPath = join(this.tlsDir, 'ca-key.pem');
    this.caCertPath = join(this.tlsDir, 'ca-cert.pem');
    this.leafKeyPath = join(this.tlsDir, 'server-key.pem');
    this.leafCertPath = join(this.tlsDir, 'server-cert.pem');
  }

  private ensureRootCa(): { caKeyPem: string; caCertPem: string } {
    mkdirSync(this.tlsDir, { recursive: true, mode: 0o700 });
    if (existsSync(this.caKeyPath) && existsSync(this.caCertPath)) {
      const caKeyPem = readFileSync(this.caKeyPath, 'utf8');
      const caCertPem = readFileSync(this.caCertPath, 'utf8');
      const ca = new X509Certificate(caCertPem);
      const remainingMs = Date.parse(ca.validTo) - this.clock();
      if (ca.ca && ca.verify(ca.publicKey) && remainingMs > 30 * 24 * 60 * 60 * 1000) {
        return { caKeyPem, caCertPem };
      }
    }
    const generated = generateRootCa(this.installationId.slice(0, 8), this.clock());
    writeFileSync(this.caKeyPath, generated.caKeyPem, { encoding: 'utf8', mode: 0o600 });
    writeFileSync(this.caCertPath, generated.caCertPem, { encoding: 'utf8', mode: 0o644 });
    return generated;
  }

  ensureMaterials(bindAddresses: string[], forceRotateLeaf = false): TlsMaterials {
    const ips = bindAddresses.length ? Array.from(new Set(bindAddresses)) : ['127.0.0.1'];
    const { caKeyPem, caCertPem } = this.ensureRootCa();
    const ca = new X509Certificate(caCertPem);

    if (!forceRotateLeaf && existsSync(this.leafKeyPath) && existsSync(this.leafCertPath)) {
      try {
        const leafKeyPem = readFileSync(this.leafKeyPath, 'utf8');
        const leafCertPem = readFileSync(this.leafCertPath, 'utf8');
        const leaf = new X509Certificate(leafCertPem);
        const remainingMs = Date.parse(leaf.validTo) - this.clock();
        const info = describeCertificates(caCertPem, leafCertPem);
        const sameIps =
          ips.length === info.sanAddresses.length && ips.every((ip) => leaf.checkIP(ip) === ip);
        if (!leaf.ca && leaf.verify(ca.publicKey) && remainingMs > 7 * 24 * 60 * 60 * 1000 && sameIps) {
          return { caCertPem, leafKeyPem, leafCertPem, info };
        }
      } catch {
        // Re-issue leaf certificate below if missing or invalid.
      }
    }

    const issued = issueLeafCertificate(caKeyPem, caCertPem, ips, this.clock());
    writeFileSync(this.leafKeyPath, issued.leafKeyPem, { encoding: 'utf8', mode: 0o600 });
    writeFileSync(this.leafCertPath, issued.leafCertPem, { encoding: 'utf8', mode: 0o644 });
    return {
      caCertPem,
      leafKeyPem: issued.leafKeyPem,
      leafCertPem: issued.leafCertPem,
      info: describeCertificates(caCertPem, issued.leafCertPem),
    };
  }

  readInfoIfPresent(): TlsCertificateInfo | null {
    if (!existsSync(this.caCertPath) || !existsSync(this.leafCertPath)) return null;
    try {
      return describeCertificates(readFileSync(this.caCertPath, 'utf8'), readFileSync(this.leafCertPath, 'utf8'));
    } catch {
      return null;
    }
  }

  exportRootCa(): { caCertPem: string; fingerprintSha256: string } {
    const { caCertPem } = this.ensureRootCa();
    const ca = new X509Certificate(caCertPem);
    return { caCertPem, fingerprintSha256: ca.fingerprint256 };
  }
}
