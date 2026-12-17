import { describe, expect, it } from 'vitest';
import { networkOf } from './network-of';

describe('networkOf', () => {
  it.each([
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::'],
    ['2001:0DB8:0001:0002:ffff:ffff:ffff:ffff', '2001:db8:1:2::'],
    ['2001:db8:1:2::', '2001:db8:1:2::'],
    ['2001:db8::1', '2001:db8::'],
    ['2001:db8:0:5::1', '2001:db8:0:5::'],
    ['2001:db8:1:2:3:4:192.0.2.1', '2001:db8:1:2::'],
    ['fe80::1%eth0', 'fe80::'],
    ['::1', '::'],
  ])('cuts %s to its /64', (ip, network) => {
    expect(networkOf(ip)).toBe(network);
    expect(networkOf(network)).toBe(network); // both sides may apply it
  });

  it.each(['::ffff:203.0.113.7', '::FFFF:cb00:7107', '0:0:0:0:0:ffff:203.0.113.7'])('gives %s as its IPv4', (ip) => {
    expect(networkOf(ip)).toBe('203.0.113.7');
  });

  it.each(['203.0.113.7', '', 'unknown', '2001:db8:::1', '1.2.3'])('leaves %j as it is', (ip) => {
    expect(networkOf(ip)).toBe(ip);
  });

  it('bounds the length of what is no address', () => {
    expect(networkOf('x'.repeat(1_000_000))).toBe('x'.repeat(64));
  });
});
