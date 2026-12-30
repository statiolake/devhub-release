import { describe, expect, it } from "vitest";
import { DocumentGuard } from "./documentGuard.js";
import { pageSnapshot } from "./pageHands.js";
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

	it("says it when only the first links' addresses are in it", async () => {
		const said = async (count: number) => {
			const ids = Array.from({ length: count }, (_, at) => at + 1);
			const nodes = [
				{
					nodeId: "0",
					role: { value: "RootWebArea" },
					childIds: ids.map(String),
				},
				...ids.map((id) => ({
					nodeId: String(id),
					role: { value: "link" },
					backendDOMNodeId: id,
				})),
			];
			const answers: Record<string, unknown> = {
				"Accessibility.getFullAXTree": { nodes },
				"DOM.resolveNode": { object: { objectId: "1.1.1" } },
				"Runtime.callFunctionOn": { result: { value: "/help" } },
			};
			const drawn = await pageSnapshot(
				{
					send: (method) => Promise.resolve(answers[method] ?? {}),
					close: () => undefined,
				},
				new DocumentGuard(),
			);
			return {
				addresses: drawn.match(/\/url: \/help/gu)!.length,
				last: drawn.split("\n").at(-1),
			};
		};
		expect(await said(200)).toEqual({
			addresses: 200,
			last: "  - /url: /help",
		});
		expect(await said(201)).toEqual({
			addresses: 200,
			last: expect.stringMatching(
				/^# DevHub: .*リンクは 201 個.*初めの 200 個/u,
			),
		});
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
