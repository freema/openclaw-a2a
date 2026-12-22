// Webhook URL safety validation — mitigates SSRF via attacker-supplied push URLs.
//
// By default, http(s) only and loopback/private/link-local/metadata addresses are
// rejected. Operators can instead set an explicit allowlist (A2A_PUSH_ALLOWED_HOSTS)
// to permit specific internal hosts. Note: hostnames that are not IP literals are
// allowed and resolved at delivery time — DNS-rebinding is not fully mitigated; run
// with an egress firewall for hard guarantees.

import { isIP } from 'node:net';
import { A2AError, A2A_ERROR_CODES } from './errors.js';

export function assertSafeWebhookUrl(rawUrl: string, allowedHosts?: string[]): void {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new A2AError(A2A_ERROR_CODES.INVALID_PARAMS, `Invalid webhook url: "${rawUrl}"`);
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new A2AError(A2A_ERROR_CODES.INVALID_PARAMS, `Webhook url must use http(s): "${rawUrl}"`);
  }

  const host = normalizeHost(url.hostname);

  // Explicit operator allowlist takes precedence over the default block rules.
  if (allowedHosts && allowedHosts.length > 0) {
    if (!allowedHosts.map(normalizeHost).includes(host)) {
      throw new A2AError(
        A2A_ERROR_CODES.INVALID_PARAMS,
        `Webhook host "${host}" is not in A2A_PUSH_ALLOWED_HOSTS`
      );
    }
    return;
  }

  if (isBlockedHost(host)) {
    throw new A2AError(
      A2A_ERROR_CODES.INVALID_PARAMS,
      `Webhook host "${host}" is not allowed (loopback/private/link-local). ` +
        `Set A2A_PUSH_ALLOWED_HOSTS to permit specific internal hosts.`
    );
  }
}

/** Lower-case, strip IPv6 brackets and the trailing root dot ("localhost." === "localhost"). */
function normalizeHost(hostname: string): string {
  return hostname
    .toLowerCase()
    .replace(/^\[|\]$/g, '')
    .replace(/\.+$/, '');
}

function isBlockedHost(host: string): boolean {
  if (host === '' || host === 'localhost' || host.endsWith('.localhost')) return true;
  const kind = isIP(host);
  if (kind === 4) return isBlockedIPv4(host);
  if (kind === 6) return isBlockedIPv6(host);
  // Non-IP hostname — allowed (see DNS-rebinding caveat above).
  return false;
}

function isBlockedIPv4(ip: string): boolean {
  const p = ip.split('.').map(Number);
  if (p.length !== 4 || p.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
  const [a, b, c] = p;
  if (a === 0 || a === 127) return true; // current network / loopback
  if (a === 10) return true; // private
  if (a === 100 && b >= 64 && b <= 127) return true; // carrier-grade NAT (incl. cloud metadata)
  if (a === 172 && b >= 16 && b <= 31) return true; // private
  if (a === 192 && b === 168) return true; // private
  if (a === 192 && b === 0 && c === 0) return true; // IETF protocol assignments
  if (a === 198 && (b === 18 || b === 19)) return true; // benchmarking
  if (a === 169 && b === 254) return true; // link-local + cloud metadata
  if (a >= 224) return true; // multicast / reserved
  return false;
}

function isBlockedIPv6(ip: string): boolean {
  const groups = expandIPv6(ip);
  if (!groups) return true; // unparseable — fail closed
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups;
  const embedded = () => isBlockedIPv4(`${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`);

  if (groups.slice(0, 7).every((g) => g === 0)) return g7 <= 1 || embedded(); // :: / ::1 / ::a.b.c.d
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) return embedded(); // ::ffff:a.b.c.d
  if (g0 === 0x64 && g1 === 0xff9b) return embedded(); // NAT64
  if (g0 === 0x2002) return isBlockedIPv4(`${g1 >> 8}.${g1 & 0xff}.${g2 >> 8}.${g2 & 0xff}`); // 6to4
  if ((g0 & 0xffc0) === 0xfe80) return true; // link-local fe80::/10
  if ((g0 & 0xfe00) === 0xfc00) return true; // unique local fc00::/7
  if ((g0 & 0xff00) === 0xff00) return true; // multicast
  return false;
}

/** Expand an IPv6 literal (as produced by the URL parser) into its 8 groups. */
function expandIPv6(ip: string): number[] | null {
  let text = ip.split('%')[0];
  const v4 = text.match(/(\d+)\.(\d+)\.(\d+)\.(\d+)$/);
  if (v4) {
    const o = v4.slice(1).map(Number);
    if (o.some((n) => n > 255)) return null;
    const hi = ((o[0] << 8) | o[1]).toString(16);
    const lo = ((o[2] << 8) | o[3]).toString(16);
    text = text.slice(0, v4.index) + `${hi}:${lo}`;
  }
  const halves = text.split('::');
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(':') : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(':') : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 0) return null;
  const all = [...head, ...Array(halves.length === 2 ? missing : 0).fill('0'), ...tail];
  const groups = all.map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : NaN));
  return groups.length === 8 && groups.every((g) => !Number.isNaN(g)) ? groups : null;
}
