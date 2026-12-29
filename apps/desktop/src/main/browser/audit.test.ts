/** What the log keeps of what an Agent did, and of what it typed. */

import { anAgentId } from "../../model/ids.testKit.js";
import {
	mkdirSync,
	readFileSync,
	renameSync,
	rmdirSync,
	writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { makeTempDir } from "../../model/temp.testKit.js";
import { AppendedFile } from "../storage/appendedFile.js";
import { flushUnwrittenFiles } from "../storage/unwrittenFiles.js";
import { type AuditedAct, AuditLog, KEEP_DAYS, typedLength } from "./audit.js";

describe("the audit log", () => {
	it("keeps how long typed text was, never the text", () => {
		expect(typedLength("Input.insertText", { text: "hunter2" })).toBe(7);
		expect(
			typedLength("Runtime.evaluate", { expression: "x" }),
		).toBeUndefined();
		const path = join(makeTempDir("audit-"), "browser-audit.jsonl");
		const log = new AuditLog(new AppendedFile(path, "what was done"));
		log.record({
			kept: true,
			by: { kind: "agent", agentId: "a" },
			road: "cli",
			action: "type",
			target: "Password",
			textLength: 7,
			outcome: "ok",
		});
		log.record({
			kept: true,
			by: { kind: "agent", agentId: "a" },
			road: "cdp",
			action: "Input.insertText",
			textLength: 7,
			outcome: "ok",
		});
		log.flush();
		const written = readFileSync(path, "utf8");
		expect(written).not.toContain("hunter2");
		expect(
			written
				.trim()
				.split("\n")
				.map((line) => JSON.parse(line) as { textLength: number })
				.map((one) => one.textLength),
		).toEqual([7, 7]);
	});

	it("goes on when it cannot be written, and shows what the file does not have yet", () => {
		const folder = makeTempDir("audit-");
		const path = join(folder, "log.jsonl");
		const log = new AuditLog(new AppendedFile(path, "what was done"));
		const click = (target: string) => {
			log.record({
				kept: true,
				by: { kind: "agent", agentId: "a" },
				road: "cli",
				action: "click",
				target,
				outcome: "ok",
			});
		};
		const shown = () => log.history().entries.map((one) => one.target);
		click("one");
		renameSync(path, `${path}.away`);
		mkdirSync(path);
		click("two");
		click("three");
		rmdirSync(path);
		renameSync(`${path}.away`, path);
		expect(readFileSync(path, "utf8")).not.toContain("two");
		expect(shown()).toEqual(["one", "two", "three"]);
		flushUnwrittenFiles();
		expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(3);
		expect(shown()).toEqual(["one", "two", "three"]);
	});

	it("leaves out a line that is none of the log's, and says so", () => {
		const path = join(makeTempDir("audit-"), "log.jsonl");
		const file = new AppendedFile(path, "what was done");
		const log = new AuditLog(file);
		const line = {
			by: { kind: "agent", agentId: "a" },
			action: "click",
			outcome: "ok",
		} as const;
		log.record({ kept: true, ...line, road: "cli" });
		log.record({
			kept: true,
			...line,
			road: "ssh",
			action: "ssh-sign",
			outcome: "held",
		});
		expect(log.history().unread).toBeUndefined();
		file.append(JSON.stringify({ at: 1, ...line, road: "telnet" }));
		file.append('{"at": 1, "agen');
		const { entries, unread } = log.history();
		expect(entries.map((one) => one.action)).toEqual(["click", "ssh-sign"]);
		expect(unread).toContain(path);
		expect(unread).toContain("2 行");
		expect(unread).toContain("telnet");
	});

	it("writes nothing of a page nothing is kept of, and tells it while DevHub runs", () => {
		const path = join(makeTempDir("devhub-audit-"), "browser-audit.jsonl");
		const log = new AuditLog(new AppendedFile(path, "the log"), () => 1);
		const read = {
			by: { kind: "agent", agentId: "a1" },
			road: "cli",
			action: "snapshot",
		} as const;
		for (const [kept, url] of [
			[true, "https://example.com/kept"],
			[false, "https://example.com/private"],
		] as const)
			log.record({ ...read, tab: 1, url, kept, outcome: "ok" });
		log.record({
			...read,
			action: "click",
			tab: 1,
			url: "https://example.com/private",
			kept: false,
			outcome: "refused",
		});
		expect(log.lines(anAgentId("a1")).map((one) => one.url)).toEqual([
			"https://example.com/kept",
			"https://example.com/private",
			"https://example.com/private",
		]);
		const file = readFileSync(path, "utf8");
		expect(file).toContain("/kept");
		expect(file).not.toContain("/private");
	});

	it("reads a line that names who it is of by a text as it stands", () => {
		const path = join(makeTempDir("audit-"), "log.jsonl");
		const line = { at: 1, road: "ssh", action: "ssh-sign", outcome: "ok" };
		const words = "(エージェントでないターミナル)";
		const file = new AppendedFile(path, "what was done");
		const log = new AuditLog(file);
		file.append(JSON.stringify({ ...line, agentId: words }));
		expect(log.history()).toEqual({
			entries: [{ ...line, by: { kind: "said", agentId: words } }],
		});
	});

	it("folds a burst of reads into one line, and drops lines older than it keeps", () => {
		let now = 1_000_000;
		const path = join(makeTempDir("audit-"), "log.jsonl");
		writeFileSync(
			path,
			`${JSON.stringify({ at: now - (KEEP_DAYS + 1) * 86_400_000, agentId: "old" })}\n${JSON.stringify({ at: now - 1, agentId: "new" })}\n`,
		);
		const log = new AuditLog(
			new AppendedFile(path, "what was done"),
			() => now,
		);
		expect(readFileSync(path, "utf8")).not.toContain('"old"');
		for (let index = 0; index < 5; index += 1) {
			now += 100;
			log.record({
				kept: true,
				by: { kind: "agent", agentId: "a" },
				road: "cdp",
				action: "Runtime.evaluate",
				outcome: "ok",
			});
		}
		log.record({
			kept: true,
			by: { kind: "agent", agentId: "a" },
			road: "cdp",
			action: "Input.dispatchMouseEvent",
			outcome: "ok",
		});
		const lines = log.lines(anAgentId("a"));
		expect(lines.map((one) => [one.action, one.count])).toEqual([
			["reads", 5],
			["Input.dispatchMouseEvent", undefined],
		]);
	});

	it("writes the line it is folding as DevHub quits", () => {
		const path = join(makeTempDir("audit-"), "log.jsonl");
		const log = new AuditLog(new AppendedFile(path, "what was done"));
		for (let index = 0; index < 2; index += 1)
			log.record({
				kept: true,
				by: { kind: "agent", agentId: "a" },
				road: "cdp",
				action: "Runtime.evaluate",
				outcome: "failed",
				detail: "Cannot find context",
			});
		flushUnwrittenFiles();
		expect(JSON.parse(readFileSync(path, "utf8"))).toMatchObject({
			action: "Runtime.evaluate",
			outcome: "failed",
			count: 2,
		});
	});

	it("folds the same failure in a row, and nothing else into it: no other act, page or reason, and no refusal", () => {
		let now = 1_000_000;
		const log = new AuditLog(undefined, () => now);
		const GONE = "Cannot find context";
		const say = (over: Partial<AuditedAct> = {}) => {
			now += 100;
			log.record({
				kept: true,
				by: { kind: "agent", agentId: "a" },
				road: "cdp",
				tab: 1,
				url: "https://example.com/",
				action: "Runtime.evaluate",
				outcome: "failed",
				detail: GONE,
				...over,
			});
		};
		say();
		say();
		say();
		say({ detail: "Object reference chain is too long" });
		say({ tab: 2 });
		say({ tab: 2, action: "DOM.getDocument" });
		say({ tab: 2, action: "DOM.getDocument", outcome: "refused" });
		say({ tab: 2, action: "DOM.getDocument", outcome: "refused" });
		say();
		now += 3_000;
		say();
		expect(
			log
				.lines(anAgentId("a"))
				.map(({ tab, action, outcome, detail, count }) => [
					tab,
					action,
					outcome,
					detail === GONE,
					count,
				]),
		).toEqual([
			[1, "Runtime.evaluate", "failed", true, 3],
			[1, "Runtime.evaluate", "failed", false, undefined],
			[2, "Runtime.evaluate", "failed", true, undefined],
			[2, "DOM.getDocument", "failed", true, undefined],
			[2, "DOM.getDocument", "refused", true, undefined],
			[2, "DOM.getDocument", "refused", true, undefined],
			[1, "Runtime.evaluate", "failed", true, undefined],
			[1, "Runtime.evaluate", "failed", true, undefined],
		]);
	});
});
