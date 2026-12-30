/**
 * The watcher, against real repositories: git's own writes must reach
 * `fs.watch` on this platform.
 */

import { git } from "../../model/git.testKit.js";
import { until } from "../../model/waiting.testKit.js";
import { aWorkspaceId } from "../../model/ids.testKit.js";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { lookAtFollowed } from "../runtime/followedFolder.js";
import { gitDirectoryOf } from "../runtime/gitDirectory.js";
import { localRuntime } from "../runtime/registry.js";
import { HEAD_DEBOUNCE_CEILING_MS, HeadWatcher } from "./headWatcher.js";
import { makeTempDir } from "../../model/temp.testKit.js";

const cleanups: (() => void)[] = [];

afterEach(() => {
	while (cleanups.length > 0) cleanups.pop()?.();
});

/** A repository with one commit on `main`, removed when the case ends. */
function repository(): string {
	const root = makeTempDir("devhub-head-");
	cleanups.push(() => {
		rmSync(root, { recursive: true, force: true });
	});
	git(root, "init", "-q", "-b", "main", ".");
	writeFileSync(join(root, "file.txt"), "one\n");
	git(root, "add", "file.txt");
	git(root, "commit", "-qm", "first");
	return root;
}

function watching(): { watcher: HeadWatcher; changes: () => number } {
	let changes = 0;
	const watcher = new HeadWatcher(
		() => {
			changes += 1;
		},
		() => {},
	);
	cleanups.push(() => {
		watcher.stop();
	});
	return { watcher, changes: () => changes };
}

/**
 * A count of the changes this case caused, and nothing else.
 *
 * A repository made moments ago is still delivering its own creation events
 * (macOS hands them over a few hundred milliseconds late), and they reach a
 * watcher armed on it exactly as a checkout would. So every case waits out the
 * ceiling once the watcher is armed and takes whatever has arrived by then as
 * its zero: one asserting that a checkout was noticed too, which would *pass*
 * on somebody else's event.
 */
async function settled(changes: () => number): Promise<() => number> {
	await new Promise((resolve) => setTimeout(resolve, HEAD_DEBOUNCE_CEILING_MS));
	const before = changes();
	return () => changes() - before;
}

/**
 * How long one case may take. vitest's default is five seconds, which is
 * `until`'s budget exactly: it would give up first, and the sentence naming
 * what did not happen would never be printed.
 *
 * Measured under four spinning CPUs: the git setup of the heaviest case (a
 * clone plus a linked worktree) took 60–130 ms, and the checkout was noticed
 * 330–390 ms after the case began.
 */
const CASE_TIMEOUT_MS = HEAD_DEBOUNCE_CEILING_MS * 10;

describe("watching for a checkout", () => {
	it(
		"notices `git checkout -b` in an ordinary clone",
		async () => {
			const root = repository();
			const { watcher, changes } = watching();
			await watcher.arm([
				{ key: aWorkspaceId("w-1"), worktree: root, runtime: localRuntime() },
			]);
			expect(watcher.failures()).toEqual([]);
			expect(watcher.armedCount).toBe(1);
			const since = await settled(changes);

			git(root, "checkout", "-q", "-b", "spike/rework");
			await until("the checkout was noticed", () => since() > 0);
		},
		CASE_TIMEOUT_MS,
	);

	it(
		"notices a checkout in a linked worktree, not the main one's",
		async () => {
			const root = repository();
			const linked = join(root, "..", `${root.split("/").pop() ?? ""}-wt`);
			cleanups.push(() => {
				rmSync(linked, { recursive: true, force: true });
			});
			git(root, "worktree", "add", "-q", "-b", "side", linked);

			const { watcher, changes } = watching();
			await watcher.arm([
				{ key: aWorkspaceId("w-1"), worktree: linked, runtime: localRuntime() },
			]);
			expect(watcher.failures()).toEqual([]);
			const since = await settled(changes);

			// Its `HEAD` is under the main repository's `.git/worktrees/<name>`.
			expect(await gitDirectoryOf(localRuntime(), linked)).toContain(
				"worktrees",
			);
			git(linked, "checkout", "-q", "-b", "side-two");
			await until("the worktree's checkout was noticed", () => since() > 0);
		},
		CASE_TIMEOUT_MS,
	);

	it(
		"stays quiet while nothing happens",
		async () => {
			const root = repository();
			const { watcher, changes } = watching();
			await watcher.arm([
				{ key: aWorkspaceId("w-1"), worktree: root, runtime: localRuntime() },
			]);
			const since = await settled(changes);

			await new Promise((resolve) =>
				setTimeout(resolve, HEAD_DEBOUNCE_CEILING_MS),
			);
			expect(since()).toBe(0);
		},
		CASE_TIMEOUT_MS,
	);

	it(
		"notices a checkout in a repository made anew in the same place",
		async () => {
			const root = repository();
			const { watcher, changes } = watching();
			await watcher.arm([
				{ key: aWorkspaceId("w-1"), worktree: root, runtime: localRuntime() },
			]);
			await settled(changes);

			rmSync(join(root, ".git"), { recursive: true });
			git(root, "init", "-q", "-b", "main", ".");
			git(root, "add", "file.txt");
			git(root, "commit", "-qm", "again");
			// Where the platform says nothing of it, the next look finds it.
			await lookAtFollowed();
			// The watch begins again, and what was missed is read, first.
			await new Promise((resolve) =>
				setTimeout(resolve, HEAD_DEBOUNCE_CEILING_MS * 2),
			);
			const since = await settled(changes);
			git(root, "checkout", "-q", "-b", "after");
			await until("the checkout was noticed", () => since() > 0);
			expect(watcher.failures()).toEqual([]);
		},
		CASE_TIMEOUT_MS,
	);

	it(
		"says which checkout it could not watch, rather than going quiet",
		async () => {
			const plain = makeTempDir("devhub-plain-");
			cleanups.push(() => {
				rmSync(plain, { recursive: true, force: true });
			});
			const { watcher } = watching();
			await watcher.arm([
				{ key: aWorkspaceId("w-1"), worktree: plain, runtime: localRuntime() },
			]);

			expect(watcher.armedCount).toBe(0);
			const failure = watcher.failures()[0];
			expect(failure?.key).toBe("w-1");
			expect(failure?.worktree).toBe(plain);
			expect(failure?.reason).toContain(".git");
		},
		CASE_TIMEOUT_MS,
	);

	it(
		"keeps a watcher a re-arm asked for again, and drops the rest",
		async () => {
			const first = repository();
			const second = repository();
			const { watcher, changes } = watching();
			await watcher.arm([
				{ key: aWorkspaceId("w-1"), worktree: first, runtime: localRuntime() },
				{ key: aWorkspaceId("w-2"), worktree: second, runtime: localRuntime() },
			]);
			expect(watcher.armedCount).toBe(2);

			await watcher.arm([
				{ key: aWorkspaceId("w-1"), worktree: first, runtime: localRuntime() },
			]);
			expect(watcher.armedCount).toBe(1);
			const since = await settled(changes);

			git(second, "checkout", "-q", "-b", "gone");
			await new Promise((resolve) =>
				setTimeout(resolve, HEAD_DEBOUNCE_CEILING_MS),
			);
			expect(since()).toBe(0);

			git(first, "checkout", "-q", "-b", "kept");
			await until("the kept checkout was noticed", () => since() > 0);
		},
		CASE_TIMEOUT_MS,
	);
});
