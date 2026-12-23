/**
 * A program DevHub starts on this machine runs in one environment:
 * `childEnvironment()` (`loginEnvironment.ts`), the login shell's, imported
 * once. A DevHub started from the Dock or a desktop launcher has the
 * launcher's environment in `process.env` until that import lands, and a
 * spawn that read `process.env` itself (or kept a copy of it) is how one tool
 * came to find the person's `gh` and another not to.
 *
 * So `process.env` is read in main and in the extension host only where a
 * reason below says why, and as often as it says. A read of one of DevHub's
 * own variables (`process.env["DEVHUB_…"]`, `process.env.DEVHUB_…`) is a
 * fact about this process, not a child's environment, and needs no entry.
 * An entry no longer needed fails too, so the list stays the truth.
 */

import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
	childEnvironment,
	childEnvironmentMade,
	establishChildEnvironment,
	establishedLoginEnvironment,
	resetChildEnvironmentForTests,
	withPathShortfall,
} from "./loginEnvironment.js";
import { isTestSupport } from "../../model/testSupport.testKit.js";

const SRC = fileURLToPath(new URL("../..", import.meta.url));
const ROOTS = ["main", "extensionHost"].map((directory) =>
	join(SRC, directory),
);

/** Each file that reads `process.env` itself: how many times, and why. */
const ALLOWED: Readonly<
	Record<string, { readonly reads: number; readonly why: string }>
> = {
	"main/shell/loginEnvironment.ts": {
		reads: 3,
		why: "the import itself: it asks the login shell from it, adopts the answer into it and makes `childEnvironment` from it",
	},
	"main/process/supervised.ts": {
		reads: 1,
		why: "DevHub's own helper processes (the pty host, the process host, the conversation engine), started with main's environment; what they start is given an environment: main's, made by the import, or `SYSTEM_ENVIRONMENT` for the engine, which may be started before it",
	},
	"main/extensionHosts/electron.ts": {
		reads: 1,
		why: "the extension host, DevHub's own helper process, started with main's environment after the import",
	},
	"extensionHost/entry.ts": {
		reads: 2,
		why: "inside the extension host: its own environment, which main gave it, handed to its servers",
	},
	"extensionHost/host.ts": {
		reads: 1,
		why: "inside the extension host: its own environment, which main gave it, handed to its servers",
	},
	"extensionHost/parts/runner.ts": {
		reads: 1,
		why: "inside an extension part: takes Node mode back out of its own environment",
	},
	"main/agent/conversation/claude/sdkBridgeMain.ts": {
		reads: 2,
		why: "the SDK bridge process: its own environment, which the Agent's host gave it, handed to the CLI",
	},
	"main/diagnostics/mainErrors.ts": {
		reads: 1,
		why: "reads one of DevHub's own variables, named by a constant",
	},
	"main/shell/inputSourceHelper.ts": {
		reads: 1,
		why: "DevHub's own helper, started as the keyboard is installed and beside no login shell: the app's own environment",
	},
	"main/shell/voiceWiring.ts": {
		reads: 1,
		why: "reads where the recogniser is (`DEVHUB_WHISPER_DIR`): a lookup, not a child's environment",
	},
	"main/shell/browserImport.ts": {
		reads: 1,
		why: "reads where the browsers' profiles are (their config directories): a lookup, not a child's environment",
	},
};

/** The files that ship: test support starts what a test needs, as the test needs it. */
function sources(directory: string): string[] {
	return readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
		const path = join(directory, entry.name);
		if (entry.isDirectory()) return sources(path);
		return /\.tsx?$/u.test(entry.name) && !isTestSupport(entry.name)
			? [path]
			: [];
	});
}

/** Whether `node` is `process.env` read for one of DevHub's own variables. */
function ownVariable(node: ts.PropertyAccessExpression): boolean {
	const parent = node.parent;
	if (
		ts.isElementAccessExpression(parent) &&
		parent.expression === node &&
		ts.isStringLiteralLike(parent.argumentExpression)
	)
		return parent.argumentExpression.text.startsWith("DEVHUB_");
	return (
		ts.isPropertyAccessExpression(parent) &&
		parent.expression === node &&
		parent.name.text.startsWith("DEVHUB_")
	);
}

/** How many times each file reads `process.env` other than for DevHub's own variables. */
function processEnvironmentReads(): Record<string, number> {
	const reads: Record<string, number> = {};
	for (const file of ROOTS.flatMap(sources)) {
		const source = ts.createSourceFile(
			file,
			readFileSync(file, "utf8"),
			ts.ScriptTarget.Latest,
			true,
		);
		const visit = (node: ts.Node): void => {
			if (
				ts.isPropertyAccessExpression(node) &&
				ts.isIdentifier(node.expression) &&
				node.expression.text === "process" &&
				node.name.text === "env" &&
				!ownVariable(node)
			) {
				const name = relative(SRC, file);
				reads[name] = (reads[name] ?? 0) + 1;
			}
			ts.forEachChild(node, visit);
		};
		visit(source);
	}
	return reads;
}

describe("a child's environment", () => {
	it("is read from `process.env` only where a reason says why", () => {
		const allowed = Object.fromEntries(
			Object.entries(ALLOWED).map(([file, { reads }]) => [file, reads]),
		);
		expect(processEnvironmentReads()).toEqual(allowed);
	});
});

describe("childEnvironment", () => {
	afterEach(() => {
		resetChildEnvironmentForTests();
	});

	it("is the login shell's, without DevHub's own runtime, once established", () => {
		const target: Record<string, string | undefined> = {
			PATH: "/usr/bin:/bin",
			SHELL: "/bin/zsh",
			VSCODE_DEV: "1",
			ELECTRON_RUN_AS_NODE: "1",
			DEVHUB_CONTROL: "/tmp/socket",
			UNSET: undefined,
		};
		const environment = establishChildEnvironment(
			{
				kind: "imported",
				shell: "/bin/zsh",
				variables: {
					PATH: "/opt/tools/bin:/usr/bin:/bin",
					GH_HOST: "example.com",
				},
			},
			target,
		);
		expect(environment).toEqual({
			PATH: "/opt/tools/bin:/usr/bin:/bin",
			SHELL: "/bin/zsh",
			GH_HOST: "example.com",
		});
		expect(Object.isFrozen(environment)).toBe(true);
		expect(childEnvironment()).toBe(environment);
		expect(target["PATH"]).toBe("/opt/tools/bin:/usr/bin:/bin");
	});

	it("is handed to what main starts early once it is there, and at once elsewhere", async () => {
		// A helper process imports nothing, so it has nothing to wait for.
		expect(await childEnvironmentMade()).toEqual(childEnvironment());
		vi.stubGlobal(
			"process",
			Object.assign(Object.create(process), { type: "browser" }),
		);
		try {
			const given: unknown[] = [];
			const waiting = childEnvironmentMade().then((one) => given.push(one));
			await new Promise((resolve) => setImmediate(resolve));
			expect(given).toEqual([]);
			const environment = establishChildEnvironment(
				{
					kind: "imported",
					shell: "/bin/zsh",
					variables: { PATH: "/opt/bin" },
				},
				{ PATH: "/usr/bin" },
			);
			await waiting;
			expect(given).toEqual([environment]);
			expect(await childEnvironmentMade()).toBe(environment);
		} finally {
			vi.unstubAllGlobals();
		}
	});

	it("is not kept when it is read before the import", () => {
		const before = childEnvironment();
		expect(before).not.toBe(childEnvironment());
		expect(establishedLoginEnvironment()).toBeUndefined();
	});

	it("says why the PATH is short when the import failed, and nothing when it worked", () => {
		const missing = {
			message: "there is no `gh` on DevHub's PATH",
			shown: "DevHub の PATH に `gh` がありません",
		};
		expect(withPathShortfall(missing)).toEqual(missing);
		establishChildEnvironment(
			{
				kind: "failed",
				shell: "/bin/zsh",
				reason: {
					message: "it exited with code 1.",
					shown: "終了コード 1 で終了した。",
				},
			},
			{ PATH: "/usr/bin:/bin" },
		);
		const { message, shown } = withPathShortfall(missing);
		expect(message).toMatch(
			/^there is no `gh` on DevHub's PATH\. DevHub could not read the environment from \/bin\/zsh: it exited with code 1\. .*falls back to the environment DevHub was started with/u,
		);
		expect(shown).toMatch(
			/^DevHub の PATH に `gh` がありません。\/bin\/zsh から環境を読み取れなかった/u,
		);
	});
});
