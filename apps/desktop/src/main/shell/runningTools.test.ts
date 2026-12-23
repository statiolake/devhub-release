import { describe, expect, it } from "vitest";
import type { ToolEntry, TranscriptEntry } from "../../model/conversation.js";
import { RunningTools } from "./runningTools.js";

const tool = (id: string, status: ToolEntry["status"] = "running") =>
	({ kind: "tool", id, status }) as ToolEntry;

describe("how long an Agent's running tools have run", () => {
	it("is counted from the reading that first found each running", () => {
		const tools = new RunningTools(() => new Set(["one"]));
		const bash = tool("bash");
		expect(tools.read("one", [bash], 1_000)(bash)).toBe(0);
		expect(tools.read("one", [bash], 61_000)(bash)).toBe(60_000);
	});

	it("goes on while another Agent's conversation is read in between", () => {
		const tools = new RunningTools(() => new Set(["one", "two"]));
		const [mine, theirs] = [tool("mine"), tool("theirs")];
		tools.read("one", [mine], 0);
		tools.read("two", [theirs], 10);
		expect(tools.read("one", [mine], 60_000)(mine)).toBe(60_000);
		expect(tools.read("two", [theirs], 60_010)(theirs)).toBe(60_000);
	});

	it("is not known of a tool that has ended, and starts again with its Agent", () => {
		const open = new Set(["one", "two"]);
		const tools = new RunningTools(() => open);
		const bash = tool("bash");
		tools.read("one", [bash] satisfies TranscriptEntry[], 0);
		const done = tool("bash", "succeeded");
		expect(tools.read("one", [done], 5)(done)).toBeUndefined();
		tools.read("one", [bash], 10);
		open.delete("one");
		tools.read("two", [], 20);
		expect(tools.read("one", [bash], 30)(bash)).toBe(0);
	});
});
