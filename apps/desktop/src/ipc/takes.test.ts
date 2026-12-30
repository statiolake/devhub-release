import { anEscalationId, aTaskId, aTroubleId } from "../model/ids.testKit.js";
import { linesSelected } from "../model/editorFileAt.js";
import { GROUP_CALLS } from "./group.js";
import { MODAL_CALLS } from "./modals.js";
import { PAGE_CALLS } from "./page.js";
import { PAGE_HOST_CALLS, PAGE_HOST_PAGE_CALLS } from "./pageHost.js";
import { PAGE_NOTICE_CALLS } from "./pageNotices.js";
import { PAGE_OVERLAY_CALLS } from "./pageOverlay.js";
import { TERMINAL_CALLS } from "./terminal.js";
import { readdirSync } from "node:fs";
import { PHONE_STATES } from "./phone.js";
import { describe, expect, it } from "vitest";
import { nothing } from "./calls.js";
import { AGENT_ACTION_CALLS } from "./agentActions.js";
import { CLIPBOARD_CALLS } from "./clipboard.js";
import { CONTEXT_MENU_CALLS } from "./contextMenu.js";
import { ESCALATION_EMBED_CALLS } from "./escalationEmbeds.js";
import { EXTENSION_CALLS } from "./extensions.js";
import { LINK_CALLS } from "./links.js";
import { ORCHESTRATOR_CALLS } from "./orchestrator.js";
import { SLIDE_CALLS } from "./slides.js";
import { WEB_PICTURE_CALLS } from "./webPicture.js";
import {
	flag,
	kinds,
	listOf,
	oneOf,
	optional,
	record,
	takes,
	text,
	upTo,
	whole,
} from "./takes.js";

const AGENT = "550e8400-e29b-41d4-a716-4466554400a0";
const WORKSPACE = "550e8400-e29b-41d4-a716-446655440000";
const PAGE = "550e8400-e29b-41d4-a716-4466554400c1";
const TASK = aTaskId(3);
const ESCALATION = anEscalationId(1);
const TROUBLE = aTroubleId(1);

describe("what main takes of what a page gave", () => {
	const heard = takes(
		["name", text],
		["what", record({ id: whole, note: optional(text) })],
		["on", optional(flag)],
	);

	it("is what each member names, in order", () => {
		expect(heard(["a", { id: 1, note: "n" }, true])).toEqual([
			"a",
			{ id: 1, note: "n" },
			true,
		]);
	});

	it("leaves out what was left out, and what nobody named", () => {
		const [, what, on] = heard(["a", { id: 1, more: "x" }, undefined, "extra"]);
		expect(what).toStrictEqual({ id: 1 });
		expect(on).toBeUndefined();
	});

	it("says which is wrong and what it should have been, and never what was given", () => {
		const secret = "hunter2";
		for (const [given, says] of [
			[[1], "name is not text"],
			[["a", secret], "what is not an object"],
			[["a", [secret]], "what is not an object"],
			[["a", null], "what is not an object"],
			[["a", { id: secret }], "what.id is not a whole number"],
			[["a", { id: 1, note: null }], "what.note is not text"],
			[["a", { id: 1 }, secret], "on is not true or false"],
		] as const) {
			let said = "";
			try {
				heard(given);
			} catch (error: unknown) {
				said = (error as Error).message;
			}
			expect(said).toContain(says);
			expect(said).not.toContain(secret);
		}
	});

	it("names the one of a list, and the kinds there are", () => {
		expect(() => listOf(whole)([1, "2"], "ids")).toThrow(/^ids\[1\] is not/u);
		const place = kinds("kind", { here: {}, there: { host: text } });
		expect(place({ kind: "there", host: "h", path: "/" }, "place")).toEqual({
			kind: "there",
			host: "h",
		});
		expect(() => place({ kind: "toString" }, "place")).toThrow(
			/^place\.kind is not one of here, there/u,
		);
		for (const nothing of [undefined, null, 3])
			expect(() => place(nothing, "place")).toThrow(/^place\.kind/u);
		expect(() => oneOf("a", "b")("c", "it")).toThrow(/one of a, b/u);
		expect(() => upTo(2)("abc", "it")).toThrow(/at most 2 characters/u);
	});
});

const MEMBERS: readonly (readonly [
	member: {
		readonly channel: string;
		readonly heard: (given: readonly unknown[]) => unknown;
	},
	taken: readonly (readonly unknown[])[],
	refused: readonly (readonly unknown[])[],
])[] = [
	[
		AGENT_ACTION_CALLS.runAgentAction,
		[[AGENT, "review"]],
		[["agent", "review"], [AGENT], [AGENT, ""]],
	],
	[
		GROUP_CALLS.groupAct,
		[
			[{ kind: "send", text: "" }],
			[{ kind: "rename", agentId: AGENT, handle: "a" }],
		],
		[
			[],
			[{ kind: "fork" }],
			[{ kind: "join", agentId: "a" }],
			[{ kind: "budget", budget: "3" }],
		],
	],
	[
		PAGE_HOST_CALLS.act,
		[
			[{ kind: "navigate", url: "https://example.com" }],
			[{ kind: "find-step", pageId: PAGE, delta: -1 }],
			[{ kind: "answer-prompt", id: "p", word: "allow" }],
			[{ kind: "comment-send", texts: [{ id: "a", text: "" }] }],
		],
		[
			[{ kind: "navigate" }],
			[{ kind: "find-step", pageId: PAGE, delta: 2 }],
			[{ kind: "comment-send", texts: {} }],
			[{ kind: "find", pageId: "a", query: "a" }],
		],
	],
	[
		PAGE_OVERLAY_CALLS.act,
		[[{ kind: "listening" }], [{ kind: "arrived", glide: 1 }]],
		[[{ kind: "arrived" }], [{ kind: "press" }], [null]],
	],
	[
		PAGE_HOST_PAGE_CALLS.askPage,
		[[{ title: "a", question: "", rows: [{ label: "b", refuses: true }] }]],
		[
			[{ title: "a", question: "", rows: [{ label: "b", refuses: false }] }],
			[{ title: "a", question: "" }],
			[{ title: "a", question: "", rows: [], input: {} }],
		],
	],
	[
		PAGE_NOTICE_CALLS.tellPageNotices,
		[
			[[]],
			[
				[
					{
						page: "p",
						key: "k",
						summary: "s",
						actions: [{ label: "a" }],
						closable: true,
					},
				],
			],
		],
		[
			[{}],
			[
				[
					{
						page: "p",
						key: "k",
						summary: "s",
						actions: [],
						closable: true,
						level: "warning",
					},
				],
			],
			[[{ page: "", key: "k", summary: "s", actions: [], closable: true }]],
			[[{ page: "p", key: "k", actions: [], closable: true }]],
		],
	],
	[
		PAGE_CALLS.raiseFailure,
		[
			[
				{
					actions: ["open_settings"],
					code: "operation_failed",
					detail: null,
					module: "app",
					runtimeVersion: "1",
					summary: "s",
					timestampMs: 1,
				},
			],
		],
		[
			[
				{
					actions: ["open_door"],
					code: "operation_failed",
					module: "app",
					runtimeVersion: "1",
					summary: "s",
					timestampMs: 1,
				},
			],
			[{ summary: "s" }],
			["s"],
		],
	],
	[
		MODAL_CALLS.openModal,
		[
			[{ kind: "tab-picker" }],
			[{ kind: "agent-rename", agentId: AGENT }],
			[
				{
					kind: "close-confirmation",
					confirmationId: AGENT,
					purpose: { kind: "agent_close", agentId: AGENT },
				},
			],
			[
				{
					kind: "close-confirmation",
					confirmationId: AGENT,
					purpose: {
						kind: "workspace_close",
						worktree: "keep",
						inspection: {
							workspaceId: AGENT,
							workspaceLabel: "app",
							agents: { kind: "busy", count: 2, each: ["a", "b"] },
							terminalProcesses: { kind: "clean" },
							unsavedEditors: { kind: "unsaved", tabs: ["a.ts"] },
							looseCommits: { kind: "unknown", diagnostic: "root_missing" },
							idle: { agents: 0, terminals: 1 },
						},
					},
				},
			],
		],
		[
			[{ kind: "agent-rename", agentId: "a" }],
			[{ kind: "close-confirmation", confirmationId: "c" }],
			// Main's own to put up: what it draws is main's.
			[{ kind: "quick-pick", title: "a", question: "b", rows: [] }],
			[{ kind: "trust-review", review: {} }],
		],
	],
	[
		TERMINAL_CALLS.attach,
		[
			[
				"c",
				{
					schemaVersion: 1,
					surfaceKey: `agent:${AGENT}`,
					targetGeneration: 0,
					cols: 80,
					rows: 24,
					pixelWidth: 0,
					pixelHeight: 0,
				},
			],
		],
		[["c", { surfaceKey: `agent:${AGENT}` }], ["", {}], ["c"]],
	],
	[CLIPBOARD_CALLS.writeClipboard, [[""], ["a"]], [[], [null], [{}]]],
	[
		CLIPBOARD_CALLS.writeClipboardImage,
		[[new Uint8Array(1)]],
		[["iVBOR"], [[1, 2]]],
	],
	[
		CLIPBOARD_CALLS.writeClipboardRich,
		[[{ text: "a", html: "<p>a</p>" }]],
		[["a"], [{ text: "a" }], [{ text: "a", html: 1 }]],
	],
	[
		CONTEXT_MENU_CALLS.showContextMenu,
		[
			[
				{
					items: [
						{
							id: "a",
							label: "A",
							separatorBefore: true,
							submenu: [{ id: "b", label: "B", enabled: false }],
						},
					],
					at: { x: 1.5, y: 2 },
				},
			],
		],
		[
			[{ items: [] }],
			[{ items: [{ id: "a" }], at: { x: 1, y: 2 } }],
			[
				{
					items: [{ id: "a", label: "A", submenu: [{ id: 1, label: "B" }] }],
					at: { x: 1, y: 2 },
				},
			],
			[{ items: [], at: { x: Number.NaN, y: 2 } }],
		],
	],
	[
		ESCALATION_EMBED_CALLS.resolveEscalationPaths,
		[
			[undefined, ["a.png"]],
			["~/work", []],
		],
		[
			["~/work", "a.png"],
			[undefined, [1]],
			[3, []],
		],
	],
	[
		EXTENSION_CALLS.press,
		[
			[
				[
					{
						repository: "acme/tool",
						press: { kind: "install", tag: "v1.0.0", newer: true },
					},
					{ repository: "acme/tool", press: { kind: "restart" } },
				],
			],
		],
		[
			["acme/tool"],
			[[{ repository: "acme/tool", press: { kind: "allow" } }]],
			[[{ repository: "acme/tool", press: { kind: "run", tag: "v1" } }]],
		],
	],
	[
		LINK_CALLS.openLink,
		[
			["https://example.com"],
			["https://example.com", { page: AGENT }, "system"],
			["https://example.com", { workspaceId: AGENT, agentId: AGENT }],
		],
		[
			[3],
			["https://example.com", {}],
			["https://example.com", { page: 3 }],
			["https://example.com", "w"],
			["https://example.com", null],
			["https://example.com", { url: "x" }],
			["https://example.com", undefined, "chrome"],
		],
	],
	[
		LINK_CALLS.openFileInBrowser,
		[["/a.html", "builtin"]],
		[["/a.html"], ["/a.html", "chrome"]],
	],
	[
		LINK_CALLS.openLinkedFile,
		[
			[WORKSPACE, "/a.ts"],
			[WORKSPACE, "/a.ts", { line: 1, column: 2 }],
			[WORKSPACE, "/a.ts", linesSelected(2, 2)],
		],
		[
			["w", "/a.ts"],
			[WORKSPACE, "a.ts"],
			[WORKSPACE, "/a.ts", "12"],
			[WORKSPACE, "/a.ts", { line: 0, column: 1 }],
			[WORKSPACE, "/a.ts", { line: 1.5, column: 1 }],
			[WORKSPACE, "/a.ts", linesSelected(5, 2)],
		],
	],
	[
		LINK_CALLS.devhubClosed,
		[[{ kind: "task", number: 3 }], [{ kind: "escalation", number: 3 }]],
		[
			[{ kind: "agent", number: 3 }],
			[{ kind: "task", number: "3" }],
			[{ kind: "task", number: 0 }],
		],
	],
	[
		LINK_CALLS.resolveItemKinds,
		[[[]], [[{ owner: "acme", repository: "tracker", number: 7 }]]],
		[
			["acme/tracker#7"],
			[[{ owner: "a/b", repository: "c", number: 1 }]],
			[[{ owner: "a", repository: "..", number: 1 }]],
			[[{ owner: "a", repository: "c", number: 0 }]],
			[[{ owner: "a", repository: "c", number: "1" }]],
			[[null]],
		],
	],
	[
		ORCHESTRATOR_CALLS.answerEscalation,
		[
			[ESCALATION, "yes"],
			[ESCALATION, "yes", "a", [{ name: "a.png", bytes: new Uint8Array(1) }]],
		],
		[
			["1", "yes"],
			[1, "yes"],
			[ESCALATION],
			[ESCALATION, "yes", 2],
			[ESCALATION, "yes", undefined, "a.png"],
			[ESCALATION, "yes", undefined, [{ name: "a.png", bytes: "iVBOR" }]],
		],
	],
	[
		ORCHESTRATOR_CALLS.handleTrouble,
		[[TROUBLE, "retry"]],
		[
			[TROUBLE, "toString"],
			[1, "retry"],
		],
	],
	[
		ORCHESTRATOR_CALLS.setAgentAccess,
		[[WORKSPACE, { agentId: AGENT, grant: "private", on: true }]],
		[
			[WORKSPACE, { agentId: AGENT, grant: "everything", on: true }],
			[WORKSPACE, { agentId: AGENT, grant: "private" }],
			[WORKSPACE, { agentId: "a", grant: "private", on: true }],
			["w", { agentId: AGENT, grant: "private", on: true }],
			[WORKSPACE, null],
		],
	],
	[
		ORCHESTRATOR_CALLS.setOrchestratorMode,
		[["full"], ["saving"], ["off"]],
		[["on"], ["toString"], []],
	],
	[
		ORCHESTRATOR_CALLS.dropOrchestratorFork,
		[["fork-12"]],
		[["fork-"], ["fork-1;"], [12]],
	],
	[
		ORCHESTRATOR_CALLS.sendOrchestratorRequest,
		[["do it"], ["a".repeat(20_000)]],
		[[" \n"], ["a".repeat(20_001)], []],
	],
	[
		ORCHESTRATOR_CALLS.deleteOrchestratorTask,
		[[TASK, false]],
		[[TASK], [3, false], ["3", false], [TASK, "no"]],
	],
	[
		SLIDE_CALLS.saveSlidesPdf,
		[[{ html: "", width: 1280, height: 720, name: "deck" }]],
		[
			[{ html: 3, width: 1280, height: 720, name: "deck" }],
			[{ html: "", width: 0, height: 720, name: "deck" }],
			[{ html: "", width: 1280, height: Number.NaN, name: "deck" }],
			[{ html: "", width: 1280, height: 720 }],
		],
	],
	[
		SLIDE_CALLS.saveSlideImages,
		[[{ images: [new Uint8Array(1)], name: "deck" }]],
		[[{ images: ["a"], name: "deck" }], [{ name: "deck" }]],
	],
	[
		WEB_PICTURE_CALLS.readWebPicture,
		[["https://example.com/a.png"]],
		[[], [3]],
	],
];

describe("each member", () => {
	it.each(
		MEMBERS.map(
			([member, taken, refused]) =>
				[member.channel, member, taken, refused] as const,
		),
	)(
		"%s takes what it is for, and nothing else",
		(_, member, taken, refused) => {
			for (const given of taken)
				expect(() => member.heard(given)).not.toThrow();
			for (const given of refused) expect(() => member.heard(given)).toThrow();
		},
	);
});

async function everyMember(): Promise<{ channel: string }[]> {
	const files = readdirSync(new URL(".", import.meta.url)).filter((name) =>
		/^[a-zA-Z]+\.ts$/u.test(name),
	);
	const modules = await Promise.all(
		files.map(
			(name) => import(`./${name}`) as Promise<Record<string, unknown>>,
		),
	);
	const members = modules
		.flatMap((module) => Object.values(module))
		.filter((one) => typeof one === "object" && one !== null)
		.flatMap((family) => Object.values(family))
		.filter(
			(member): member is { channel: string } =>
				typeof member === "object" && member !== null && "channel" in member,
		);
	return [...new Set(members)];
}

describe("every member of every family", () => {
	it("is a phone's to hear only where a phone's families have it", async () => {
		// `answerCalls` tells a phone what is declared so, whichever its family.
		const hears = (await everyMember()).filter(
			(member) =>
				"kind" in member &&
				member.kind === "state" &&
				"phone" in member &&
				member.phone !== undefined,
		);
		expect(hears.map(({ channel }) => channel).sort()).toEqual(
			[...PHONE_STATES].sort(),
		);
	});

	it("refuses what is for none, or is given nothing", async () => {
		const members = (await everyMember()).filter(
			(
				member,
			): member is {
				channel: string;
				heard: (given: readonly unknown[]) => unknown;
			} => "heard" in member,
		);
		expect(members.length).toBeGreaterThan(200);
		const junk = Array.from({ length: 6 }, () => Symbol("junk"));
		expect(
			members
				.filter(({ heard }) => {
					if (heard === nothing) return false;
					try {
						heard(junk);
						return true;
					} catch {
						return false;
					}
				})
				.map(({ channel }) => channel),
		).toEqual([]);
	});
});
