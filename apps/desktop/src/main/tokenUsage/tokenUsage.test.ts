/**
 * The token aggregation, end to end on fixture transcripts: Claude's streamed
 * responses (one usage said on every content block), an inline sidechain and
 * a subagent's own file, a synthetic message, 5-minute and 1-hour cache
 * writes, several models, and a Codex rollout with a `token_count` written
 * twice — read whole and in pieces, across a restart, and added up by Agent,
 * task, Workspace, role and model.
 */

import { nothingLeftOut } from "../storage/jsonFile.testKit.js";
import { flushUnwrittenFiles } from "../storage/unwrittenFiles.js";
import { anApiCredit } from "../../model/tokenUsage.testKit.js";
import { aTaskAgent } from "../../model/taskAgents.testKit.js";
import type { TokenReport } from "../../model/tokenUsage.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { sessionId } from "../../model/ids.js";
import { workspaceRoot } from "../../model/location.js";
import { aWorkspaceId, anAgentId } from "../../model/ids.testKit.js";
import { taskId } from "../../model/orchestrationIds.js";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import type { LiveRequest } from "../../model/tokenRequest.js";
import { importAsides, importIndex, type Billed } from "./importEarlier.js";
import { UsageStore } from "./usageStore.js";
import {
	canonicalModel,
	costOf,
	limitRatesFor,
	modelLabel,
	PRICE_TABLE,
	priceOf,
	ratesFor,
	unpricedName,
	inputTokens,
	weightedParts,
} from "../../model/tokenPrices.js";
import {
	buildTokenReport,
	resolveRange,
	type SessionOwner,
	type TokenReportInput,
} from "../../model/tokenReport.js";
import { claudeUsage, codexUsage } from "../../model/tokenTranscripts.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { WRITTEN } from "../storage/written.testKit.js";
import {
	TokenUsageService,
	TRANSCRIPTS_BACK_MS,
	transcriptOfFile,
	type TokenSource,
} from "./tokenUsageService.js";
import type {
	ListedFile,
	ReadRequest,
	TranscriptMachine,
} from "./transcriptMachine.js";
import { parseListing, parseReads } from "./transcriptMachine.js";
import {
	type MachineId,
	THIS_MACHINE,
	machineOfHost,
} from "../../model/machineId.js";

const fixture = (name: string): Buffer =>
	readFileSync(new URL(`./fixtures/${name}`, import.meta.url));

const SESSION = sessionId("11111111-1111-4111-8111-111111111111");
const THREAD = "0199a0b0-0000-7000-8000-000000000001";
const CLAUDE = "/home/me/.claude";
const CODEX = "/home/me/.codex";
const MAIN = `${CLAUDE}/projects/-work-app/${SESSION}.jsonl`;
const SUB = `${CLAUDE}/projects/-work-app/${SESSION}/subagents/agent-abc123.jsonl`;
const SUB_META = SUB.replace(/\.jsonl$/u, ".meta.json");
const ROLLOUT = `${CODEX}/sessions/2026/11/13/rollout-2026-11-13T08-00-00-${THREAD}.jsonl`;

/** 2026-11-13T10:00Z: after every fixture request. */
const NOW = Date.parse("2026-11-13T10:00:00.000Z");

/** A machine whose files are a map, with every read it was asked for. */
class FakeMachine implements TranscriptMachine {
	readonly files = new Map<string, { data: Buffer; mtimeMs: number }>();
	readonly reads: ReadRequest[] = [];
	lists = 0;

	put(path: string, data: Buffer, mtimeMs = NOW): void {
		this.files.set(path, { data, mtimeMs });
	}

	append(path: string, data: Buffer): void {
		const known = this.files.get(path);
		this.put(path, Buffer.concat([known?.data ?? Buffer.alloc(0), data]));
	}

	async list(root: { root: string; cli: string }): Promise<ListedFile[]> {
		this.lists += 1;
		return [...this.files.entries()]
			.filter(([path]) => path.startsWith(`${root.root}/`))
			.map(([path, file]) => ({
				path,
				bytes: file.data.length,
				mtimeMs: file.mtimeMs,
			}));
	}

	async read(requests: readonly ReadRequest[]): Promise<Map<string, Buffer>> {
		this.reads.push(...requests);
		const out = new Map<string, Buffer>();
		for (const one of requests) {
			const file = this.files.get(one.path);
			if (file)
				out.set(
					one.path,
					file.data.subarray(one.offset, one.offset + one.length),
				);
		}
		return out;
	}
}

function machineWithFixtures(): FakeMachine {
	const machine = new FakeMachine();
	machine.put(MAIN, fixture("claude-session.jsonl"));
	machine.put(SUB, fixture("claude-subagent.jsonl"));
	machine.put(SUB_META, fixture("claude-subagent.meta.json"));
	machine.put(ROLLOUT, fixture("codex-rollout.jsonl"));
	return machine;
}

function serviceOn(
	machine: TranscriptMachine,
	options: {
		store?: UsageStore;
		billed?: Billed;
		remote?: TranscriptMachine;
		now?: () => number;
	} = {},
): TokenUsageService {
	const sources: TokenSource[] = [
		{ root: { machine: THIS_MACHINE, cli: "claude", root: CLAUDE }, machine },
		{ root: { machine: THIS_MACHINE, cli: "codex", root: CODEX }, machine },
		...(options.remote
			? [
					{
						root: {
							machine: machineOfHost("box"),
							cli: "claude" as const,
							root: CLAUDE,
						},
						machine: options.remote,
					},
				]
			: []),
	];
	return new TokenUsageService({
		sources: async () => sources,
		store: options.store ?? UsageStore.in(),
		path: "/devhub/token-usage.db",
		earlier: async () => undefined,
		billed: options.billed ?? (() => false),
		now: options.now ?? (() => NOW),
	});
}

const OWNER: SessionOwner = {
	agentId: anAgentId("agent-1"),
	name: "Builder",
	profile: "Claude",
	machine: THIS_MACHINE,
	workspaceId: aWorkspaceId("ws-1"),
	workspaceLabel: "app",
	role: "worker",
};

const context = {
	tasks: [] as TokenReportInput["tasks"],
	workspaces: [
		{
			id: aWorkspaceId("ws-1"),
			label: "app",
			machine: THIS_MACHINE,
			root: workspaceRoot("/work/app"),
		},
		{
			id: aWorkspaceId("ws-2"),
			label: "api",
			machine: THIS_MACHINE,
			root: workspaceRoot("/work/api"),
		},
	],
	resets: { "five-hour": Date.parse("2026-11-13T12:00:00.000Z") },
};

function row(report: TokenReport, id: string) {
	const found = report.rows.find((one) => one.id === id);
	if (!found)
		throw new Error(
			`no row ${id} in ${report.rows.map((r) => r.id).join(", ")}`,
		);
	return found;
}

describe("the transcripts", () => {
	it("reads Claude's usage per line, the split of cache writes included", () => {
		const { events, state } = claudeUsage(
			fixture("claude-session.jsonl").toString("utf8"),
			{},
		);
		expect(state).toEqual({ cwd: "/work/app", session: SESSION });
		// Three lines of msg_1, two of msg_2, the sidechain, msg_3; the
		// synthetic message is no request.
		expect(events.map((one) => one.key)).toEqual([
			"msg_1",
			"msg_1",
			"msg_1",
			"msg_2",
			"msg_2",
			"msg_side",
			"msg_3",
		]);
		expect(events[0]!.counts).toEqual({
			input: 10,
			output: 5,
			cacheRead: 0,
			cacheWrite5m: 1000,
			cacheWrite1h: 2000,
		});
		// No split given: every write is the default TTL, five minutes.
		expect(events[3]!.counts.cacheWrite5m).toBe(500);
		expect(events[5]!.subagent).toBe("inline1");
	});

	it("reads one Codex request per new running total, the cached part apart", () => {
		const { events, state } = codexUsage(
			fixture("codex-rollout.jsonl").toString("utf8"),
			{},
		);
		expect(state).toEqual({
			session: THREAD,
			cwd: "/work/api",
			model: "gpt-5.1-codex",
		});
		expect(events.map((one) => one.key)).toEqual([
			`${THREAD}:5300`,
			`${THREAD}:5300`,
			`${THREAD}:12500`,
		]);
		expect(events[2]!.counts).toEqual({
			input: 3000,
			output: 200,
			cacheRead: 4000,
			cacheWrite5m: 0,
			cacheWrite1h: 0,
		});
	});

	it("knows a transcript by its path", () => {
		expect(transcriptOfFile("claude", CLAUDE, MAIN)).toEqual({
			session: SESSION,
		});
		expect(transcriptOfFile("claude", CLAUDE, SUB)).toEqual({
			session: SESSION,
			subagent: "abc123",
		});
		expect(transcriptOfFile("claude", CLAUDE, `${CLAUDE}/todos/x.jsonl`)).toBe(
			undefined,
		);
		expect(transcriptOfFile("codex", CODEX, ROLLOUT)).toEqual({
			session: THREAD,
		});
	});

	it("parses what the machine scripts print", () => {
		expect(parseListing("12 1700000000 /a b/c.jsonl\nnoise\n")).toEqual([
			{ path: "/a b/c.jsonl", bytes: 12, mtimeMs: 1_700_000_000_000 },
		]);
		const reads = parseReads(
			Buffer.from('\u001e/a.jsonl\n{"x":1}\n{"y"\u001e/b.jsonl\n'),
		);
		expect(reads.get("/a.jsonl")?.toString()).toBe('{"x":1}\n{"y"');
		expect(reads.get("/b.jsonl")?.length).toBe(0);
	});
});

describe("the prices", () => {
	it("names a model as the table does", () => {
		expect(canonicalModel("claude-haiku-4-5-20251001")).toBe(
			"claude-haiku-4-5",
		);
		expect(canonicalModel("claude-opus-5-5[1m]")).toBe("claude-opus-5-5");
		expect(canonicalModel("us.anthropic.claude-sonnet-5-5")).toBe(
			"claude-sonnet-5-5",
		);
		expect(priceOf("claude-opus-5-5")?.label).toBe("Opus 5.5");
		expect(priceOf("claude-opus-5")?.label).toBe("Opus 5");
		expect(priceOf("gpt-5.1-codex")).toBe(undefined);
	});

	it("knows one model by every id it is served under", () => {
		for (const id of [
			"claude-haiku-4-5",
			"claude-haiku-4-5-20251001",
			"claude-haiku-4-5@20251001",
			"anthropic.claude-haiku-4-5-20251001-v1:0",
			"global.anthropic.claude-haiku-4-5-20251001-v1:0",
			"arn:aws:bedrock:us-west-2:000000000000:inference-profile/us.anthropic.claude-haiku-4-5-20251001-v1:0",
		])
			expect(modelLabel(id)).toBe("Haiku 4.5");
		expect(modelLabel("global.anthropic.claude-opus-4-6-v1")).toBe("Opus 4.6");
		expect(modelLabel("claude-opus-4-20250514")).toBe("Opus 4");
		expect(modelLabel("global.anthropic.claude-opus-5-6[1m]")).toBe("Opus 5.6");
	});

	it("never takes a model for another version of it", () => {
		const counts = {
			input: 1_000_000,
			output: 1_000_000,
			cacheRead: 1_000_000,
			cacheWrite5m: 0,
			cacheWrite1h: 0,
		};
		expect(costOf(counts, ratesFor("claude-opus-5-6", counts)!)).toBeCloseTo(
			24.2,
		);
		expect(costOf(counts, ratesFor("claude-sonnet-5-6", counts)!)).toBeCloseTo(
			12.1,
		);
		// Not in the table: its own name, and no price.
		for (const id of ["claude-opus-5-99", "claude-sonnet-5-99"]) {
			expect(priceOf(id)).toBeUndefined();
			expect(ratesFor(id, counts)).toBeUndefined();
			expect(modelLabel(id)).toBe(id);
			expect(unpricedName(id, true)).toBe(id);
		}
		expect(new Set(PRICE_TABLE.map((row) => row.model)).size).toBe(
			PRICE_TABLE.length,
		);
		for (const row of PRICE_TABLE)
			expect(canonicalModel(row.model)).toBe(row.model);
	});

	it("has no price for a fast request on a model with no fast price", () => {
		const counts = {
			input: 1,
			output: 1,
			cacheRead: 0,
			cacheWrite5m: 0,
			cacheWrite1h: 0,
		};
		expect(ratesFor("claude-opus-4-8", counts)?.input).toBe(5);
		expect(ratesFor("claude-opus-4-8", counts, true)).toBeUndefined();
		expect(unpricedName("claude-opus-4-8", true)).toBe("Opus 4.8 Fast");
		// Against a limit it counts at the dearest: Fable's fast mode in and
		// out, Opus 4's cache reads. One with a price counts at its own.
		for (const id of ["claude-opus-4-8", "claude-opus-5-99", "unknown"])
			expect(limitRatesFor(id, counts, true)).toEqual({
				input: 16,
				output: 80,
				cacheRead: 1.5,
			});
		expect(limitRatesFor("claude-opus-5-6", counts)).toBe(
			ratesFor("claude-opus-5-6", counts),
		);
		// The cache's multiples go on top of the fast price.
		expect(ratesFor("claude-opus-5", counts, true)).toEqual({
			input: 10,
			output: 50,
			cacheRead: 1,
		});
	});

	it("weighs cache reads at the model's price and writes at 1.25× and 2×", () => {
		const counts = {
			input: 10,
			output: 200,
			cacheRead: 3000,
			cacheWrite5m: 1000,
			cacheWrite1h: 2000,
		};
		const opus = ratesFor("claude-opus-5-5", counts)!;
		// $4 in, $20 out, reads $0.20 (0.05×).
		expect(inputTokens(weightedParts(counts, opus))).toBeCloseTo(
			10 + 150 + 1250 + 4000,
		);
		expect(costOf(counts, opus)).toBeCloseTo(
			(10 * 4 + 3000 * 0.2 + 1000 * 5 + 2000 * 8 + 200 * 20) / 1e6,
		);
		expect(ratesFor("claude-opus-5-5", counts, true)?.input).toBe(8);
		// Haiku 5.5's long prompts are priced higher.
		expect(
			ratesFor("claude-haiku-5-5", { ...counts, cacheRead: 200_000 })?.input,
		).toBe(0.5);
	});
});

describe("the store", () => {
	it("keeps a streamed response once, at the largest of each count", async () => {
		const machine = new FakeMachine();
		machine.put(MAIN, fixture("claude-session.jsonl"));
		const service = serviceOn(machine);
		await service.refresh();
		const records = service.records();
		expect(records.map((one) => one.key).sort()).toEqual([
			"msg_1",
			"msg_2",
			"msg_3",
			"msg_side",
		]);
		expect(records.find((one) => one.key === "msg_1")!.counts.output).toBe(200);
	});

	it("keeps a request once across files: a resumed session's copy adds nothing", async () => {
		const machine = machineWithFixtures();
		machine.put(
			`${CLAUDE}/projects/-work-app/22222222-2222-4222-8222-222222222222.jsonl`,
			fixture("claude-session.jsonl"),
		);
		const service = serviceOn(machine);
		await service.refresh();
		expect(service.records().length).toBe(4 + 2 + 2);
	});

	it("reads a file in pieces to the same requests as whole", async () => {
		const whole = serviceOn(machineWithFixtures());
		await whole.refresh();
		const machine = new FakeMachine();
		const session = fixture("claude-session.jsonl");
		const rollout = fixture("codex-rollout.jsonl");
		const pieces = serviceOn(machine);
		// Cut anywhere, mid-line included.
		for (let at = 0; at < Math.max(session.length, rollout.length); at += 333) {
			machine.put(MAIN, session.subarray(0, at));
			machine.put(ROLLOUT, rollout.subarray(0, at));
			await pieces.refresh();
		}
		machine.put(MAIN, session);
		machine.put(ROLLOUT, rollout);
		await pieces.refresh();
		const keys = (service: TokenUsageService) =>
			service
				.records()
				.filter((one) => one.subagent !== "abc123")
				.map((one) => [one.key, one.counts])
				.sort();
		expect(keys(pieces)).toEqual(keys(whole));
	});

	it("reads only what was written since, and nothing after a restart", async () => {
		const machine = machineWithFixtures();
		const store = UsageStore.in();
		const service = serviceOn(machine, { store });
		await service.refresh();
		expect(machine.reads.find((one) => one.path === MAIN)?.offset).toBe(0);
		const size = fixture("claude-session.jsonl").length;
		machine.reads.length = 0;
		await service.refresh();
		expect(machine.reads).toEqual([]);
		machine.append(
			MAIN,
			Buffer.from(
				`${JSON.stringify({
					type: "assistant",
					timestamp: "2026-11-13T09:30:00.000Z",
					sessionId: SESSION,
					message: {
						id: "msg_4",
						model: "claude-opus-5-5",
						usage: { input_tokens: 7, output_tokens: 3 },
					},
				})}\n`,
			),
		);
		await service.refresh();
		expect(machine.reads.map((one) => [one.path, one.offset])).toEqual([
			[MAIN, size],
		]);
		// A restart: read from where it was.
		machine.reads.length = 0;
		const again = serviceOn(machine, { store });
		await again.refresh();
		expect(machine.reads).toEqual([]);
		expect(again.records().length).toBe(service.records().length);
		expect(
			again.records().find((one) => one.key === "msg_4")?.counts.input,
		).toBe(7);
	});

	it("keeps what an earlier DevHub read of transcripts that are gone, and counts the others' once", async () => {
		const read = async (gone: readonly string[], saved?: unknown) => {
			const machine = machineWithFixtures();
			machine.put(
				MAIN.replace(SESSION, "22222222-2222-4222-8222-222222222222"),
				fixture("claude-session.jsonl"),
			);
			for (const path of gone) machine.files.delete(path);
			const store = UsageStore.in();
			await importIndex(store, saved, () => false, nothingLeftOut);
			const service = serviceOn(machine, { store });
			await service.refresh();
			return totalsOf(service);
		};
		const totalsOf = (service: TokenUsageService) =>
			service.report({ range: "days7", by: "role" }, context).totals;
		const old: unknown = JSON.parse(
			readFileSync(join(WRITTEN, "2026-12-22/token-usage-whole.json"), "utf8"),
		);
		const whole = await read([]);
		for (const gone of [[], [MAIN], [SUB], [ROLLOUT], [MAIN, SUB, ROLLOUT]])
			expect(await read(gone, old)).toEqual(whole);
		// Without it they are lost: no transcript says them.
		expect((await read([ROLLOUT])).requests).toBe(whole.requests - 2);
	});

	it("reads a rewritten file again from the start, and keeps what it said before", async () => {
		const machine = machineWithFixtures();
		const service = serviceOn(machine);
		await service.refresh();
		machine.put(
			MAIN,
			Buffer.from(
				`${JSON.stringify({
					type: "assistant",
					timestamp: "2026-11-13T09:40:00.000Z",
					message: {
						id: "msg_new",
						model: "claude-opus-5-5",
						usage: { input_tokens: 1, output_tokens: 1 },
					},
				})}\n`,
			),
		);
		await service.refresh();
		const keys = service.records().map((one) => one.key);
		expect(keys).toContain("msg_new");
		expect(keys).toContain("msg_1");
	});

	it("keeps a request however old, and its transcript's reading only while that is listed", async () => {
		const machine = machineWithFixtures();
		let now = NOW;
		const store = UsageStore.in();
		const service = serviceOn(machine, { store, now: () => now });
		await service.refresh();
		expect(store.file(THIS_MACHINE, MAIN)).toBeDefined();
		machine.files.clear();
		now += TRANSCRIPTS_BACK_MS + 1;
		await service.refresh();
		expect(store.file(THIS_MACHINE, MAIN)).toBeUndefined();
		expect(service.records()).toHaveLength(8);
	});

	const live = (more: Partial<LiveRequest> = {}): LiveRequest => ({
		key: "msg_1",
		at: NOW,
		model: "claude-opus-5-5",
		session: SESSION,
		counts: {
			input: 10,
			output: 1,
			cacheRead: 0,
			cacheWrite5m: 0,
			cacheWrite1h: 0,
		},
		...more,
	});
	const heardOn = (machine: MachineId, request: LiveRequest, api = false) => ({
		cli: "claude" as const,
		owner: { ...OWNER, machine },
		request,
		api,
	});

	it("counts what an Agent's CLI was answered at once, on any machine, and the transcript completes it", async () => {
		const machine = new FakeMachine();
		const service = serviceOn(machine);
		const box = machineOfHost("box");
		service.heard([
			heardOn(THIS_MACHINE, live({ subagent: "toolu_1" }), true),
			heardOn(box, live({ key: "msg_far" }), true),
		]);
		expect(service.records().map((one) => [one.key, one.machine])).toEqual([
			["msg_1", THIS_MACHINE],
			["msg_far", box],
		]);
		expect(
			service.ownerOf({ machine: box, cli: "claude", session: SESSION })?.name,
		).toBe("Builder");
		const before = service.apiBilledCost(0, NOW).cost;
		machine.put(MAIN, fixture("claude-session.jsonl"));
		await service.refresh();
		const one = service.records().find(({ key }) => key === "msg_1")!;
		// Once, at the most each said, and still the API's.
		expect(one.counts.output).toBe(200);
		expect(one.api).toBe(true);
		expect(one.cwd).toBe("/work/app");
		expect(service.apiBilledCost(0, NOW).cost).toBeGreaterThan(before);
	});

	it("keeps what could not be written, counts it, and writes it later", () => {
		const store = UsageStore.in();
		const write = vi.spyOn(store, "heard").mockImplementation(() => {
			throw new Error("disk full");
		});
		const service = serviceOn(new FakeMachine(), { store });
		service.heard([heardOn(THIS_MACHINE, live(), true)]);
		service.heard([heardOn(THIS_MACHINE, live({ key: "msg_2" }), true)]);
		expect(service.records()).toEqual([]);
		const cost = service.apiBilledCost(0, NOW).cost;
		expect(cost).toBeGreaterThan(0);
		write.mockRestore();
		flushUnwrittenFiles();
		expect(service.records()).toHaveLength(2);
		expect(service.apiBilledCost(0, NOW).cost).toBeCloseTo(cost);
		flushUnwrittenFiles();
		expect(service.records()).toHaveLength(2);
	});

	it("is a private file read again after a restart; one that is none is set aside, and a newer DevHub's left", () => {
		const directory = makeScratchDir("token-usage");
		const path = join(directory, "token-usage.db");
		const first = UsageStore.open(path);
		expect(first.refused).toBeUndefined();
		serviceOn(new FakeMachine(), { store: first.store }).heard([
			heardOn(THIS_MACHINE, live()),
		]);
		first.store.close();
		expect(statSync(path).mode & 0o777).toBe(0o600);
		const again = UsageStore.open(path);
		expect([...again.store.requests(0, NOW)]).toHaveLength(1);
		expect(
			again.store.ownerOf({
				machine: THIS_MACHINE,
				cli: "claude",
				session: SESSION,
			})?.name,
		).toBe("Builder");
		again.store.close();

		const db = new DatabaseSync(path);
		db.exec("PRAGMA user_version = 99");
		db.close();
		const newer = UsageStore.open(path);
		expect(newer.refused?.summary).toContain("新しい DevHub");
		expect([...newer.store.requests(0, NOW)]).toEqual([]);
		expect(existsSync(`${path}.corrupt`)).toBe(false);

		writeFileSync(path, "not a database, whatever its name says ".repeat(40));
		const damaged = UsageStore.open(path);
		expect(damaged.refused?.summary).toContain("読めませんでした");
		expect(existsSync(`${path}.corrupt`)).toBe(true);
		serviceOn(new FakeMachine(), { store: damaged.store }).heard([
			heardOn(THIS_MACHINE, live()),
		]);
		expect([...damaged.store.requests(0, NOW)]).toHaveLength(1);
		damaged.store.close();
		removeScratchDir(directory);
	});

	it("reads an SSH host's folders when a report is due, not at every reading", async () => {
		let now = NOW;
		const remote = machineWithFixtures();
		const service = serviceOn(new FakeMachine(), {
			remote,
			now: () => now,
		});
		await service.refresh();
		expect(remote.lists).toBe(1);
		now += 10_000;
		await service.refresh();
		expect(remote.lists).toBe(1);
		await service.refresh({ remote: "now" });
		expect(remote.lists).toBe(2);
		expect(service.records().every((one) => one.machine === "ssh:box")).toBe(
			true,
		);
	});
});

describe("the report", () => {
	async function reportBy(
		by: "agent" | "task" | "workspace" | "role" | "model",
		tasks: TokenReportInput["tasks"] = [],
		range = resolveRange("days7", NOW, {}),
	): Promise<TokenReport> {
		const service = serviceOn(machineWithFixtures());
		service.observe([{ cli: "claude", session: SESSION, owner: OWNER }]);
		await service.refresh();
		return buildTokenReport({
			records: service.records(),
			ownerOf: (key) => service.ownerOf(key),
			tasks,
			workspaces: context.workspaces,
			range,
			by,
			takenAt: NOW,
		});
	}

	it("adds every request once, raw and weighted", async () => {
		const report = await reportBy("agent");
		const { totals } = report;
		expect(totals.requests).toBe(4 + 2 + 2);
		expect(totals.input).toBe(10 + 4 + 1000 + 2000 + 3 + 5 + 4000 + 3000);
		expect(totals.cacheRead).toBe(3000 + 8000 + 1000 + 4000);
		expect(totals.cacheWrite5m).toBe(1000 + 500 + 8000 + 100);
		expect(totals.cacheWrite1h).toBe(2000);
		expect(totals.output).toBe(200 + 100 + 50 + 1000 + 40 + 60 + 300 + 200);
		expect(totals.processedInput).toBe(
			totals.input +
				totals.cacheRead +
				totals.cacheWrite5m +
				totals.cacheWrite1h,
		);
		expect(totals.cost).toBeCloseTo(
			0.02504 + 0.005116 + 0.00125 + 0.014 + 0.020406 + 0.00166,
			6,
		);
		// Codex's model has no pinned price: its tokens are said as unpriced.
		expect(totals.unpricedTokens).toBe(4000 + 1000 + 300 + 3000 + 4000 + 200);
		expect(totals.unpricedModels).toEqual(["gpt-5.1-codex"]);
		expect(totals.hitRate).toBeCloseTo(
			totals.cacheRead / totals.processedInput,
		);
	});

	it("breaks the weighted input into parts, each request at its own model's read price", async () => {
		const report = await reportBy("model");
		const parts = report.totals.weightedParts;
		const service = serviceOn(machineWithFixtures());
		await service.refresh();
		const want = { input: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0 };
		const models = new Set<string>();
		for (const one of service.records()) {
			const at = ratesFor(one.model, one.counts, one.fast === true);
			if (at === undefined) continue;
			want.input += one.counts.input;
			want.cacheRead += (one.counts.cacheRead * at.cacheRead) / at.input;
			want.cacheWrite5m += one.counts.cacheWrite5m * 1.25;
			want.cacheWrite1h += one.counts.cacheWrite1h * 2;
			if (one.counts.cacheRead > 0) models.add(one.model);
		}
		// The fixtures read the cache on more than one model.
		expect(models.size).toBeGreaterThan(1);
		expect(parts.input).toBeCloseTo(want.input);
		expect(parts.cacheRead).toBeCloseTo(want.cacheRead);
		expect(parts.cacheWrite5m).toBeCloseTo(want.cacheWrite5m);
		expect(parts.cacheWrite1h).toBeCloseTo(want.cacheWrite1h);
		expect(
			parts.input + parts.cacheRead + parts.cacheWrite5m + parts.cacheWrite1h,
		).toBeCloseTo(report.totals.weightedInput);
		// And so does every row, a mixed-model Agent's included.
		const builder = (await reportBy("agent")).rows.find(
			(one) => one.id === "agent:agent-1",
		)!;
		const b = builder.totals.weightedParts;
		expect(b.input + b.cacheRead + b.cacheWrite5m + b.cacheWrite1h).toBeCloseTo(
			builder.totals.weightedInput,
		);
	});

	it("gives an Agent its subagents' usage, broken out", async () => {
		const report = await reportBy("agent");
		const builder = row(report, "agent:agent-1");
		expect(builder.label).toBe("Builder");
		expect(builder.role).toBe("worker");
		expect(builder.totals.requests).toBe(6);
		expect(builder.models).toEqual([
			"claude-sonnet-5-5",
			"claude-opus-5-5",
			"claude-haiku-4-5",
		]);
		expect(
			builder.children.map((one) => [one.label, one.totals.requests]),
		).toEqual([
			["Survey the parser", 2],
			[{ word: "mainConversation" }, 3],
			[{ word: "subagentNamed", of: ["inline1"] }, 1],
		]);
		// A session no Agent of DevHub's ran is said by its folder.
		const codex = row(report, `outside:local:/work/api`);
		expect(codex.role).toBe("outside");
		expect(codex.children).toEqual([]);
	});

	it("counts toward a task what its Agents used while bound", async () => {
		const report = await reportBy("task", [
			{
				id: taskId(7),
				title: "Parser",
				agents: [
					aTaskAgent({
						agentId: anAgentId("agent-1"),
						name: "Builder", // Bound at 09:01: msg_1 (09:00) and msg_3 (the day before) are not the task's.
						boundAt: Date.parse("2026-11-13T09:01:00.000Z"),
					}),
				],
			},
			{
				id: taskId(8),
				title: "Codex work",
				agents: [
					aTaskAgent({
						agentId: anAgentId("gone"),
						name: "Builder",
						sessions: [sessionId(THREAD)],
						stoppedAt: Date.parse("2026-11-13T08:00:30.000Z"),
					}),
				],
			},
		]);
		expect(row(report, "task:7").totals.requests).toBe(4);
		// The binding's session, up to when it stopped.
		expect(row(report, "task:8").totals.requests).toBe(1);
		expect(row(report, "task:none").totals.requests).toBe(3);
		expect(row(report, "task:7").children.map((one) => one.label)).toEqual([
			"Builder",
		]);
	});

	it("groups by Workspace, a folder outside DevHub's Agents by the Workspace it is in", async () => {
		const report = await reportBy("workspace");
		expect(row(report, "workspace:ws-1").totals.requests).toBe(6);
		expect(row(report, "workspace:ws-2").totals.requests).toBe(2);
	});

	it("groups by role and by model", async () => {
		const roles = await reportBy("role");
		expect(roles.rows.map((one) => [one.id, one.totals.requests])).toEqual([
			["role:worker", 6],
			["role:outside", 2],
		]);
		const models = await reportBy("model");
		expect(row(models, "model:claude-opus-5-5").totals.cost).toBeCloseTo(
			0.02504 + 0.005116,
			6,
		);
		expect(row(models, "model:gpt-5.1-codex").totals.cost).toBe(0);
	});

	it("covers only the range, bucketed for the sparklines", async () => {
		const range = resolveRange("window5h", NOW, context.resets);
		// The window resets at 12:00: it began at 07:00.
		expect(range.from).toBe(Date.parse("2026-11-13T07:00:00.000Z"));
		const report = await reportBy("agent", [], range);
		// msg_3, the day before, is outside it.
		expect(report.totals.requests).toBe(7);
		const builder = row(report, "agent:agent-1");
		expect(builder.series.length).toBe(24);
		expect(builder.series.reduce((a, b) => a + b, 0)).toBe(
			builder.totals.total,
		);
	});
});

describe("DevHub's API spend", () => {
	const billedFor =
		(machine: MachineId, session: string): Billed =>
		(m, s) =>
			m === machine && s === session;

	it("is summed from what is kept: no report asked for, no Agent seen running", async () => {
		const costOn = async (billed: Billed) => {
			const service = serviceOn(machineWithFixtures(), { billed });
			// What is read so far is nothing.
			expect(service.apiBilledCost(0, NOW).cost).toBe(0);
			await service.refresh();
			return service.apiBilledCost(0, NOW).cost;
		};
		expect(await costOn(billedFor(THIS_MACHINE, SESSION))).toBeGreaterThan(0);
		// Another session in the same time, or the same on another machine: none.
		expect(await costOn(billedFor(THIS_MACHINE, "other"))).toBe(0);
		expect(await costOn(billedFor(machineOfHost("box"), SESSION))).toBe(0);
	});

	it("is not whole until this machine's Claude transcripts are read to their end, and says so when they cannot be", async () => {
		const machine = machineWithFixtures();
		const large = `${JSON.stringify({ type: "user", text: "x".repeat(1_000_000) })}\n`;
		machine.put(
			MAIN.replace(SESSION, "00000000-0000-4000-8000-00000000beef"),
			Buffer.from(large.repeat(6)),
		);
		const service = serviceOn(machine);
		const unread = () => service.apiBilledCost(0, NOW).unread;
		expect(unread()).toEqual({ kind: "reading" });
		await service.refresh();
		expect(unread()).toEqual({ kind: "reading" });
		await service.spendRead();
		expect(unread()).toBeUndefined();
		machine.list = () => Promise.reject(new Error("no home"));
		await service.refresh();
		await service.refresh();
		expect(unread()).toEqual({ kind: "failed", why: "no home" });
	});

	it("counts a request that two sessions' files hold once, whichever was read first", async () => {
		const FORK = "00000000-0000-4000-8000-00000000f04c";
		const forked = MAIN.replace(SESSION, FORK);
		const cost = async (first: string) => {
			const machine = machineWithFixtures();
			machine.put(forked, fixture("claude-session.jsonl"));
			for (const [path, file] of machine.files)
				file.mtimeMs = path === first ? NOW : NOW - 60_000;
			const service = serviceOn(machine, {
				billed: billedFor(THIS_MACHINE, SESSION),
			});
			await service.refresh();
			return service.apiBilledCost(0, NOW).cost;
		};
		const once = await cost(MAIN);
		expect(once).toBeGreaterThan(0);
		expect(await cost(forked)).toBeCloseTo(once);
	});

	it("lets go of a session that does not read, once, and counts the others", () => {
		const path = join(makeTempDir("devhub-usage-"), "usage.db");
		const heard = (session: string, key: string) => ({
			machine: THIS_MACHINE,
			cli: "claude" as const,
			session: sessionId(session),
			api: true,
			request: {
				key,
				at: NOW,
				model: "claude-opus-5",
				counts: {
					input: 1,
					output: 0,
					cacheRead: 0,
					cacheWrite5m: 0,
					cacheWrite1h: 0,
				},
			},
		});
		const before = UsageStore.in(path);
		before.heard([heard("good", "a"), heard("bad", "b")]);
		before.close();
		const { DatabaseSync } = process.getBuiltinModule("node:sqlite");
		const db = new DatabaseSync(path);
		db.exec("UPDATE sessions SET machine = 'nowhere' WHERE session = 'bad'");
		db.close();
		const keysIn = (store: UsageStore) => {
			const keys = [...store.requests(0, NOW)].map((one) => one.key);
			store.close();
			return keys;
		};
		const first = UsageStore.open(path);
		expect(first.refused?.detail).toContain("セッション bad の使用量");
		expect(first.refused?.detail).toContain(`${path}.corrupt`);
		expect(keysIn(first.store)).toEqual(["a"]);
		const copy = new DatabaseSync(`${path}.corrupt`);
		expect(copy.prepare("SELECT count(*) AS n FROM requests").get()).toEqual({
			n: 2,
		});
		copy.close();
		const next = UsageStore.open(path);
		expect(next.refused).toBeUndefined();
		expect(keysIn(next.store)).toEqual(["a"]);
	});

	it("counts the side questions an earlier DevHub kept, and what its index says the API paid for", async () => {
		const store = UsageStore.in();
		const service = serviceOn(new FakeMachine(), { store });
		await importAsides(
			store,
			[
				{
					at: NOW - 1000,
					model: "claude-opus-5",
					counts: {
						input: 1_000_000,
						output: 0,
						cacheRead: 0,
						cacheWrite5m: 0,
						cacheWrite1h: 0,
					},
				},
			],
			nothingLeftOut,
		);
		expect(service.apiBilledCost(0, NOW).cost).toBeCloseTo(5);
		expect(service.apiBilledCost(NOW, NOW).cost).toBe(0);
		const file = (session: string, more: object) => ({
			machine: THIS_MACHINE,
			cli: "claude",
			path: `/s/${session}`,
			session,
			state: {},
			records: [],
			...more,
		});
		// Paid for by a session that says it too, not the first that did.
		await importIndex(
			store,
			{
				index: {
					version: 2,
					files: [
						file("first", {
							records: [
								{
									k: "a",
									t: NOW,
									m: "claude-opus-5",
									c: [1_000_000, 0, 0, 0, 0],
								},
							],
						}),
						file("fork", { copies: ["a"] }),
					],
				},
			},
			billedFor(THIS_MACHINE, "fork"),
			nothingLeftOut,
		);
		expect(service.apiBilledCost(0, NOW).cost).toBeCloseTo(10);
	});

	it("says the same figure in the Task Manager's report", async () => {
		const service = serviceOn(machineWithFixtures(), {
			billed: billedFor(THIS_MACHINE, SESSION),
		});
		await service.refresh();
		const report = service.report(
			{ range: "days7", by: "agent" },
			{
				...context,
				api: {
					credit: anApiCredit({ spendUsd: 0, limitUsd: 10, remainingUsd: 10 }),
				},
			},
		);
		expect(report.api?.devhub.cost).toBeCloseTo(
			service.apiBilledCost(report.api!.credit.from, NOW).cost,
		);
		expect(report.api?.devhub.cost).toBeGreaterThan(0);
	});
});

describe("the ranges", () => {
	it("starts the 5-hour window at its reset less five hours, or falls back", () => {
		expect(resolveRange("window5h", NOW, {}).from).toBe(NOW - 5 * 3_600_000);
		const passed = Date.parse("2026-11-13T09:00:00.000Z");
		expect(resolveRange("window5h", NOW, { "five-hour": passed }).from).toBe(
			passed,
		);
		// One read so long ago says nothing of the window there is now.
		expect(
			resolveRange("window5h", NOW, {
				"five-hour": NOW - 20 * 3_600_000,
			}),
		).toEqual(resolveRange("window5h", NOW, {}));
		const week = Date.parse("2026-11-15T00:00:00.000Z");
		expect(resolveRange("week", NOW, { weekly: week }).from).toBe(
			week - 7 * 86_400_000,
		);
		expect(resolveRange("days7", NOW, {}).from).toBe(NOW - 7 * 86_400_000);
		const today = resolveRange("today", NOW, {});
		expect(new Date(today.from).getHours()).toBe(0);
		const custom = resolveRange("custom", NOW, {}, { from: 0, to: NOW - 1 });
		expect(custom.from).toBe(0);
		expect(custom.to).toBe(NOW - 1);
	});
});
