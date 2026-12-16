import { createHash } from "crypto";
import { describe, expect, it } from "vitest";
import { computeFingerprint } from "./fingerprint";
import { normalizeClientIp } from "./ip";

const base = { visitorId: "visitor-1", deviceId: "device-1", userAgent: "Mozilla/5.0" };

describe("computeFingerprint", () => {
  it("keeps the existing IPv4 /24 behaviour unchanged", () => {
    const uaHash = createHash("sha256").update(base.userAgent).digest("hex").slice(0, 8);
    const expected = createHash("sha256")
      .update(`${base.visitorId}|${base.deviceId}:203.0.113:${uaHash}`)
      .digest("hex");

    expect(computeFingerprint({ ...base, ip: "203.0.113.42" })).toBe(expected);
    expect(computeFingerprint({ ...base, ip: "203.0.113.7" })).toBe(expected);
    expect(computeFingerprint({ ...base, ip: "203.0.114.42" })).not.toBe(expected);
  });

  it("collapses IPv6 addresses from the same /64 to the same fingerprint", () => {
    const a = computeFingerprint({ ...base, ip: "2001:db8:abcd:ef12::1" });
    const b = computeFingerprint({ ...base, ip: "2001:0db8:abcd:ef12:dead:beef:0:42" });
    expect(a).toBe(b);
  });

  it("separates IPv6 addresses from different /64 prefixes", () => {
    const a = computeFingerprint({ ...base, ip: "2001:db8:abcd:ef12::1" });
    const b = computeFingerprint({ ...base, ip: "2001:db8:abcd:ef13::1" });
    expect(a).not.toBe(b);
  });

  it("treats IPv4-mapped IPv6 like the underlying IPv4 address", () => {
    expect(computeFingerprint({ ...base, ip: "::ffff:203.0.113.42" })).toBe(
      computeFingerprint({ ...base, ip: "203.0.113.9" })
    );
  });

  it("gives the same result for raw and pre-normalized IPs (anti-cheat path)", () => {
    // anti-cheat.ts passes normalizeClientIp(req.ip); referral attribution passes the raw IP.
    for (const ip of ["2001:db8:abcd:ef12::1", "203.0.113.42", "::ffff:198.51.100.3"]) {
      expect(computeFingerprint({ ...base, ip: normalizeClientIp(ip) })).toBe(
        computeFingerprint({ ...base, ip })
      );
    }
  });
});
