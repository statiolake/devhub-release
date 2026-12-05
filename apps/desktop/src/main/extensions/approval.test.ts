import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	parseManifest,
	type ExtensionManifest,
} from "../../ipc/extensionManifest.js";
import {
	approvalQuestion,
	approvedFor,
	ExtensionApproval,
} from "./approval.js";
import { ExtensionLock } from "./lock.js";

function manifest(uiCapabilities: readonly string[]): ExtensionManifest {
	const parsed = parseManifest(
		JSON.stringify({
			name: "sample",
			title: "Sample",
			version: "1.0.0",
			apiVersion: 2,
			activation: ["startup"],
			parts: {
				ui: {
					main: "dist/ui.js",
					capabilities: uiCapabilities,
					servers: [{ id: "s", command: ["srv"], languages: ["rust"] }],
				},
				machine: {
					main: "dist/machine.js",
					node: { exec: ["git"], fs: { read: ["${root}"] } },
					capabilities: ["clipboard.read"],
				},
			},
		}),
	);
	if (!parsed.ok) throw new Error(JSON.stringify(parsed.problems));
	return parsed.manifest;
}

let scratch: string;
beforeEach(() => {
	scratch = mkdtempSync(join(tmpdir(), "devhub-approval-"));
});
afterEach(() => rmSync(scratch, { recursive: true, force: true }));

describe("the approval", () => {
	it("lists each part's role, flags and capabilities, remote host-sensitive ones marked", () => {
		const question = approvalQuestion("me/s", "v1", manifest(["ui.read"]));
		expect(question.question).toContain(
			"ui: ui.read; host.exec; starts the server srv",
		);
		expect(question.question).toContain(
			"machine: clipboard.read (not on remote hosts unless granted); reads ${root}; runs git",
		);
		expect(question.rows.map((row) => row.label)).toEqual([
			"Allow",
			"Don't allow",
		]);
	});

	it("asks once per version, records the effective capabilities, and asks again for more", async () => {
		const lock = new ExtensionLock(join(scratch, "lock.json"));
		lock.record({
			repository: "me/s",
			tag: "v1",
			sha256: "a".repeat(64),
			installedAt: "now",
		});
		let asked = 0;
		const approval = new ExtensionApproval({
			lock: () => lock,
			ask: async () => {
				asked += 1;
				await new Promise((resolve) => setTimeout(resolve, 5));
				return 0;
			},
		});
		const first = manifest(["ui.read"]);
		const [a, b] = await Promise.all([
			approval.approve("me/s", "v1", first),
			approval.approve("me/s", "v1", first),
		]);
		expect(asked).toBe(1);
		expect(a).toEqual({
			ui: ["ui.read", "host.exec"],
			machine: ["clipboard.read"],
		});
		expect(b).toBe(a);
		expect(
			new ExtensionLock(join(scratch, "lock.json")).get("me/s")?.approved,
		).toEqual(a);
		await approval.approve("me/s", "v1", first);
		expect(asked).toBe(1);
		// The same version asking for more is asked again.
		expect(
			approvedFor(lock.get("me/s"), manifest(["ui.read", "clipboard.write"])),
		).toBeNull();
		await approval.approve(
			"me/s",
			"v1",
			manifest(["ui.read", "clipboard.write"]),
		);
		expect(asked).toBe(2);
	});

	it("refuses when the person does not allow it, and records nothing", async () => {
		const lock = new ExtensionLock(join(scratch, "lock.json"));
		lock.record({
			repository: "me/s",
			tag: "v1",
			sha256: "a".repeat(64),
			installedAt: "now",
		});
		const approval = new ExtensionApproval({
			lock: () => lock,
			ask: () => Promise.resolve(-1),
		});
		await expect(approval.approve("me/s", "v1", manifest([]))).rejects.toThrow(
			/was not allowed to run/u,
		);
		expect(lock.get("me/s")?.approved).toBeUndefined();
	});
});
