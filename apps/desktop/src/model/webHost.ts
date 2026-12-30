/**
 * The addresses the page for a phone may be served on (`docs/web-ui.md`, "What
 * it listens on").
 *
 * Whoever signs in to the page can run commands through the Agents, so no
 * setting opens it to a wider network. An address, never a name: what a name
 * stands for is another's to change.
 */

import { SETTINGS_FILE_NAME } from "./workspaceSettings.js";
import { RELOAD_LABEL } from "./pendingChange.js";

/** `undefined`: `address` is not one. */
function ipv4(address: string): readonly number[] | undefined {
  const parts = address.split(".");
  return parts.length === 4 &&
    parts.every((part) => /^(?:0|[1-9]\d{0,2})$/u.test(part) && +part <= 255)
    ? parts.map(Number)
    : undefined;
}

/** In its one canonical form; `undefined`: `address` is not one. */
function ipv6(address: string): string | undefined {
  if (!/^[\da-f:.]+$/iu.test(address)) return undefined;
  try {
    return new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return undefined;
  }
}

/** Whether `address` is an address and no name; IPv6 without its brackets. */
export function isAddress(address: string): boolean {
  return ipv4(address) !== undefined || ipv6(address) !== undefined;
}

/** The first number of its IPv4 range, and its one IPv6 address. */
const LOOPBACK = { ipv4: 127, ipv6: "::1" };

const LOOPBACK_RANGES = [`${String(LOOPBACK.ipv4)}.0.0.0/8`, LOOPBACK.ipv6];

export function isLoopback(address: string): boolean {
  return (
    ipv4(address)?.[0] === LOOPBACK.ipv4 || ipv6(address) === LOOPBACK.ipv6
  );
}

/** As an address is written alone: IPv6 without its brackets. */
export function withoutBrackets(hostname: string): string {
  return hostname.replace(/^\[|\]$/gu, "");
}

/**
 * Whether a URL's `hostname`, in lower case, is this machine by name:
 * `localhost`, or a name under it (`app.localhost`), which no name server is
 * asked about (RFC 6761).
 */
export function isLocalName(hostname: string): boolean {
  return /^(?:.*\.)?localhost\.?$/u.test(hostname);
}

/**
 * Whether a URL's `hostname` is this machine's loopback as a sign-in may
 * lead back to it: `localhost` itself, or an address of it.
 */
export function isLoopbackHost(hostname: string): boolean {
  return hostname === "localhost" || isLoopback(withoutBrackets(hostname));
}

/**
 * The IPv4 range: the addresses whose second number shares its first `bits`
 * with this one's.
 */
const TAILSCALE = {
  ipv4: { first: 100, second: 64, bits: 2 },
  ipv6: ["fd7a", "115c", "a1e0"],
};

export const TAILSCALE_RANGES = [
  `${String(TAILSCALE.ipv4.first)}.${String(TAILSCALE.ipv4.second)}.0.0/${String(8 + TAILSCALE.ipv4.bits)}`,
  `${TAILSCALE.ipv6.join(":")}::/${String(TAILSCALE.ipv6.length * 16)}`,
];

/** An interface's name says nothing, its address does. */
export function isTailscaleAddress(address: string): boolean {
  const [first, second = 0] = ipv4(address) ?? [];
  const range = TAILSCALE.ipv4;
  return (
    (first === range.first &&
      second >> (8 - range.bits) === range.second >> (8 - range.bits)) ||
    ipv6(address)?.startsWith(`${TAILSCALE.ipv6.join(":")}:`) === true
  );
}

/** MagicDNS; `hostname` in lower case. */
export function isTailscaleName(hostname: string): boolean {
  return hostname.endsWith(".ts.net");
}

export function isWebHost(value: string): boolean {
  return isLoopback(value) || isTailscaleAddress(value);
}

export const WEB_HOST_TAKES = `書けるのは、このマシンのループバックのアドレス（${LOOPBACK_RANGES.join(" か ")}）か、Tailscale のアドレス（${TAILSCALE_RANGES.join(" か ")}）だけ`;

export function webHostRefusal(value: unknown): string {
  const written =
    typeof value === "string" ? JSON.stringify(value) : "文字列ではない値";
  return `${SETTINGS_FILE_NAME} の [web] host に ${written} は使えません。${WEB_HOST_TAKES}です。サインインした人はエージェントを通じてコマンドを実行できるので、それより広いネットワークのアドレスと、ホスト名では公開しません。host の行がなければ、DevHub はこのマシンと Tailscale の両方で待ち受けます。host の行を消して保存し、DevHub の通知の「${RELOAD_LABEL}」を押してください。`;
}

/**
 * What the page listens on while `[web] host` is refused: never more than
 * the file asked for, which may have been one address of this machine.
 */
export const WEB_HOST_CLOSED = "127.0.0.1";
