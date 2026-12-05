import { describe, expect, it } from "vitest";
import { trustChain } from "./trustChain.js";

/** A follower whose passes the test ends by hand, each logged as it starts and ends. */
function follower(name: string, log: string[]) {
	const pending: { resolve: () => void; reject: (e: Error) => void }[] = [];
	return {
		pending,
		trustChanged: () => {
			log.push(`${name} start`);
			return new Promise<void>((resolve, reject) =>
				pending.push({
					resolve: () => {
						log.push(`${name} end`);
						resolve();
					},
					reject,
				}),
			);
		},
	};
}

describe("what follows a trust change", () => {
	it("reads the settings again after the hosts, even when the hosts fail, and says what failed", async () => {
		const log: string[] = [];
		const failed: string[] = [];
		const changed = trustChain({
			hosts: () => ({
				trustChanged: () => Promise.reject(new Error("a host is gone")),
			}),
			settings: () => ({
				trustChanged: () => {
					log.push("settings");
					return Promise.reject(new Error("no folder"));
				},
			}),
			failed: (line) => failed.push(line),
		});
		await changed();
		expect(log).toEqual(["settings"]);
		expect(failed).toEqual([
			"the extension hosts' servers were not judged again after the trust changed (each asks again at its spawn): a host is gone",
			"the Workspaces' settings were not read again after the trust changed: no folder",
		]);
	});

	it("reads the settings with no hosts yet", async () => {
		const log: string[] = [];
		await trustChain({
			hosts: () => undefined,
			settings: () => ({
				trustChanged: () => {
					log.push("settings");
					return Promise.resolve();
				},
			}),
			failed: () => undefined,
		})();
		expect(log).toEqual(["settings"]);
	});

	it("tells a change that comes while another is told after it, in turn (a grant, then its revoke)", async () => {
		const log: string[] = [];
		const hosts = follower("hosts", log);
		const settings = follower("settings", log);
		const changed = trustChain({
			hosts: () => hosts,
			settings: () => settings,
			failed: () => undefined,
		});
		const grant = changed();
		const revoke = changed();
		await expect.poll(() => hosts.pending.length).toBe(1);
		hosts.pending[0]!.resolve();
		await expect.poll(() => settings.pending.length).toBe(1);
		// The revoke has not started while the grant is told.
		expect(log).toEqual(["hosts start", "hosts end", "settings start"]);
		settings.pending[0]!.resolve();
		await grant;
		await expect.poll(() => hosts.pending.length).toBe(2);
		hosts.pending[1]!.resolve();
		await expect.poll(() => settings.pending.length).toBe(2);
		settings.pending[1]!.resolve();
		await revoke;
		expect(log).toEqual([
			"hosts start",
			"hosts end",
			"settings start",
			"settings end",
			"hosts start",
			"hosts end",
			"settings start",
			"settings end",
		]);
	});
});
