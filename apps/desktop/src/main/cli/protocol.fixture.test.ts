/**
 * The two halves of the `devhub` command's protocol, held together by what
 * each side writes in `cli/testdata/` (`cli/fixture_test.go` is the other
 * half of this file). The command's requests and its input are written there
 * and read here; the app's answers, its frames, how it expands a path and what both know without
 * saying it are written here (`DEVHUB_UPDATE_FIXTURE=1`) and read there.
 */

import { megabytes } from "../../model/amounts.js";
import { asksForHelp } from "../../model/argumentWords.js";
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { PEER_COMMAND } from "../secrets/ssh/sshPeer.js";
import { CLIPBOARD_TOOLS } from "../terminal/clipboardShims.js";
import {
	HUB_FRAME,
	HUB_COMMAND,
	HUB_PROTOCOL,
	type HubStart,
} from "../terminal/hubChild.js";
import type { ProgramEnded } from "../../model/endedWords.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { MAX_FILE, MAX_TOTAL } from "../orchestrator/attachments.js";
import { DEVHUB_VARIABLES } from "./devhubLine.js";
import { INSTALL_COMMAND_HINT } from "./install.js";
import {
	MAX_CLIPBOARD_BYTES,
	parseControlRequest,
	parseToolchainInput,
	REQUESTS,
	type ControlHeld,
	type ControlResponse,
	type ToolchainFrame,
} from "./protocol.js";
import { expandPath } from "./resolve.js";
import { tellFromWords } from "./tell/request.js";

const fixture = (name: string) =>
	fileURLToPath(
		new URL(`../../../../../cli/testdata/${name}`, import.meta.url),
	);
const linesOf = (name: string) =>
	readFileSync(fixture(name), "utf8").split("\n").filter(Boolean);
const lines = linesOf("requests.jsonl");

/** An answer for each field one can have: a new field does not compile without. */
const ANSWERS: {
	readonly [F in keyof Required<ControlResponse>]: ControlResponse & {
		readonly [K in F]-?: ControlResponse[K];
	};
} = {
	ok: { ok: false, message: "DevHub が動いていません。" },
	message: { ok: true, message: "opened /work/a.ts" },
	data: { ok: true, message: "", data: { text: "from the Mac" } },
	json: { ok: true, message: "1 agent", data: { agents: ["A1"] }, json: true },
	usage: { ok: false, message: "no such verb", usage: true },
	stdin: { ok: false, message: "text is piped in", stdin: true },
	files: { ok: false, message: "files", files: ["/srv/app/shot.png"] },
	waiting: { ok: true, message: "opened /work/a.ts", waiting: true },
	starting: { ok: true, message: "DevHub is starting.", starting: true },
};
const HELD: ControlHeld = { held: true };
const HELD_FOR: ControlHeld = { held: true, message: "答えを待っています。" };

/** The fields of each of a union's kinds. */
type FieldOf<T> = T extends unknown ? keyof T : never;
/** A frame for each field one can have. */
const FRAMES: { readonly [F in FieldOf<ToolchainFrame>]: ToolchainFrame } = {
	held: HELD,
	stdin: { stdin: true },
	stdout: { stdout: "b3V0Cg==" },
	stderr: { stderr: "ZXJyCg==" },
	ok: { ok: true, code: 0 },
	code: { ok: true, code: 130 },
	message: { ok: false, message: "nothing ran" },
};

/** What the command knows of the app without being told: `cli/testdata/known.json`. */
const KNOWN = {
	variables: DEVHUB_VARIABLES,
	installHint: INSTALL_COMMAND_HINT,
	clipboardBytes: MAX_CLIPBOARD_BYTES,
	attachmentBytes: MAX_FILE,
	attachmentsBytes: MAX_TOTAL,
	sizes: [MAX_FILE, MAX_FILE + 1, 1.25 * MAX_FILE, 1023].map((bytes) => ({
		bytes,
		said: megabytes(bytes),
	})),
	clipboardTools: CLIPBOARD_TOOLS,
	thisMachine: THIS_MACHINE,
	hub: {
		command: HUB_COMMAND,
		protocol: HUB_PROTOCOL,
		frames: HUB_FRAME,
		starts: [
			{ script: "exit 3", stdin: "pipe" },
			{ script: "exit 3", stdin: "none" },
		] satisfies HubStart[],
		exits: [
			{ code: 3, signal: null },
			{ code: null, signal: "SIGTERM" },
			{ code: null, signal: "SIGKILL" },
		] satisfies ProgramEnded[],
		// Those a program ends by on either system a hub runs on.
		signals: [
			"SIGHUP",
			"SIGINT",
			"SIGQUIT",
			"SIGILL",
			"SIGTRAP",
			"SIGABRT",
			"SIGBUS",
			"SIGFPE",
			"SIGKILL",
			"SIGUSR1",
			"SIGSEGV",
			"SIGUSR2",
			"SIGPIPE",
			"SIGALRM",
			"SIGTERM",
			"SIGXCPU",
			"SIGXFSZ",
			"SIGVTALRM",
			"SIGPROF",
			"SIGIO",
			"SIGSYS",
		] satisfies NodeJS.Signals[],
	},
	peerCommand: PEER_COMMAND,
};

/** Paths as typed, where, and what each is: the command expands an open's itself. */
const PATHS = [
	{ raw: "~", cwd: "/w", home: "/home/u" },
	{ raw: "~", cwd: "/w", home: "/home/u/" },
	{ raw: "~", cwd: "/w", home: "/" },
	{ raw: "~/x", cwd: "/w", home: "/home/u" },
	{ raw: "~/x", cwd: "/w", home: "/home/u/" },
	{ raw: "~/x", cwd: "/w", home: "/" },
	{ raw: "~/", cwd: "/w", home: "/home/u" },
	{ raw: "~x", cwd: "/w", home: "/home/u" },
	{ raw: "/abs", cwd: "/w", home: "/home/u" },
	{ raw: "rel/x", cwd: "/w", home: "/home/u" },
	{ raw: "rel/x", cwd: "/", home: "/home/u" },
	{ raw: "../x", cwd: "/w", home: "/home/u" },
].map((one) => ({ ...one, path: expandPath(one.raw, one.cwd, one.home) }));

/** Command lines, and whether each asks for help. */
const HELP = [
	[],
	["--help"],
	["-h"],
	["help"],
	["src/a.ts", "--help"],
	["--help=x"],
	["-hv"],
	["--", "--help"],
	["--agent", "claude", "--", "-h"],
	["-h", "--"],
].map((words) => ({ words, help: asksForHelp(words) }));

const asLines = (values: readonly unknown[]) =>
	values.map((value) => `${JSON.stringify(value)}\n`).join("");

describe("what the app says, and what both know", () => {
	it.each([
		["answers.jsonl", asLines([HELD, HELD_FOR, ...Object.values(ANSWERS)])],
		["frames.jsonl", asLines(Object.values(FRAMES))],
		["paths.jsonl", asLines(PATHS)],
		["help.jsonl", asLines(HELP)],
		["known.json", `${JSON.stringify(KNOWN, undefined, 2)}\n`],
	])("is what the command's suite reads: %s", (name, now) => {
		if (process.env["DEVHUB_UPDATE_FIXTURE"] === "1")
			writeFileSync(fixture(name), now);
		expect(readFileSync(fixture(name), "utf8")).toBe(now);
	});
});

describe("what the devhub command sends", () => {
	it("is every request there is, with every field one can carry", () => {
		const sent = new Map<string, Set<string>>();
		for (const line of lines) {
			const { kind, ...fields } = JSON.parse(line) as { kind: string };
			const seen = sent.get(kind) ?? new Set();
			for (const field of Object.keys(fields)) seen.add(field);
			sent.set(kind, seen);
		}
		expect(sent).toEqual(
			new Map(
				Object.entries(REQUESTS).map(([kind, fields]) => [
					kind,
					new Set(Object.keys(fields)),
				]),
			),
		);
	});

	for (const line of lines) {
		it(`is accepted as sent: ${line.slice(0, 60)}`, () => {
			// Exactly the object sent: nothing dropped, nothing defaulted.
			expect(parseControlRequest(line)).toEqual(JSON.parse(line));
		});
	}

	it("is input the app takes, as sent", () => {
		for (const line of linesOf("input.jsonl"))
			expect(parseToolchainInput(line)).toEqual(JSON.parse(line));
	});

	it("carries group ask's handles, in order, to the app's verb", () => {
		const asks = lines
			.map((line) => parseControlRequest(line))
			.flatMap((request) =>
				request.kind === "tell" && request.argv[0] === "group"
					? [tellFromWords(request.argv, request.cwd, request.home, undefined)]
					: [],
			);
		expect(asks).toEqual([
			{
				kind: "tell",
				command: { verb: "group-ask", handles: ["codex-b", "claude-a"] },
				json: false,
			},
		]);
	});

	it("puts trouble's piped --body - where the '-' stood", () => {
		const troubles = lines
			.map((line) => parseControlRequest(line))
			.flatMap((request) =>
				request.kind === "tell" && request.argv[0] === "trouble"
					? [
							tellFromWords(
								request.argv,
								request.cwd,
								request.home,
								request.stdin,
							),
						]
					: [],
			);
		expect(troubles).toEqual([
			{
				kind: "tell",
				command: {
					verb: "trouble-new",
					title: "Wrong pane",
					body: "what I saw",
					blocking: false,
				},
				json: false,
			},
		]);
	});

	it("carries --tell's words to a command the app can run", () => {
		for (const line of lines) {
			const request = parseControlRequest(line);
			if (request.kind !== "tell") continue;
			expect(
				tellFromWords(
					request.argv,
					request.cwd,
					request.home,
					request.stdin,
					request.files,
				).kind,
			).toBe("tell");
		}
	});
});
