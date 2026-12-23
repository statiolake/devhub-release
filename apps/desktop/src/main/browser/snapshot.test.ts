/** The snapshot's format. */

import { describe, expect, it } from "vitest";
import { formatSnapshot, type AxNode } from "./snapshot.js";

describe("the snapshot", () => {
	const node = (
		nodeId: string,
		role: string,
		name: string,
		childIds: string[] = [],
		extra: Partial<AxNode> = {},
	): AxNode => ({
		nodeId,
		role: { value: role },
		name: { value: name },
		childIds,
		...extra,
	});

	it("is Playwright's aria snapshot, a ref on each element", () => {
		const nodes: AxNode[] = [
			node("1", "RootWebArea", "Sign in", ["2", "3", "6"]),
			node("2", "heading", "Sign in", ["2t"], {
				backendDOMNodeId: 12,
				properties: [{ name: "level", value: { value: 1 } }],
			}),
			node("2t", "StaticText", "Sign in"),
			node("3", "generic", "", ["4", "5"], { backendDOMNodeId: 13 }),
			node("4", "textbox", "User", [], {
				backendDOMNodeId: 14,
				value: { value: "alice" },
			}),
			node("5", "button", "Sign in", ["5t"], {
				backendDOMNodeId: 15,
				properties: [{ name: "disabled", value: { value: true } }],
			}),
			node("5t", "StaticText", "Sign in"),
			node("6", "link", "Help", [], { backendDOMNodeId: 16 }),
		];
		expect(formatSnapshot(nodes, new Map([[16, "/help"]]))).toBe(
			[
				'- heading "Sign in" [level=1] [ref=e12]',
				"- generic [ref=e13]:",
				'  - textbox "User" [ref=e14]: "alice"',
				'  - button "Sign in" [disabled] [ref=e15]',
				'- link "Help" [ref=e16]:',
				"  - /url: /help",
			].join("\n"),
		);
	});

	it("leaves out what is ignored and structure with nothing of its own", () => {
		const nodes: AxNode[] = [
			node("1", "RootWebArea", "", ["2", "3"]),
			node("2", "generic", "", ["4"]),
			node("3", "none", "", [], { ignored: true }),
			node("4", "StaticText", "Welcome alice"),
		];
		expect(formatSnapshot(nodes)).toBe('- text: "Welcome alice"');
	});
});
