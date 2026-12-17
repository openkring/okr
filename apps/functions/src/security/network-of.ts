// The network an address stands for in the attempt counters and the burst rules (spec 1.228): whoever
// has one IPv6 address has its whole /64, and could otherwise use a new address for every attempt.
import { isIPv4, isIPv6 } from 'node:net';

/** longest input returned as it is: what is no address may be typed by a caller */
const MAX_INPUT_CHARS = 64;

/** The eight 16-bit groups of a valid IPv6 address. */
function groupsOf(ip: string): number[] {
  // a trailing dotted IPv4 stands for the last two groups
  const hex = ip.replace(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/, (_, a, b, c, d) =>
    `${((+a << 8) | +b).toString(16)}:${((+c << 8) | +d).toString(16)}`);
  const [head, tail] = hex.split('::').map((part) => (part ? part.split(':').map((g) => parseInt(g, 16)) : []));
  return tail === undefined ? head : [...head, ...new Array<number>(8 - head.length - tail.length).fill(0), ...tail];
}

/**
 * IPv6 cut to its /64 in canonical form (`2001:db8:1:2::`, itself a valid address), an IPv4-mapped one
 * as that IPv4, IPv4 unchanged. What is no address comes back unchanged, cut to 64 characters. Pure.
 */
export function networkOf(ip: string): string {
  if (isIPv4(ip)) return ip;
  if (!isIPv6(ip)) return ip.slice(0, MAX_INPUT_CHARS);
  const groups = groupsOf(ip.split('%')[0]); // without a zone (fe80::1%eth0)
  if (groups.slice(0, 5).every((g) => g === 0) && groups[5] === 0xffff) {
    return [groups[6] >> 8, groups[6] & 0xff, groups[7] >> 8, groups[7] & 0xff].join('.');
  }
  // the last four groups are 0: together with the zeros before them they are always the longest run
  const network = groups.slice(0, 4);
  while (network.length && network[network.length - 1] === 0) network.pop();
  return `${network.map((g) => g.toString(16)).join(':')}::`;
}
