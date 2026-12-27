/**
 * Whether a host is reached without the outbound proxy, as `NO_PROXY` says it:
 * names (each with all under it), addresses and ranges, with or without a
 * port, and `*` for everything.
 */
import net from "node:net";

const inRange = (host: string, base: string, bits: string) => {
  const kind = net.isIP(base);
  if (!kind || net.isIP(host) !== kind || !/^\d+$/.test(bits)) return false;
  if (Number(bits) > (kind === 4 ? 32 : 128)) return false;
  const family = kind === 4 ? "ipv4" : "ipv6";
  const range = new net.BlockList();
  range.addSubnet(base, Number(bits), family);
  return range.check(host, family);
};

export function goesDirect(
  hostname: string,
  port: number,
  noProxy: string | null | undefined,
): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, "");
  return (noProxy ?? "").split(/[\s,]+/).some((entry) => {
    const all = entry.toLowerCase();
    // One colon is a port; an IPv6 address has more, and brackets when it has one.
    const [, inside, plain, at] =
      /^(?:\[(.*)\]|([^:]*|.*:.*:.*))(?::(\d+))?$/.exec(all) ?? [];
    const name = inside ?? plain;
    if (!name || (at && Number(at) !== port)) return false;
    if (name === "*" || name === host) return true;
    const [base, bits] = name.split("/");
    if (bits !== undefined) return inRange(host, base!, bits);
    return !net.isIP(host) && host.endsWith(`.${name.replace(/^\*?\./, "")}`);
  });
}
