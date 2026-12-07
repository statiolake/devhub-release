import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	parseManifest,
	type ExtensionManifest,
} from "../../ipc/extensionManifest.js";
import { approvedFor, asked, asks } from "./approval.js";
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
		expect(asks(manifest(["ui.read"]))).toEqual([
			{
				role: "ui",
				items: ["ui.read", "host.exec", "starts the server srv"],
			},
			{
				role: "machine",
				items: [
					"clipboard.read (not on remote hosts unless granted)",
					"reads ${root}",
					"runs git",
				],
			},
		]);
	});

	it("covers a version once recorded, and not one that asks for more", () => {
		const lock = new ExtensionLock(join(scratch, "lock.json"));
		lock.record({
			repository: "me/s",
			tag: "v1",
			sha256: "a".repeat(64),
			installedAt: "now",
		});
		const first = manifest(["ui.read"]);
		expect(approvedFor(lock.get("me/s"), first)).toBeNull();
		lock.recordApproval("me/s", asked(first));
		expect(approvedFor(lock.get("me/s"), first)).toEqual({
			ui: ["ui.read", "host.exec"],
			machine: ["clipboard.read"],
		});
		expect(
			new ExtensionLock(join(scratch, "lock.json")).get("me/s")?.approved,
		).toEqual(asked(first));
		// The same version asking for more is not covered.
		expect(
			approvedFor(lock.get("me/s"), manifest(["ui.read", "clipboard.write"])),
		).toBeNull();
	});
});
