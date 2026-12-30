import { anAgentId } from "../../model/ids.testKit.js";
import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";
import { type AgentId } from "../../model/ids.js";
import { makeTempDir } from "../../model/temp.testKit.js";
import { ownTemporaryPlace } from "../temporaryFolder.js";
import { AgentPictures } from "./agentPictures.js";

const one = anAgentId("550e8400-e29b-41d4-a716-446655440001");
const other = anAgentId("550e8400-e29b-41d4-a716-446655440002");
const bytes = Buffer.from("picture");

function kept(...open: AgentId[]) {
	const folder = makeTempDir("devhub-agent-pictures-");
	const there = new Set(open);
	return { folder, there, start: () => new AgentPictures(folder, () => there) };
}

describe("a picture an Agent names no file for", () => {
	it("is the person's alone to read, in a folder of the Agent's under DevHub's", () => {
		const { folder, start } = kept(one);
		const path = start().write(one, "page.png", bytes);
		expect(path).toBe(join(folder, "agent-pictures", one, "page.png"));
		expect(readFileSync(path, "utf8")).toBe("picture");
		expect(statSync(path).mode & 0o777).toBe(0o600);
		expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
		expect(statSync(dirname(dirname(path))).mode & 0o777).toBe(0o700);
	});

	it("stays while its Agent is there, and goes when that one closes", () => {
		const { there, start } = kept(one, other);
		const pictures = start();
		const its = pictures.write(one, "page.png", bytes);
		const others = pictures.write(other, "page.png", bytes);
		pictures.prune();
		expect([existsSync(its), existsSync(others)]).toEqual([true, true]);
		there.delete(one);
		pictures.prune();
		expect([existsSync(dirname(its)), existsSync(others)]).toEqual([
			false,
			true,
		]);
	});

	it("is there after a restart if its Agent is, and goes at the start if a killed DevHub left it", () => {
		const { folder, there, start } = kept(one, other);
		const killed = start();
		const its = killed.write(one, "page.png", bytes);
		const others = killed.write(other, "page.png", bytes);
		const notAnAgents = join(folder, "agent-pictures", "kept");
		mkdirSync(notAnAgents);
		there.delete(one);
		start();
		expect([existsSync(dirname(its)), existsSync(others)]).toEqual([
			false,
			true,
		]);
		expect(existsSync(notAnAgents)).toBe(true);
	});

	it("goes with its page's container where nothing of that is kept, or with its Agent, whichever ends first", () => {
		const { folder, there, start } = kept(one, other);
		const pictures = start();
		const container = new AbortController();
		const its = pictures.write(one, "a.png", bytes, container.signal);
		const closed = pictures.write(other, "a.png", bytes, container.signal);
		const full = pictures.write(one, "full.png", bytes);
		expect(its.startsWith(join(folder, "temporary"))).toBe(true);
		expect(statSync(its).mode & 0o777).toBe(0o600);
		expect(statSync(dirname(its)).mode & 0o777).toBe(0o700);
		there.delete(other);
		pictures.prune();
		expect([its, closed, full].map((path) => existsSync(path))).toEqual([
			true,
			false,
			true,
		]);
		container.abort();
		expect([its, full].map((path) => existsSync(path))).toEqual([false, true]);
		expect(() => pictures.write(one, "b.png", bytes, container.signal)).toThrow(
			/コンテナはもう閉じていて/u,
		);
	});

	it("goes at the next start where nothing of its page is kept, though its Agent is there", () => {
		const { folder, start } = kept(one);
		const killed = start();
		const its = killed.write(one, "a.png", bytes, new AbortController().signal);
		const full = killed.write(one, "full.png", bytes);
		ownTemporaryPlace(folder);
		start();
		expect([its, full].map((path) => existsSync(path))).toEqual([false, true]);
	});

	it("is not written for an Agent that closed while it was taken", () => {
		const { folder, there, start } = kept(one);
		const pictures = start();
		there.delete(one);
		expect(() => pictures.write(one, "page.png", bytes)).toThrow(
			/もう閉じていて/u,
		);
		expect(existsSync(join(folder, "agent-pictures"))).toBe(false);
	});
});
