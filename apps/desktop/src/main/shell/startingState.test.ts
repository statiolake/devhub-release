/**
 * The state a run starts from (`startingState.ts`): what an older `state.json`
 * kept that has a file of its own now is in that file, on disk, before
 * `state.json` is written without it.
 */

import { hushed } from "../../model/console.testKit.js";
import {
	chmodSync,
	copyFileSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
	rmSync,
} from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../../model/config.js";
import { sessionId } from "../../model/ids.js";
import { ownDirectory } from "../../model/profile.js";
import {
	makeScratchDir,
	removeScratchDir,
} from "../../model/scratch.testKit.js";
import { SessionMetaFile } from "../agent/conversation/sessionMetaFile.js";
import { stateUnread } from "./stateUnread.js";
import { stateWhole } from "../storage/stateStore.js";
import { startingState } from "./startingState.js";

const WRITTEN = fileURLToPath(
	new URL("../../../test/fixtures/written/2026-12-22/", import.meta.url),
);

let userData: string;
let own: string;
beforeEach(() => {
	userData = makeScratchDir("starting-state");
	own = ownDirectory(userData);
	mkdirSync(own, { recursive: true, mode: 0o700 });
	hushed("warn");
});
afterEach(() => {
	vi.restoreAllMocks();
	removeScratchDir(userData);
});

const place = (written: string, as: string) => {
	const path = join(own, as);
	copyFileSync(join(WRITTEN, written), path);
	chmodSync(path, 0o600);
	return path;
};
const start = (ranBefore = false) => {
	const config = defaultConfig();
	return startingState(
		userData,
		{
			...config,
			scratch: {
				...config.scratch,
				daily: `/[${userData.slice(1)}/scratch]/YYYYMMDD`,
			},
		},
		ranBefore,
	);
};

describe("the names of sessions in an older state.json", () => {
	it("are in session-meta.json, with what it had, however old they are, and stay there", async () => {
		const state = place("state-session-names.json", "state.json");
		const meta = place("session-meta.json", "session-meta.json");
		const first = await start();
		const kept = () => {
			const { index } = SessionMetaFile.load(meta);
			return ["s-1", "c-1"].map((id) =>
				index.of({ cli: "claude", session: sessionId(id) }),
			);
		};
		expect(kept()).toMatchObject([
			{ name: "Docs", named: true },
			{ name: "Fixer", named: true, meta: { parent: "orch" } },
		]);
		await first.store.saveState(first.state);
		expect(readFileSync(state, "utf8")).not.toContain("Docs");
		const next = await start();
		expect(
			next.sessionMeta.index.of({ cli: "claude", session: sessionId("s-1") })
				?.name,
		).toBe("Docs");
	});

	it("are kept in a copy of it, and said, when session-meta.json is a newer DevHub's", async () => {
		place("state-session-names.json", "state.json");
		const newer = JSON.stringify({ version: 99, sessions: [] });
		writeFileSync(join(own, "session-meta.json"), newer, { mode: 0o600 });
		const { metadata } = await start();
		expect(readFileSync(join(own, "session-meta.json"), "utf8")).toBe(newer);
		const copy = readdirSync(own).find((name) =>
			name.endsWith(".session-names"),
		);
		expect(copy).toBeDefined();
		expect(readFileSync(join(own, copy!), "utf8")).toContain("Docs");
		expect(metadata.migrationNotes.at(-1)).toContain(copy);
	});
});

it("is not whole where a DevHub ran before and its state is not there, and is so on the first run", async () => {
	expect(stateWhole((await start()).metadata)).toBe(true);
	for (const name of ["state.json", "state.json.bak"])
		rmSync(join(own, name), { force: true });
	const began = await start(true);
	expect(began.metadata).toMatchObject({ origin: "fresh", gone: true });
	expect(stateWhole(began.metadata)).toBe(false);
	expect(stateUnread(began.metadata, join(own, "state.json"))?.summary).toMatch(
		/記録がなかったため、空の状態で/u,
	);
});

it("is not whole from the .bak, though no file was there to set aside", async () => {
	const state = place("state-session-names.json", "state.json");
	expect(stateWhole((await start()).metadata)).toBe(true);
	renameSync(state, `${state}.bak`);
	const began = await start();
	expect(began.metadata).toMatchObject({ origin: "backup", setAside: [] });
	expect(stateWhole(began.metadata)).toBe(false);
});
