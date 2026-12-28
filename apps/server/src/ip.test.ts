import { describe, expect, it } from "vitest";
import { canonicalIp, throttleIp } from "./ip";

describe("canonical IP addresses", () => {
  it("keeps IPv4 dotted decimal and maps IPv4-mapped IPv6 to IPv4", () => {
    expect(canonicalIp(" 192.0.2.10 ")).toBe("192.0.2.10");
    expect(canonicalIp("::ffff:192.0.2.10")).toBe("192.0.2.10");
    expect(canonicalIp("0:0:0:0:0:ffff:c000:020a")).toBe("192.0.2.10");
    expect(throttleIp(canonicalIp("::ffff:192.0.2.10"))).toBe("192.0.2.10");
  });

  it("lowercases and expands IPv6 and keys throttle buckets by /64", () => {
    expect(canonicalIp("2001:DB8::1")).toBe("2001:0db8:0000:0000:0000:0000:0000:0001");
    expect(canonicalIp("2001:0db8:0:0:0:0:0:0")).toBe("2001:0db8:0000:0000:0000:0000:0000:0000");
    expect(canonicalIp("::1")).toBe("0000:0000:0000:0000:0000:0000:0000:0001");
    expect(canonicalIp("::")).toBe("0000:0000:0000:0000:0000:0000:0000:0000");
    expect(canonicalIp("2001:db8:1:2:3:4:5:6")).toBe("2001:0db8:0001:0002:0003:0004:0005:0006");
    expect(canonicalIp("2001:db8:1:2::9")).toBe("2001:0db8:0001:0002:0000:0000:0000:0009");
    const sameNetwork = ["2001:db8:1:2::1", "2001:db8:1:2:ffff:ffff:ffff:ffff"];
    expect(new Set(sameNetwork.map((value) => throttleIp(canonicalIp(value)))).size).toBe(1);
    expect(throttleIp(canonicalIp("2001:0db8:0001:0002:0000:0000:0000:0001"))).toBe(
      "2001:0db8:0001:0002::/64",
    );
    expect(throttleIp(canonicalIp("2001:db8:1:2::1"))).not.toBe(throttleIp(canonicalIp("2001:db8:1:3::1")));
  });

  it("accepts zone ids and drops them only from the throttle bucket", () => {
    expect(canonicalIp("FE80::1%ETH0")).toBe("fe80:0000:0000:0000:0000:0000:0000:0001%eth0");
    expect(throttleIp(canonicalIp("fe80::1%eth0"))).toBe("fe80:0000:0000:0000::/64");
    expect(throttleIp(canonicalIp("fe80::2%eth0"))).toBe(throttleIp(canonicalIp("fe80::2%eth1")));
    expect(canonicalIp("fe80::1%")).toBe("unknown");
  });

  it("strips ports and IPv6 brackets before parsing", () => {
    expect(canonicalIp("1.2.3.4:5678")).toBe("1.2.3.4");
    expect(canonicalIp("[::1]:80")).toBe(canonicalIp("::1"));
    expect(canonicalIp("[2001:db8::1]:443")).toBe(canonicalIp("2001:db8::1"));
    expect(canonicalIp("[::ffff:192.0.2.10]:1234")).toBe("192.0.2.10");
    expect(throttleIp(canonicalIp("1.2.3.4:5678"))).toBe("1.2.3.4");
    expect(throttleIp(canonicalIp("[2001:db8:1:2::1]:443"))).toBe(throttleIp(canonicalIp("2001:db8:1:2::2")));
  });

  it("puts anything that is not an address in one unknown bucket", () => {
    for (const value of [
      "",
      "   ",
      "unknown",
      "not-an-ip",
      "192.0.2.999",
      "2001:db8:::1",
      "1.2.3.4:99999",
      "[::1]x",
    ]) {
      expect(canonicalIp(value), value).toBe("unknown");
      expect(throttleIp(canonicalIp(value)), value).toBe("unknown");
    }
  });
});
