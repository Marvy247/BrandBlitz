import { createHash } from "crypto";
import { ipNetworkPrefix } from "./ip";

export function computeFingerprint(params: {
  visitorId: string | undefined;
  deviceId: string | undefined;
  ip: string | undefined;
  userAgent: string | undefined;
}): string {
  const { visitorId, deviceId, ip, userAgent } = params;

  // Combine both client-supplied IDs — rotating just one doesn't escape the fingerprint
  const clientSig = `${visitorId ?? ""}|${deviceId ?? ""}`;
  // Network prefix (IPv4 /24, IPv6 /64) collapses NAT siblings without exposing the full address
  const ipPrefix = ipNetworkPrefix(ip);
  const uaHash = createHash("sha256")
    .update(userAgent ?? "")
    .digest("hex")
    .slice(0, 8);

  return createHash("sha256").update(`${clientSig}:${ipPrefix}:${uaHash}`).digest("hex");
}
