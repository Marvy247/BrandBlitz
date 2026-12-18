/**
 * ip.ts — Client IP normalisation shared by rate limiting and device
 * fingerprinting. IPv6 clients are collapsed to their /64 prefix (the
 * smallest block typically assigned to one subscriber) so NAT/privacy-address
 * siblings share a key, mirroring the /24 collapse applied to IPv4.
 */
import { isIP } from "node:net";

export function parseIpv4Hextets(part: string): string[] | null {
  if (isIP(part) !== 4) return null;

  const octets = part.split(".").map((octet) => Number.parseInt(octet, 10));
  return [((octets[0] << 8) | octets[1]).toString(16), ((octets[2] << 8) | octets[3]).toString(16)];
}

export function expandIpv6(address: string): string[] | null {
  const withoutZone = address.split("%", 1)[0].toLowerCase();
  const halves = withoutZone.split("::");
  if (halves.length > 2) return null;

  const expandParts = (value: string): string[] => {
    if (!value) return [];
    return value.split(":").flatMap((part) => parseIpv4Hextets(part) ?? [part]);
  };

  const left = expandParts(halves[0]);
  const right = halves.length === 2 ? expandParts(halves[1]) : [];
  const missing = 8 - left.length - right.length;
  if (missing < 0 || (halves.length === 1 && missing !== 0)) return null;

  return [...left, ...Array.from({ length: missing }, () => "0"), ...right].map((part) =>
    Number.parseInt(part || "0", 16).toString(16)
  );
}

export function normalizeClientIp(ip: string | undefined): string {
  if (!ip) return "anonymous";

  const forwardedIp = ip.split(",", 1)[0].trim();
  const unwrapped =
    forwardedIp.startsWith("[") && forwardedIp.includes("]")
      ? forwardedIp.slice(1, forwardedIp.indexOf("]"))
      : forwardedIp;
  const withoutZone = unwrapped.split("%", 1)[0].toLowerCase();

  if (isIP(withoutZone) === 4) return withoutZone;

  const ipv4Mapped = withoutZone.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/);
  if (ipv4Mapped && isIP(ipv4Mapped[1]) === 4) return ipv4Mapped[1];

  if (isIP(withoutZone) !== 6) return forwardedIp || "anonymous";

  const hextets = expandIpv6(withoutZone);
  if (!hextets) return withoutZone;

  return `${hextets.slice(0, 4).join(":")}::/64`;
}

/**
 * Coarse network prefix of a client IP for fingerprinting:
 *   IPv4 (and IPv4-mapped IPv6) → first three octets (/24)
 *   IPv6                         → "<first 4 hextets>::/64"
 * Accepts values already passed through normalizeClientIp. Returns "" when
 * no IP is available.
 */
export function ipNetworkPrefix(ip: string | undefined): string {
  if (!ip) return "";
  const normalized = normalizeClientIp(ip);
  if (isIP(normalized) === 4) return normalized.split(".").slice(0, 3).join(".");
  return normalized;
}
