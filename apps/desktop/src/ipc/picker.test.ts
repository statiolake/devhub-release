/*
 * What the picker's document asks for is checked where it is declared
 * (`picker.ts`): what is not that is refused before main reads it.
 */

import { describe, expect, it } from "vitest";
import { PICKER_CALLS } from "./picker.js";

describe("going on with a session of another worktree", () => {
	const { heard } = PICKER_CALLS.resumeSessionElsewhere;
	const request = (session: string) => ({
		place: { kind: "local", path: "/work/app" },
		profileId: "codex",
		session: {
			id: session,
			worktree: { path: "/work/app-2", present: true },
		},
	});

	it("is heard for a session's id", () => {
		expect(heard([request("session-1")])).toEqual([request("session-1")]);
	});

	it("is refused for one that leads out of its folder or reads as an option", () => {
		for (const wrong of ["../elsewhere", "a/b", "--resume", ""])
			expect(() => heard([request(wrong)])).toThrow("nothing was done");
	});
});
