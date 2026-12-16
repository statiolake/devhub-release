import { describe, expect, it } from "vitest";
import { type TerminalAccess } from "../../model/terminalModes.js";
import { TerminalAccessStore } from "./terminalAccess.js";

function store(configured: TerminalAccess) {
	const changed: string[] = [];
	const access = new TerminalAccessStore({
		configured: () => configured,
		changed: (workspaceId) => changed.push(workspaceId),
	});
	return { access, changed };
}

describe("a Workspace's terminal access, switched from the command line", () => {
	it("goes Off, and on again at the configured access", () => {
		const { access, changed } = store("full");
		access.toggle("w1");
		expect(access.access("w1")).toBe("off");
		access.toggle("w1");
		expect(access.access("w1")).toBe("full");
		expect(access.access("w2")).toBe("full");
		expect(changed).toEqual(["w1", "w1"]);
	});

	it("comes on as Text only when the configured access is Off too", () => {
		const { access } = store("off");
		access.toggle("w1");
		expect(access.access("w1")).toBe("text");
	});

	it("takes the access chosen, saying so only when it changes", () => {
		const { access, changed } = store("text");
		access.set("w1", "text");
		access.set("w1", "full");
		expect(access.access("w1")).toBe("full");
		expect(changed).toEqual(["w1"]);
	});
});
