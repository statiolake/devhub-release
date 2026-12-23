/**
 * What `workspace open --worktree` and `agent new --branch` open: the place,
 * and the worktree asked for of the clone there. How that one is found or made
 * is `openedFolder.test.ts`'s.
 */

import { requestedOnMachine } from "../../model/location.js";
import { machineOfHost } from "../../model/machineId.js";
import { describe, expect, it } from "vitest";
import { checkoutAt, worktreeAsked } from "./tellOpen.js";

describe("the place a workspace open opens", () => {
	it("with a worktree is the branch's, started when it is nowhere yet, in the folder named", () => {
		const clone = requestedOnMachine(machineOfHost("build-host"), "/srv/app");
		expect(
			worktreeAsked(clone, "investigate", "app_investigate", false),
		).toEqual({
			clone: "/srv/app",
			work: { kind: "branch", create: true },
			branch: "investigate",
			folderName: "app_investigate",
		});
		const forIt = worktreeAsked(clone, "investigate", undefined, true);
		expect(forIt).not.toHaveProperty("folderName");
		expect(forIt.forOrchestrator).toBe(true);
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
