/**
 * The addresses the page for a phone is served on (`docs/web-ui.md`): this
 * machine's loopback and its Tailscale addresses, never the other networks
 * it is on; or, when `[web] host` names one, that address alone.
 */

import { isIP } from "node:net";
import type { networkInterfaces } from "node:os";
import type { WebConfig } from "../../model/configTables/web.js";
import { isTailscaleAddress } from "../../model/webHost.js";
import { LOOPBACK } from "../loopback.js";

/**
 * What to listen on now, in the order a phone's address is chosen from: the
 * loopback (`::1` only where the machine has it), then the Tailscale
 * addresses, IPv4 before IPv6.
 */
export function webAddresses(
	config: Pick<WebConfig, "host">,
	interfaces: ReturnType<typeof networkInterfaces>,
): string[] {
	if (config.host !== undefined) return [config.host];
	const own = Object.values(interfaces).flatMap((each) =>
		(each ?? []).map((one) => one.address),
	);
	const tailscale = own.filter(isTailscaleAddress);
	return [
		...new Set([
			LOOPBACK,
			...own.filter((address) => address === "::1"),
			...tailscale.filter((address) => isIP(address) === 4),
			...tailscale.filter((address) => isIP(address) === 6),
		]),
	];
}

/** `address:port`, an IPv6 address in brackets, as an address bar takes it. */
export function withPort(address: string, port: number): string {
	return `${address.includes(":") ? `[${address}]` : address}:${String(port)}`;
}
