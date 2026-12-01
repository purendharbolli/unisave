import test from 'node:test';
import assert from 'node:assert/strict';
import { classifyIpAddress, isPublicIpAddress } from '../ip-security';

test('allows public IPv4 and Global Unicast IPv6 addresses (2000::/3)', () => {
  assert.equal(isPublicIpAddress('93.184.216.34'), true);
  assert.equal(isPublicIpAddress('1.1.1.1'), true);
  assert.equal(isPublicIpAddress('8.8.8.8'), true);
  assert.equal(isPublicIpAddress('2606:4700:4700::1111'), true);
  assert.equal(isPublicIpAddress('2001:4860:4860::8888'), true);
  assert.equal(isPublicIpAddress('2a00:1450:4001:828::200e'), true);
});

test('blocks private, loopback, link-local, metadata, CGNAT, multicast, and reserved IPv4 ranges', () => {
  const blockedV4: Array<[string, string]> = [
    ['0.0.0.0', 'unspecified'],
    ['10.0.0.1', 'private_rfc1918'],
    ['10.255.255.254', 'private_rfc1918'],
    ['100.64.0.1', 'cgnat_shared'],
    ['100.127.255.254', 'cgnat_shared'],
    ['127.0.0.1', 'loopback'],
    ['127.255.255.254', 'loopback'],
    ['169.254.169.254', 'link_local_metadata'],
    ['172.16.0.1', 'private_rfc1918'],
    ['172.31.255.254', 'private_rfc1918'],
    ['192.168.1.1', 'private_rfc1918'],
    ['192.0.2.10', 'documentation_test_net'],
    ['198.18.0.1', 'benchmarking'],
    ['224.0.0.1', 'multicast'],
    ['255.255.255.255', 'reserved_or_broadcast'],
  ];

  for (const [ip, expectedReason] of blockedV4) {
    const res = classifyIpAddress(ip);
    assert.equal(res.isPublic, false, `Expected ${ip} to be blocked`);
    assert.equal(res.reason, expectedReason, `Unexpected reason for ${ip}`);
  }

  // Adjacent public IPs right outside RFC1918 / CGNAT must remain allowed
  assert.equal(isPublicIpAddress('172.15.255.254'), true);
  assert.equal(isPublicIpAddress('172.32.0.1'), true);
  assert.equal(isPublicIpAddress('100.63.255.254'), true);
  assert.equal(isPublicIpAddress('100.128.0.1'), true);
});

test('blocks SIIT, IPv4-mapped, non-global IPv6, and special-purpose 2000::/3 exclusions', () => {
  const blockedV6: Array<[string, string]> = [
    ['::', 'unspecified'],
    ['::1', 'loopback'],
    ['::127.0.0.1', 'ipv4_compatible_deprecated'],
    ['::ffff:127.0.0.1', 'ipv4_mapped_blocked'],
    ['::ffff:7f00:1', 'ipv4_mapped_blocked'],
    ['::ffff:169.254.169.254', 'ipv4_mapped_blocked'],
    ['::ffff:93.184.216.34', 'ipv4_mapped_blocked'],
    ['::ffff:0:127.0.0.1', 'siit_ipv4_translated'],
    ['::ffff:0:7f00:1', 'siit_ipv4_translated'],
    ['::ffff:0:169.254.169.254', 'siit_ipv4_translated'],
    ['64:ff9b::10.0.0.1', 'tunnel_address'],
    ['64:ff9b:1::127.0.0.1', 'tunnel_address'],
    ['100::1', 'discard_only'],
    ['fc00::1', 'unique_local'],
    ['fd12:3456:789a::1', 'unique_local'],
    ['fe80::1', 'link_local_metadata'],
    ['fec0::1', 'site_local_deprecated'],
    ['ff02::1', 'multicast'],
    ['fe80::1%eth0', 'zone_id_forbidden'],
    // Non-global prefixes outside 2000::/3
    ['0200::1', 'non_global_unicast'],
    ['1000::1', 'non_global_unicast'],
    ['4000::1', 'non_global_unicast'],
    ['5f00::1', 'non_global_unicast'],
    ['8000::1', 'non_global_unicast'],
    // Special-purpose exclusions inside 2000::/3
    ['2001::1', 'tunnel_address'],
    ['2001:2::1', 'benchmarking'],
    ['2001:3::1', 'tunnel_address'],
    ['2001:4:112::1', 'ietf_protocol_assignment'],
    ['2001:10::1', 'ietf_protocol_assignment'],
    ['2001:20::1', 'ietf_protocol_assignment'],
    ['2001:30::1', 'ietf_protocol_assignment'],
    ['2001:db8::1', 'documentation_test_net'],
    ['2002:7f00:1::1', 'tunnel_address'],
    ['3fff::1', 'documentation_test_net'],
  ];

  for (const [ip, expectedReason] of blockedV6) {
    const res = classifyIpAddress(ip);
    assert.equal(res.isPublic, false, `Expected IPv6 ${ip} to be blocked`);
    assert.equal(res.reason, expectedReason, `Unexpected block reason for ${ip}`);
  }
});

test('rejects malformed and non-canonical IP strings', () => {
  assert.equal(isPublicIpAddress('0177.0.0.1'), false);
  assert.equal(isPublicIpAddress('127.1'), false);
  assert.equal(isPublicIpAddress('not-an-ip'), false);
  assert.equal(isPublicIpAddress('999.999.999.999'), false);
});
