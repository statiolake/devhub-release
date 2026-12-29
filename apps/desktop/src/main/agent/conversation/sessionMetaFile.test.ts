/** `session-meta.json`: written whole, read back at startup, moved aside when it does not read. */

import { sessionId } from "../../../model/ids.js";
import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../../model/scratch.testKit.js";
import { SessionMetaFile } from "./sessionMetaFile.js";

let directory: string;
let path: string;

beforeEach(() => {
	directory = makeScratchDir("session-meta");
	path = join(directory, "devhub", "session-meta.json");
});

afterEach(() => {
	removeScratchDir(directory);
});

describe("session-meta.json", () => {
	it("round-trips through a restart, and writes only on a change", () => {
		const { index, refused } = SessionMetaFile.load(path, () => 100);
		expect(refused).toBeUndefined();
		expect(index.records).toEqual([]);
		expect(existsSync(path)).toBe(false);
		expect(
			index.remember(
				"claude",
				sessionId("c-1"),
				{ parent: "orch" },
				{
					name: "Fixer",
					named: true,
				},
			),
		).toBe(true);
		expect(
			index.remember(
				"claude",
				sessionId("c-1"),
				{ parent: "orch" },
				{
					name: "Fixer",
					named: true,
				},
			),
		).toBe(false);
		expect(existsSync(`${path}.tmp`)).toBe(false);
		const again = SessionMetaFile.load(path, () => 200).index;
		expect(again.of("claude", sessionId("c-1"))).toEqual({
			kind: "claude",
			session: "c-1",
			meta: { parent: "orch" },
			name: "Fixer",
			named: true,
			at: 100,
		});
		expect(again.of("codex", sessionId("c-1"))).toBeUndefined();
		// Its metadata gone, the name a person gave stands.
		again.remember("claude", sessionId("c-1"), {});
		expect(SessionMetaFile.load(path).index.records).toEqual([
			{
				kind: "claude",
				session: "c-1",
				meta: {},
				name: "Fixer",
				named: true,
				at: 200,
			},
		]);
	});

	it("leaves out what does not read, keeps the file as it was, and says it once", () => {
		SessionMetaFile.load(path).index.remember("claude", sessionId("c-1"), {
			k: "v",
		});
		const document = JSON.parse(readFileSync(path, "utf8")) as {
			sessions: unknown[];
		};
		document.sessions.push("nothing");
		writeFileSync(path, JSON.stringify(document));
		const { index, refused, mended } = SessionMetaFile.load(path);
		expect(refused).toBeUndefined();
		expect(index.of("claude", sessionId("c-1"))?.meta).toEqual({ k: "v" });
		expect(mended?.file).toBe(`${path}.corrupt`);
		expect(mended?.mends).toHaveLength(1);
		expect(readFileSync(`${path}.corrupt`, "utf8")).toBe(
			JSON.stringify(document),
		);
		expect(statSync(`${path}.corrupt`).mode & 0o777).toBe(0o600);
		expect(SessionMetaFile.load(path).mended).toBeUndefined();
	});

	it("moves a file that does not read aside and starts empty", () => {
		SessionMetaFile.load(path).index.remember("claude", sessionId("c-1"), {
			k: "v",
		});
		writeFileSync(path, "{ not json");
		const { index, refused } = SessionMetaFile.load(path);
		expect(index.records).toEqual([]);
		expect(refused?.detail).toContain("に移し");
		expect(readFileSync(`${path}.corrupt`, "utf8")).toBe("{ not json");
	});
});
