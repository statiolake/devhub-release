import { readFileSync, statSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
	captureCpuProfile,
	CpuProfileBusy,
	cpuProfileName,
} from "./cpuProfile.js";
import { makeTempDir } from "../../model/temp.testKit.js";

describe("main's CPU profile on request", () => {
	it("writes a .cpuprofile into the folder and says where, one at a time", async () => {
		const dir = makeTempDir("devhub-cpu-");
		let spin = 0;
		const first = captureCpuProfile(dir, 1, async () => {
			const until = Date.now() + 50;
			while (Date.now() < until) spin += 1;
		});
		await expect(captureCpuProfile(dir, 1)).rejects.toBeInstanceOf(
			CpuProfileBusy,
		);
		const result = await first;
		expect(spin).toBeGreaterThan(0);
		expect(result.path.startsWith(dir)).toBe(true);
		expect(result.path.endsWith(".cpuprofile")).toBe(true);
		// A folder others read (`/tmp`) can be asked for.
		expect(statSync(result.path).mode & 0o777).toBe(0o600);
		const profile = JSON.parse(readFileSync(result.path, "utf8")) as {
			nodes: unknown[];
		};
		expect(profile.nodes.length).toBeGreaterThan(0);
		// The next may start once it is written.
		await captureCpuProfile(dir, 1, () => Promise.resolve());
	});

	it("bounds the time and names the file by when it was taken", async () => {
		const dir = makeTempDir("devhub-cpu-");
		let waited = 0;
		const result = await captureCpuProfile(dir, 10_000, (ms) => {
			waited = ms;
			return Promise.resolve();
		});
		expect(result.seconds).toBe(120);
		expect(waited).toBe(120_000);
		expect(cpuProfileName(new Date(Date.UTC(2026, 0, 2, 3, 4, 5)))).toBe(
			"devhub-main-2026-01-02T03-04-05-000Z.cpuprofile",
		);
	});
});
