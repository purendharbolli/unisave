import 'server-only';

export type IpBlockReason =
  | 'invalid_ip'
  | 'zone_id_forbidden'
  | 'unspecified'
  | 'loopback'
  | 'private_rfc1918'
  | 'link_local_metadata'
  | 'cgnat_shared'
  | 'ietf_protocol_assignment'
  | 'documentation_test_net'
  | 'benchmarking'
  | 'multicast'
  | 'reserved_or_broadcast'
  | 'unique_local'
  | 'site_local_deprecated'
  | 'discard_only'
  | 'tunnel_address'
  | 'ipv4_compatible_deprecated'
  | 'ipv4_mapped_blocked'
  | 'siit_ipv4_translated'
  | 'non_global_unicast';

export interface IpClassification {
  ip: string;
  family: 4 | 6 | null;
  isPublic: boolean;
  reason?: IpBlockReason;
}

interface Ipv4CidrRule {
  network: number;
  mask: number;
  reason: IpBlockReason;
}

function ipv4BytesToUint32(a: number, b: number, c: number, d: number): number {
  return (((a & 0xff) << 24) | ((b & 0xff) << 16) | ((c & 0xff) << 8) | (d & 0xff)) >>> 0;
}

function cidrMaskV4(prefixLen: number): number {
  if (prefixLen === 0) return 0;
  return (0xffffffff << (32 - prefixLen)) >>> 0;
}

function makeV4Rule(
  a: number,
  b: number,
  c: number,
  d: number,
  prefixLen: number,
  reason: IpBlockReason
): Ipv4CidrRule {
  const mask = cidrMaskV4(prefixLen);
  const network = (ipv4BytesToUint32(a, b, c, d) & mask) >>> 0;
  return { network, mask, reason };
}

const IPV4_BLOCK_RULES: readonly Ipv4CidrRule[] = [
  makeV4Rule(0, 0, 0, 0, 8, 'unspecified'),
  makeV4Rule(10, 0, 0, 0, 8, 'private_rfc1918'),
  makeV4Rule(100, 64, 0, 0, 10, 'cgnat_shared'),
  makeV4Rule(127, 0, 0, 0, 8, 'loopback'),
  makeV4Rule(169, 254, 0, 0, 16, 'link_local_metadata'),
  makeV4Rule(172, 16, 0, 0, 12, 'private_rfc1918'),
  makeV4Rule(192, 0, 0, 0, 24, 'ietf_protocol_assignment'),
  makeV4Rule(192, 0, 2, 0, 24, 'documentation_test_net'),
  makeV4Rule(192, 88, 99, 0, 24, 'tunnel_address'),
  makeV4Rule(192, 168, 0, 0, 16, 'private_rfc1918'),
  makeV4Rule(198, 18, 0, 0, 15, 'benchmarking'),
  makeV4Rule(198, 51, 100, 0, 24, 'documentation_test_net'),
  makeV4Rule(203, 0, 113, 0, 24, 'documentation_test_net'),
  makeV4Rule(224, 0, 0, 0, 4, 'multicast'),
  makeV4Rule(240, 0, 0, 0, 4, 'reserved_or_broadcast'),
];

/**
 * Strictly parses a canonical dotted-decimal IPv4 address (no octal, hex, or shorthand).
 */
export function parseCanonicalIpv4(input: string): number | null {
  const trimmed = input.trim();
  const parts = trimmed.split('.');
  if (parts.length !== 4) return null;

  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) {
      return null;
    }
    const val = Number(part);
    if (val < 0 || val > 255) {
      return null;
    }
    octets.push(val);
  }

  return ipv4BytesToUint32(octets[0], octets[1], octets[2], octets[3]);
}

function classifyIpv4Uint32(ipInt: number): IpBlockReason | null {
  for (const rule of IPV4_BLOCK_RULES) {
    if ((ipInt & rule.mask) >>> 0 === rule.network) {
      return rule.reason;
    }
  }
  return null;
}

/**
 * Parses an IPv6 address (with optional surrounding brackets) into 8 16-bit hextets.
 * Rejects zone identifiers (e.g. %eth0) and malformed syntax.
 */
export function parseIpv6Hextets(input: string): { hextets: number[] | null; hasZoneId: boolean } {
  let addr = input.trim();
  if (addr.startsWith('[') && addr.endsWith(']')) {
    addr = addr.slice(1, -1);
  }

  if (!addr || addr.includes('%')) {
    return { hextets: null, hasZoneId: addr.includes('%') };
  }

  // Handle optional embedded IPv4 tail (e.g., ::ffff:127.0.0.1, ::ffff:0:127.0.0.1)
  let embeddedIpv4Hextets: [number, number] | null = null;
  if (addr.includes('.')) {
    const lastColon = addr.lastIndexOf(':');
    if (lastColon === -1) {
      return { hextets: null, hasZoneId: false };
    }
    const ipv4Part = addr.slice(lastColon + 1);
    const v4Int = parseCanonicalIpv4(ipv4Part);
    if (v4Int === null) {
      return { hextets: null, hasZoneId: false };
    }
    embeddedIpv4Hextets = [(v4Int >>> 16) & 0xffff, v4Int & 0xffff];
    addr = addr.slice(0, lastColon + 1) + '0:0';
  }

  const doubleColonParts = addr.split('::');
  if (doubleColonParts.length > 2) {
    return { hextets: null, hasZoneId: false };
  }

  const parseSegmentGroup = (group: string): number[] | null => {
    if (group === '') return [];
    const tokens = group.split(':');
    const out: number[] = [];
    for (const token of tokens) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(token)) {
        return null;
      }
      out.push(parseInt(token, 16));
    }
    return out;
  };

  let hextets: number[];
  if (doubleColonParts.length === 2) {
    const left = parseSegmentGroup(doubleColonParts[0]);
    const right = parseSegmentGroup(doubleColonParts[1]);
    if (!left || !right) {
      return { hextets: null, hasZoneId: false };
    }
    const missing = 8 - (left.length + right.length);
    if (missing < 1) {
      return { hextets: null, hasZoneId: false };
    }
    hextets = [...left, ...new Array<number>(missing).fill(0), ...right];
  } else {
    const full = parseSegmentGroup(addr);
    if (!full || full.length !== 8) {
      return { hextets: null, hasZoneId: false };
    }
    hextets = full;
  }

  if (embeddedIpv4Hextets) {
    hextets[6] = embeddedIpv4Hextets[0];
    hextets[7] = embeddedIpv4Hextets[1];
  }

  return { hextets, hasZoneId: false };
}

/**
 * Classifies an IPv6 address using a conservative Global Unicast allowlist (2000::/3)
 * with explicit reserved, transition, and special-purpose exclusions.
 */
function classifyIpv6Hextets(h: readonly number[]): IpBlockReason | null {
  const allZero4 = h[0] === 0 && h[1] === 0 && h[2] === 0 && h[3] === 0;

  // ::/128 (unspecified) and ::1/128 (loopback)
  if (allZero4 && h[4] === 0 && h[5] === 0 && h[6] === 0) {
    if (h[7] === 0) return 'unspecified';
    if (h[7] === 1) return 'loopback';
    return 'ipv4_compatible_deprecated';
  }

  // ::/96 (deprecated IPv4-compatible IPv6)
  if (allZero4 && h[4] === 0 && h[5] === 0) {
    return 'ipv4_compatible_deprecated';
  }

  // ::ffff:0:0/96 (IPv4-mapped IPv6 — non-global transition range, always blocked)
  if (allZero4 && h[4] === 0 && h[5] === 0xffff) {
    return 'ipv4_mapped_blocked';
  }

  // ::ffff:0:0:0/96 (SIIT IPv4-translated, RFC 2765, e.g. ::ffff:0:127.0.0.1)
  if (allZero4 && h[4] === 0xffff && h[5] === 0) {
    return 'siit_ipv4_translated';
  }

  // 64:ff9b::/96 & 64:ff9b:1::/48 (NAT64 translation ranges)
  if (
    h[0] === 0x0064 &&
    h[1] === 0xff9b &&
    ((h[2] === 0 && h[3] === 0 && h[4] === 0 && h[5] === 0) || h[2] === 0x0001)
  ) {
    return 'tunnel_address';
  }

  // 100::/64 (Discard-only)
  if (h[0] === 0x0100 && h[1] === 0 && h[2] === 0 && h[3] === 0) {
    return 'discard_only';
  }

  // fc00::/7 (Unique Local Addresses: fc00:: - fdff::)
  if ((h[0] & 0xfe00) === 0xfc00) {
    return 'unique_local';
  }

  // fe80::/10 (Link-local)
  if ((h[0] & 0xffc0) === 0xfe80) {
    return 'link_local_metadata';
  }

  // fec0::/10 (Deprecated Site-local)
  if ((h[0] & 0xffc0) === 0xfec0) {
    return 'site_local_deprecated';
  }

  // ff00::/8 (Multicast)
  if ((h[0] & 0xff00) === 0xff00) {
    return 'multicast';
  }

  // Conservative allowlist: only Global Unicast 2000::/3 (0x2000..0x3fff) is routable
  if ((h[0] & 0xe000) !== 0x2000) {
    return 'non_global_unicast';
  }

  // Reserved and special-purpose exclusions inside 2000::/3:
  if (h[0] === 0x2001) {
    // 2001::/32 (Teredo tunneling)
    if (h[1] === 0x0000) return 'tunnel_address';
    // 2001:2::/48 (Benchmarking)
    if (h[1] === 0x0002 && h[2] === 0x0000) return 'benchmarking';
    // 2001:3::/32 (AMT)
    if (h[1] === 0x0003) return 'tunnel_address';
    // 2001:4:112::/48 (AS112-v6)
    if (h[1] === 0x0004 && h[2] === 0x0112) return 'ietf_protocol_assignment';
    // 2001:10::/28 (Deprecated ORCHID)
    if ((h[1] & 0xfff0) === 0x0010) return 'ietf_protocol_assignment';
    // 2001:20::/28 (ORCHIDv2)
    if ((h[1] & 0xfff0) === 0x0020) return 'ietf_protocol_assignment';
    // 2001:30::/28 (Drone Remote ID)
    if ((h[1] & 0xfff0) === 0x0030) return 'ietf_protocol_assignment';
    // 2001:db8::/32 (Documentation)
    if (h[1] === 0x0db8) return 'documentation_test_net';
  }

  // 2002::/16 (6to4 tunneling)
  if (h[0] === 0x2002) {
    return 'tunnel_address';
  }

  // 3fff::/20 (Documentation, RFC 9637)
  if (h[0] === 0x3fff && (h[1] & 0xf000) === 0x0000) {
    return 'documentation_test_net';
  }

  return null;
}

/**
 * Classifies an IPv4 or IPv6 literal and determines whether it is publicly routable.
 */
export function classifyIpAddress(rawIp: string): IpClassification {
  const trimmed = rawIp.trim();
  const v4 = parseCanonicalIpv4(trimmed);
  if (v4 !== null) {
    const reason = classifyIpv4Uint32(v4);
    return {
      ip: trimmed,
      family: 4,
      isPublic: reason === null,
      reason: reason ?? undefined,
    };
  }

  const { hextets, hasZoneId } = parseIpv6Hextets(trimmed);
  if (hasZoneId) {
    return {
      ip: trimmed,
      family: 6,
      isPublic: false,
      reason: 'zone_id_forbidden',
    };
  }

  if (hextets !== null) {
    const reason = classifyIpv6Hextets(hextets);
    return {
      ip: trimmed,
      family: 6,
      isPublic: reason === null,
      reason: reason ?? undefined,
    };
  }

  return {
    ip: trimmed,
    family: null,
    isPublic: false,
    reason: 'invalid_ip',
  };
}

export function isPublicIpAddress(rawIp: string): boolean {
  return classifyIpAddress(rawIp).isPublic;
}
