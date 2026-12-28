import { isIP } from "node:net";
import { getConnInfo } from "@hono/node-server/conninfo";
import type { Context } from "hono";

export const UNKNOWN_IP = "unknown";

function parseIPv4(value: string): number[] | null {
  if (isIP(value) !== 4) return null;
  return value.split(".").map(Number);
}

function parseIPv6(value: string): number[] | null {
  if (isIP(value) !== 6) return null;
  const parsePart = (part: string): number[] | null => {
    if (!part) return [];
    const pieces = part.split(":");
    const out: number[] = [];
    for (let index = 0; index < pieces.length; index++) {
      const piece = pieces[index] as string;
      if (!piece) return null;
      if (piece.includes(".")) {
        if (index !== pieces.length - 1) return null;
        const v4 = parseIPv4(piece);
        if (!v4) return null;
        out.push(((v4[0] as number) << 8) | (v4[1] as number));
        out.push(((v4[2] as number) << 8) | (v4[3] as number));
      } else {
        if (!/^[0-9a-f]{1,4}$/i.test(piece)) return null;
        out.push(Number.parseInt(piece, 16));
      }
    }
    return out;
  };

  const double = value.indexOf("::");
  if (double !== -1) {
    if (value.indexOf("::", double + 2) !== -1) return null;
    const left = parsePart(value.slice(0, double));
    const right = parsePart(value.slice(double + 2));
    if (!left || !right) return null;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    return [...left, ...Array<number>(missing).fill(0), ...right];
  }
  const groups = parsePart(value);
  return groups && groups.length === 8 ? groups : null;
}

function splitZone(raw: string): { address: string; zone?: string } {
  const percent = raw.indexOf("%");
  if (percent === -1) return { address: raw };
  return { address: raw.slice(0, percent), zone: raw.slice(percent + 1) };
}

function mappedIPv4(groups: number[]): string | null {
  if (!groups.slice(0, 5).every((group) => group === 0) || groups[5] !== 0xffff) return null;
  const high = groups[6] as number;
  const low = groups[7] as number;
  return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
}

/**
 * Canonical address for logs: IPv4 as dotted decimal, IPv4-mapped IPv6 as IPv4, and other IPv6
 * lowercased with all eight groups expanded. Anything else is the one unknown value.
 */
function validPort(port: string): boolean {
  if (!/^\d{1,5}$/.test(port)) return false;
  const value = Number(port);
  return value >= 0 && value <= 65_535;
}

/** Strips an optional `:port` from IPv4 and brackets/port from IPv6 before parsing. */
function stripAddressPort(raw: string): string | null {
  const value = raw.trim();
  if (value.startsWith("[")) {
    const close = value.indexOf("]");
    if (close === -1) return null;
    const inside = value.slice(1, close);
    const rest = value.slice(close + 1);
    if (rest === "") return inside;
    if (!rest.startsWith(":") || !validPort(rest.slice(1))) return null;
    return inside;
  }
  const ipv4Port = /^(\d{1,3}(?:\.\d{1,3}){3}):(\d+)$/.exec(value);
  if (ipv4Port) {
    if (!validPort(ipv4Port[2] as string)) return null;
    return ipv4Port[1] as string;
  }
  return value;
}

export function canonicalIp(raw: string): string {
  const value = stripAddressPort(raw);
  if (value === null || !value) return UNKNOWN_IP;
  const v4 = parseIPv4(value);
  if (v4) return v4.join(".");
  const { address, zone } = splitZone(value);
  if (zone !== undefined && (!zone || zone.includes("%") || /\s/.test(zone))) return UNKNOWN_IP;
  const groups = parseIPv6(address);
  if (!groups) return UNKNOWN_IP;
  const mapped = mappedIPv4(groups);
  if (mapped) return mapped;
  const full = groups.map((group) => group.toString(16).padStart(4, "0")).join(":");
  return zone ? `${full}%${zone.toLowerCase()}` : full;
}

/** Throttle bucket for a canonical address: IPv4 as is, IPv6 by its /64, zone ignored. */
export function throttleIp(canonical: string): string {
  if (canonical === UNKNOWN_IP) return UNKNOWN_IP;
  const { address } = splitZone(canonical);
  if (parseIPv4(address)) return address;
  const groups = parseIPv6(address);
  if (!groups) return UNKNOWN_IP;
  const mapped = mappedIPv4(groups);
  if (mapped) return mapped;
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16).padStart(4, "0"))
    .join(":")}::/64`;
}

/**
 * The caller's canonical IP address. With `trustProxy` hops, the trusted proxy appended the client
 * address that many entries from the right of X-Forwarded-For; entries further left are
 * client-controlled and must be ignored. Falls back to the socket address when absent.
 */
export function clientIp(c: Context, trustProxy: number): string {
  if (trustProxy > 0) {
    const hops = c.req
      .header("x-forwarded-for")
      ?.split(",")
      .map((part) => part.trim())
      .filter(Boolean);
    if (hops && hops.length >= trustProxy) {
      const forwarded = hops[hops.length - trustProxy];
      if (forwarded) return canonicalIp(forwarded);
    }
  }
  try {
    return canonicalIp(getConnInfo(c).remote.address ?? "");
  } catch {
    // Requests made through app.request() have no socket.
    return UNKNOWN_IP;
  }
}
