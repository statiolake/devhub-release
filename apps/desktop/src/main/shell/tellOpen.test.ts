/**
 * `workspace open --worktree` and `agent new --branch` on an SSH Workspace:
 * git runs on the host, through that host's git (project-items#131).
 */

import { describe, expect, it } from "vitest";
import type { WorkspacePlaceWire } from "../../ipc/contract.js";
import type { ExecRequest, ExecResult, Runtime } from "../runtime/runtime.js";
import type { GitCommand } from "./git.js";
import { checkoutAt, placeOn, placeToOpen } from "./tellOpen.js";

/** The host's git, refusing everything, keeping what it was asked. */
function hostGit(): {
	readonly gitAt: (place: WorkspacePlaceWire) => Promise<GitCommand>;
	readonly places: WorkspacePlaceWire[];
	readonly seen: ExecRequest[];
} {
	const places: WorkspacePlaceWire[] = [];
	const seen: ExecRequest[] = [];
	const runtime = {
		id: "ssh:build-host",
		where: " on build-host",
		environment: () => Promise.resolve({ HOME: "/home/u" }),
		exec: (request: ExecRequest): Promise<ExecResult> => {
			seen.push(request);
			return Promise.resolve({
				code: 128,
				signal: null,
				stdout: Buffer.from(""),
				stderr: Buffer.from("fatal: stopped here by the test\n"),
			});
		},
	} as unknown as Runtime;
	return {
		places,
		seen,
		gitAt: (place) => {
			places.push(place);
			return Promise.resolve({ runtime, git: "/usr/bin/git" });
		},
	};
}

describe("the place a workspace open opens", () => {
	it("is on the host for an SSH machine, and on this machine otherwise", () => {
		expect(placeOn("/srv/app", "ssh:build-host")).toEqual({
			kind: "ssh",
			host: "build-host",
			path: "/srv/app",
		});
		expect(placeOn("/src/app", "local")).toEqual({
			kind: "local",
			path: "/src/app",
		});
	});

	it("runs the worktree's git on the host, in the clone there", async () => {
		const { gitAt, places, seen } = hostGit();
		await expect(
			placeToOpen(
				"/home/u/src/app",
				"ssh:build-host",
				"investigate",
				"app_investigate",
				gitAt,
			),
		).rejects.toThrow(
			/ssh:build-host: \/usr\/bin\/git .* in \/home\/u\/src\/app/u,
		);
		expect(places).toEqual([
			{ kind: "ssh", host: "build-host", path: "/home/u/src/app" },
		]);
		expect(seen.length).toBeGreaterThan(0);
		expect(seen[0]!.argv[0]).toBe("/usr/bin/git");
		expect(seen[0]!.cwd).toBe("/home/u/src/app");
	});

	it("asks no git without --worktree", async () => {
		const { gitAt, places } = hostGit();
		expect(
			await placeToOpen(
				"/srv/app",
				"ssh:build-host",
				undefined,
				undefined,
				gitAt,
			),
		).toEqual({ kind: "ssh", host: "build-host", path: "/srv/app" });
		expect(places).toEqual([]);
	});
});

describe("whether a folder is a clone's main checkout", () => {
	it("could not tell, with the reason, when the machine's git cannot be resolved", async () => {
		expect(
			await checkoutAt("/srv/app", () =>
				Promise.reject(new Error("build-host did not answer in 30s")),
			),
		).toEqual({
			kind: "unknown",
			reason: expect.stringContaining(
				"build-host did not answer in 30s",
			) as unknown as string,
		});
	});
});
