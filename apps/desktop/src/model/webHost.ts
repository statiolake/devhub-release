/**
 * The addresses the page for a phone may be served on (`docs/web-ui.md`,
 * "What it listens on"): this machine's loopback and Tailscale's. What
 * `[web] host` may name (`configTables/web.ts`) and what the server listens on without
 * one (`main/web/webAddresses.ts`) are both this.
 *
 * Whoever signs in to the page can run commands through the Agents, so no
 * setting opens it to a wider network. An address, never a name: what a name
 * stands for is another's to change.
 */

import { RELOAD_LABEL } from "./pendingChange.js";

/** An IPv4 address's four numbers; `undefined`: `address` is not one. */
function ipv4(address: string): readonly number[] | undefined {
  const parts = address.split(".");
  return parts.length === 4 &&
    parts.every((part) => /^(?:0|[1-9]\d{0,2})$/u.test(part) && +part <= 255)
    ? parts.map(Number)
    : undefined;
}

/** An IPv6 address in its one canonical form; `undefined`: `address` is not one. */
function ipv6(address: string): string | undefined {
  if (!/^[\da-f:.]+$/iu.test(address)) return undefined;
  try {
    return new URL(`http://[${address}]/`).hostname.slice(1, -1);
  } catch {
    return undefined;
  }
}

/** Whether `address` is this machine's loopback: 127.0.0.0/8 or ::1. */
export function isLoopback(address: string): boolean {
  return ipv4(address)?.[0] === 127 || ipv6(address) === "::1";
}

/** Whether a URL's `hostname` is this machine's loopback: its name, or an address of it. */
export function isLoopbackHost(hostname: string): boolean {
  return (
    hostname === "localhost" || isLoopback(hostname.replace(/^\[|\]$/gu, ""))
  );
}

/**
 * Whether `address` is one Tailscale gives a machine: of the carrier-grade
 * NAT range (100.64.0.0/10) or of Tailscale's own unique local prefix
 * (fd7a:115c:a1e0::/48). An interface's name says nothing (`utun4` on a
 * Mac), its address does.
 */
export function isTailscaleAddress(address: string): boolean {
  const [first, second = 0] = ipv4(address) ?? [];
  return (
    (first === 100 && second >= 64 && second <= 127) ||
    ipv6(address)?.startsWith("fd7a:115c:a1e0:") === true
  );
}

/** Whether `[web] host` may be `value`. */
export function isWebHost(value: string): boolean {
  return isLoopback(value) || isTailscaleAddress(value);
}

/** Why `[web] host` is not `value`, what it may be, and what to do. */
export function webHostRefusal(value: unknown): string {
  const written =
    typeof value === "string" ? JSON.stringify(value) : "文字列ではない値";
  return `settings.toml の [web] host に ${written} は使えません。書けるのは、このマシンのループバックのアドレス（127.0.0.1 か ::1）か、Tailscale のアドレス（100.64.0.0/10 か fd7a:115c:a1e0::/48）だけです。サインインした人はエージェントを通じてコマンドを実行できるので、それより広いネットワークのアドレスと、ホスト名では公開しません。host の行がなければ、DevHub はこのマシンと Tailscale の両方で待ち受けます。host の行を消して保存し、DevHub の通知の「${RELOAD_LABEL}」を押してください。`;
}

/**
 * What the page listens on while `[web] host` is refused: never more than
 * the file asked for, which may have been one address of this machine.
 */
export const WEB_HOST_CLOSED = "127.0.0.1";
