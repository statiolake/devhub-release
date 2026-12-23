import type { NetworkInterfaceInfo } from "node:os";
import { describe, expect, it } from "vitest";
import { webAddresses, withPort } from "./webAddresses.js";

function at(...addresses: string[]): NetworkInterfaceInfo[] {
	return addresses.map(
		(address) =>
			({
				address,
				family: address.includes(":") ? "IPv6" : "IPv4",
			}) as NetworkInterfaceInfo,
	);
}

const lo = at("127.0.0.1", "::1");
const lan = at("192.168.1.20", "fe80::1", "2001:db8::20", "fd00::20");

describe("the addresses the page for a phone is served on", () => {
	it("takes the loopback and Tailscale's, and no other network", () => {
		expect(
			webAddresses(
				{},
				{ utun4: at("fd7a:115c:a1e0::5", "100.100.1.2"), en0: lan, lo0: lo },
			),
		).toEqual(["127.0.0.1", "::1", "100.100.1.2", "fd7a:115c:a1e0::5"]);
	});

	it("takes the loopback alone without Tailscale", () => {
		expect(webAddresses({}, { lo: lo, eth0: lan })).toEqual([
			"127.0.0.1",
			"::1",
		]);
		expect(webAddresses({}, { lo: at("127.0.0.1") })).toEqual(["127.0.0.1"]);
	});

	it("takes the address `[web] host` names, and only it", () => {
		expect(
			webAddresses({ host: "127.0.0.1" }, { lo, tun: at("100.100.1.2") }),
		).toEqual(["127.0.0.1"]);
	});

	it("writes an IPv6 address in brackets", () => {
		expect(withPort("100.100.1.2", 8787)).toBe("100.100.1.2:8787");
		expect(withPort("fd7a:115c:a1e0::5", 8787)).toBe(
			"[fd7a:115c:a1e0::5]:8787",
		);
	});
});
