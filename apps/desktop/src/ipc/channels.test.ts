/**
 * Every channel between main and a page is a member's of a declared family
 * (`calls.ts`, `docs/window-and-pages.md`): nobody spells one. What is in no
 * family is named here, each with why. A phone's page and what answers it,
 * which no `ipc` joins, spell none by a name of its own either.
 */

import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { isTestSupport } from "../model/testSupport.testKit.js";
import { PHONE_CALLS } from "./phone.js";

const PORT =
	"it carries a port, which crosses beside its message and which a push does not hand on";

/** The constants that spell a channel's words, and are no family's. */
const IN_NO_FAMILY: Readonly<Record<string, string>> = {
	CONVERSATION_PORT_CHANNEL: PORT,
	EXTENSION_HOST_PORT_CHANNEL: PORT,
	TERMINAL_PORT_CHANNEL: PORT,
	EXTENSION_HOST_PORT_MESSAGE:
		"it is no channel: what the preload posts into the page's own world with the port",
	DOCUMENT_BATCH_CHANNEL:
		"it is the envelope of all main says to the document in one turn: the preload opens it, and no page hears it",
	SANDBOXED_PAGE_POST: PORT,
};

/** A channel's words. A `devhub:` link's are not: it has a `/`. */
const CHANNEL = /^devhub:[\w-]+(?::[\w-]+)*$/u;

/** What sends on a channel, and who it is asked of: a page, by any name main has for one. */
const SENDS: ReadonlySet<string> = new Set([
	"postMessage",
	"send",
	"sendToFrame",
]);
const PAGE = /(?:contents|overlay|page|sender)$/iu;

/** Electron's IPC, and main's doors to it: whatever is asked of these is by a channel. */
const IPC = /ipc(?:Main|Renderer)?(?:\(\))?$/iu;

/** Where a phone's page is, and what answers it. */
const PHONES = /^(?:web|main[\\/]web)[\\/]/u;

/** What a phone may ask, each by its member's name alone. */
const ASKED: ReadonlySet<string> = new Set(
	[...PHONE_CALLS.keys()].map((channel) => channel.split(":").at(-1)!),
);

/**
 * A request of a phone's in words of its own, with or without words before
 * it. A type names what a declaration has already, and the `type` of a
 * message to the engine is another wire's.
 */
function asks(node: ts.StringLiteralLike): boolean {
	const { parent } = node;
	return (
		ASKED.has(node.text.split(/[.:]/u).at(-1)!) &&
		!ts.isLiteralTypeNode(parent) &&
		!(ts.isPropertyAssignment(parent) && parent.name.getText() === "type")
	);
}

/**
 * What a file has somewhere if it spells one (`spelled`): only such a file is
 * parsed, as parsing them all takes seconds.
 */
const MAY_SPELL =
	/["'`]devhub:|ipc(?:Main|Renderer)?(?:\(\))?\s*[!?]?\.\s*\w+\s*[<(]|(?:contents|overlay|page|sender)\s*[!?]?\.\s*(?:postMessage|send)/iu;

/** The channels a file spells out, by their line. */
function spelled(path: string, text: string): string[] {
	if (!PHONES.test(path) && !MAY_SPELL.test(text)) return [];
	const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
	const found = new Set<ts.Node>();
	const visit = (node: ts.Node): void => {
		if (ts.isStringLiteralLike(node) && CHANNEL.test(node.text)) {
			const { parent } = node;
			const named =
				ts.isVariableDeclaration(parent) &&
				ts.isIdentifier(parent.name) &&
				Object.hasOwn(IN_NO_FAMILY, parent.name.text);
			if (!named) found.add(node);
		}
		if (PHONES.test(path) && ts.isStringLiteralLike(node) && asks(node))
			found.add(node);
		// One put together, which only a family's declaration does.
		if (
			ts.isTemplateExpression(node) &&
			/^devhub:(?:[\w-]+:)*$/u.test(node.head.text)
		)
			found.add(node);
		// One in other words, where it is used.
		if (
			ts.isCallExpression(node) &&
			ts.isPropertyAccessExpression(node.expression)
		) {
			const asked = node.expression.expression.getText(file);
			const [first] = node.arguments;
			if (
				first !== undefined &&
				ts.isStringLiteralLike(first) &&
				(IPC.test(asked) ||
					(PAGE.test(asked) && SENDS.has(node.expression.name.text)))
			)
				found.add(first);
		}
		ts.forEachChild(node, visit);
	};
	visit(file);
	return [...found].map(
		(node) =>
			`${path}:${String(file.getLineAndCharacterOfPosition(node.getStart(file)).line + 1)} ${node.getText(file)}`,
	);
}

const root = fileURLToPath(new URL("..", import.meta.url));
/** What reaches Electron's IPC, on both sides of it, and the phone's page. */
const files = ["ipc", "main", "preload", "sandboxedPage", "web"]
	.flatMap(function sources(directory: string): string[] {
		return readdirSync(join(root, directory)).flatMap((name) => {
			const path = join(directory, name);
			if (statSync(join(root, path)).isDirectory()) return sources(path);
			return /\.(c|m)?tsx?$/u.test(name) && !isTestSupport(name) ? [path] : [];
		});
	})
	.map((path) => ({ path, text: readFileSync(join(root, path), "utf8") }));

describe("a channel between main and a page", () => {
	it("is put together from its family and its member, and spelled nowhere", () => {
		expect(files.flatMap(({ path, text }) => spelled(path, text))).toEqual([
			expect.stringMatching(
				/^ipc\/calls\.ts:\d+ `devhub:\$\{name\}:\$\{member\}`$/u,
			),
		]);
	});

	it("is in no family only for a reason given here", () => {
		const all = files.map(({ text }) => text).join("\n");
		expect(
			Object.keys(IN_NO_FAMILY).filter(
				(name) =>
					!new RegExp(`export const ${name} =\\s*"devhub:`, "u").test(all),
			),
		).toEqual([]);
	});

	it("is found however it is spelled: a table, a constant, in other words", () => {
		expect(
			[
				'const CHANNELS = { dispatch: "devhub:dispatch" };',
				'export const ASK_CHANNEL = "devhub:asks:ask";',
				"const all = `devhub:asks:${name}`;",
				'contents.send("tell", words);',
				'ipcRenderer.on("tell", heard);',
				'pageIpc().handle("ask", answer);',
			].filter((text) => spelled("x.ts", text).length !== 1),
		).toEqual([]);
		expect(
			[
				"contents.send(PAGE_CALLS.onTheme.channel, palette);",
				'const link = "devhub:task/12"; const other = `devhub:agent/${id}`;',
				'contents.on("destroyed", gone); driver.send("DOM.focus", node);',
				'export const TERMINAL_PORT_CHANNEL = "devhub:terminal:port";',
				'// contents.send("tell")',
			].filter((text) => spelled("x.ts", text).length !== 0),
		).toEqual([]);
	});

	it("is found where a phone's page asks, or is answered, in words of its own", () => {
		const asked = [
			'transport.call("runCommandLine", [line]);',
			'ask(wanted, "conversation.attach", [agentId]);',
			'const body = { id, call: "streamAlive" };',
			'const READS = new Set(["devhubLinkText"]);',
			'if (call === "dispatch") return dispatch(args);',
		];
		for (const path of ["web/x.ts", "main/web/x.ts"])
			expect(asked.filter((text) => spelled(path, text).length !== 1)).toEqual(
				[],
			);
		expect(asked.flatMap((text) => spelled("shell/x.ts", text))).toEqual([]);
		expect(
			[
				"transport.call(PHONE_STREAM_CALLS.attach, [agentId]);",
				'const part: Pick<ConversationApi, "attach" | "detach"> = own;',
				'port.postMessage({ type: "attach", agentId });',
			].filter((text) => spelled("web/x.ts", text).length !== 0),
		).toEqual([]);
	});
});
