/** The page as text: Playwright's aria snapshot, and the refs it names elements by. */

import { nodeOfRef, refOf } from "../../model/pageRef.js";
import { Refusal } from "../../model/refusal.js";

interface AxValue {
	readonly value?: unknown;
}
/** A value of the tree that is text; none for one that is not. */
export function axText(held: AxValue | undefined): string | undefined {
	return typeof held?.value === "string" ? held.value : undefined;
}

export interface AxNode {
	readonly nodeId: string;
	readonly ignored?: boolean;
	readonly role?: AxValue;
	readonly name?: AxValue;
	readonly value?: AxValue;
	readonly properties?: readonly {
		readonly name: string;
		readonly value: AxValue;
	}[];
	readonly childIds?: readonly string[];
	readonly backendDOMNodeId?: number;
}

/** Roles that are structure only: not a line, their children are. */
const FLATTENED = new Set([
	"none",
	"presentation",
	"InlineTextBox",
	"LineBreak",
	"RootWebArea",
	"WebArea",
]);
/** Properties a line says, Playwright's way: `[checked]`, `[level=1]`. */
const SAID = [
	"checked",
	"disabled",
	"expanded",
	"level",
	"pressed",
	"selected",
];

/**
 * The accessibility tree as Playwright's aria snapshot: one `- role "name"`
 * line per node that means something, `[ref=eN]` on each with a DOM node, a
 * value after a colon, text as `- text: …`, children indented under a line
 * that ends in a colon. `url` gives a link its `- /url:` line.
 */
export function formatSnapshot(
	nodes: readonly AxNode[],
	links: ReadonlyMap<number, string> = new Map(),
): string {
	const byId = new Map(nodes.map((node) => [node.nodeId, node]));
	const out: string[] = [];
	const quote = (text: string) => JSON.stringify(text);
	const walk = (node: AxNode, depth: number): void => {
		const role = axText(node.role) ?? "";
		const name = axText(node.name)?.trim() ?? "";
		const children = (node.childIds ?? [])
			.map((id) => byId.get(id))
			.filter((child): child is AxNode => child !== undefined);
		if (node.ignored === true || FLATTENED.has(role)) {
			for (const child of children) walk(child, depth);
			return;
		}
		const indent = "  ".repeat(depth);
		if (role === "StaticText") {
			if (name.length > 0) out.push(`${indent}- text: ${quote(name)}`);
			return;
		}
		// A container with no name and one child is only its child.
		if (role === "generic" && name.length === 0 && children.length <= 1) {
			for (const child of children) walk(child, depth);
			return;
		}
		const props = SAID.flatMap((key) => {
			const found = node.properties?.find((one) => one.name === key);
			const value = found?.value.value;
			if (value === undefined || value === false || value === "false")
				return [];
			return value === true || value === "true"
				? [`[${key}]`]
				: [`[${key}=${String(value)}]`];
		});
		const ref =
			node.backendDOMNodeId === undefined
				? ""
				: ` [ref=${refOf(node.backendDOMNodeId)}]`;
		const value = valueOf(node);
		const url =
			node.backendDOMNodeId === undefined
				? undefined
				: links.get(node.backendDOMNodeId);
		// A node whose only child is its own name as text says it once.
		const kids = children.filter(
			(child) =>
				!(
					child.role?.value === "StaticText" &&
					axText(child.name)?.trim() === name
				),
		);
		const head = `${indent}- ${role}${name.length > 0 ? ` ${quote(name)}` : ""}${props.length > 0 ? ` ${props.join(" ")}` : ""}${ref}`;
		const hasBody = kids.length > 0 || url !== undefined;
		out.push(
			value !== undefined && !hasBody
				? `${head}: ${quote(value)}`
				: hasBody
					? `${head}:`
					: head,
		);
		if (url !== undefined) out.push(`${indent}  - /url: ${url}`);
		for (const child of kids) walk(child, depth + 1);
	};
	const root = nodes[0];
	if (root !== undefined) walk(root, 0);
	return out.join("\n");
}

/** What a line says in place of a field's value (`withoutValues`). */
const HELD_VALUE = "(ページが変わるまで伏せています)";
const TEXT_FIELDS = new Set(["textbox", "searchbox", "spinbutton"]);

/**
 * The tree with no field's value: of every field, since one value may lie in
 * several (a code in a box a digit), and one too short to be masked reads as
 * it is.
 */
export function withoutValues(nodes: readonly AxNode[]): readonly AxNode[] {
	return nodes.map((node) => {
		const editable = node.properties?.some(
			(one) => one.name === "editable" && one.value.value !== "",
		);
		const held =
			valueOf(node) === undefined
				? node
				: { ...node, value: { value: HELD_VALUE } };
		// A field's text is its children's too.
		return editable === true || TEXT_FIELDS.has(String(node.role?.value))
			? { ...held, childIds: [] }
			: held;
	});
}

/** A ref's node id (`nodeOfRef`), or a refusal. */
export function refNode(ref: string): number {
	const node = nodeOfRef(ref);
	if (node === undefined)
		throw new Refusal(
			`${ref} は ref ではありません。ref は 'devhub --tell browser snapshot' で得る e123 のような形です。`,
		);
	return node;
}

/** What a field holds, as text; none where it is empty. */
function valueOf(node: AxNode): string | undefined {
	const held = String(node.value?.value ?? "");
	return held === "" ? undefined : held;
}
