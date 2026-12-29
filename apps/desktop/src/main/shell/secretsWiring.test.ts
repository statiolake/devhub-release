/**
 * DevHub's secrets, put together (`secretsWiring.ts`): what is made when, who
 * is told of a change and in what order, and what a missing one leads to.
 * What each part does is its own test's (`main/secrets/`).
 */

import { anAgentId } from "../../model/ids.testKit.js";
import { mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../../model/config.js";
import { secretRef, type DevhubRef } from "../../model/secretRef.js";
import { scratchModel } from "../../model/workspaces.testKit.js";
import { questionsFor } from "../questions/questions.testKit.js";
import { quietNotices } from "./notices.testKit.js";
import { ChangedOutside, type RunningSettings } from "./runningSettings.js";

// Never the home folder of who runs this.
vi.mock("node:os", async (original) => ({
	...(await original<typeof import("node:os")>()),
	homedir: vi.fn(),
}));
// The files' store on every platform: never the Keychain of who runs this.
vi.mock("../secrets/secretStore.js", async (original) => {
	const real = await original<typeof import("../secrets/secretStore.js")>();
	return {
		...real,
		platformSecretStore: (folder: string) =>
			real.platformSecretStore(folder, "linux"),
	};
});

const { SecretsWiring } = await import("./secretsWiring.js");

/** A test value: no secret. */
const VALUE = "value-for-tests-only";
const KEY = secretRef("devhub://work/openai-api-key") as DevhubRef;
/** A key an earlier DevHub gave an Agent as an argument: nothing reads it. */
const UNREAD = secretRef(
	"devhub://local/agent-550e8400-e29b-41d4-a716-4466554400a0.arg-token",
) as DevhubRef;

let folder = "";
beforeEach(() => {
	folder = mkdtempSync(join(tmpdir(), "devhub-secrets-wiring-"));
	vi.mocked(homedir).mockReturnValue(folder);
});
afterEach(() => {
	rmSync(folder, { recursive: true, force: true });
	vi.restoreAllMocks();
});

function world(
	settings: Partial<RunningSettings> = {},
	stateWhole = true,
	userDataPath = folder,
) {
	const did: string[] = [];
	const notices = quietNotices();
	const questions = questionsFor().questions;
	const model = scratchModel();
	const secrets = new SecretsWiring({
		stateFolder: folder,
		userDataPath,
		config: defaultConfig,
		settings: settings as RunningSettings,
		snapshotKeys: () => ({ named: [], held: [] }),
		stateWhole,
		launchEnvironment: () => ({}),
		model: () => model,
		notices,
		questions,
		questionsChanged: () => did.push("questions"),
		grants: () => [],
		localPtys: () => Promise.resolve([]),
		reachForPerson: () => undefined,
		openLink: () => Promise.resolve(),
	});
	return {
		did,
		notices,
		questions,
		secrets,
		toasts: () => notices.board.toasts().map((toast) => toast.summary),
	};
}

describe("a part of DevHub's secrets", () => {
	it("is made at its first use, and once", () => {
		const { secrets, questions } = world();
		const heard = vi.spyOn(questions, "onChanged");
		expect(secrets.questions()).toEqual([]);
		secrets.close();
		expect(heard).not.toHaveBeenCalled();
		expect(readdirSync(folder)).toEqual([]);
		expect(secrets.credentials).toBe(secrets.credentials);
		expect(secrets.desk).toBe(secrets.desk);
		// The register is heard once, by whoever first asked for the logins.
		expect(heard).toHaveBeenCalledTimes(1);
	});

	it("has one ssh-agent, whoever asks for it", () => {
		const { secrets } = world();
		expect(secrets.ssh).toBe(secrets.ssh);
	});

	it("says that an Agent's ssh has no keys where no socket can be, once, and starts all the same", () => {
		const home = join(folder, "h".repeat(120));
		mkdirSync(home);
		vi.mocked(homedir).mockReturnValue(home);
		const { secrets, toasts } = world({}, true, join(home, "data"));
		secrets.ssh.resume([]);
		expect(toasts()).toEqual([]);
		secrets.ssh.agentEnvironment(anAgentId("agent-1"));
		secrets.ssh.agentEnvironment(anAgentId("agent-2"));
		expect(toasts()).toEqual(["エージェントの ssh に鍵を渡せません"]);
	});
});

describe("a secret that changed", () => {
	it("is forgotten where it was kept, then told to who asked, in their order, then looked for by the page and the sweep", () => {
		const { secrets, did } = world();
		const log = (name: string) => () => {
			did.push(name);
		};
		vi.spyOn(secrets.resolver, "forget").mockImplementation(log("resolver"));
		vi.spyOn(secrets.credentials, "forget").mockImplementation(log("logins"));
		vi.spyOn(secrets.ssh, "forget").mockImplementation(log("ssh"));
		vi.spyOn(secrets.desk, "storeChanged").mockImplementation(async () => {
			did.push("page");
		});
		vi.spyOn(secrets.store, "list").mockImplementation(async () => {
			did.push("sweep");
			return [];
		});
		secrets.onChanged(log("first"));
		const leave = secrets.onChanged(log("second"));
		secrets.changed();
		expect(did).toEqual([
			"resolver",
			"logins",
			"ssh",
			"first",
			"second",
			"page",
			"sweep",
		]);
		did.length = 0;
		leave();
		secrets.changed();
		expect(did).toContain("first");
		expect(did).not.toContain("second");
	});

	it("takes down the notice that it was missing", async () => {
		const { secrets, toasts } = world();
		await expect(secrets.resolver.resolve(KEY, "a test")).rejects.toThrow(
			KEY.uri,
		);
		expect(toasts()).toHaveLength(1);
		await secrets.store.set(KEY, VALUE);
		secrets.changed();
		await vi.waitFor(() => {
			expect(toasts()).toEqual([]);
		});
		const value = await secrets.resolver.resolve(KEY, "a test");
		expect(value.reveal("program")).toBe(VALUE);
	});
});

describe("settings that changed", () => {
	it("have what was kept forgotten, and are no change of a secret", () => {
		const { secrets, did } = world();
		const forgotten = vi.spyOn(secrets.resolver, "forget");
		secrets.onChanged(() => did.push("told"));
		secrets.settingsChanged();
		expect(forgotten).toHaveBeenCalledTimes(1);
		expect(did).toEqual([]);
	});
});

describe("a key nothing reads", () => {
	it("stands as one notice until it is gone from the store", async () => {
		const { secrets, toasts } = world();
		await secrets.store.set(UNREAD, VALUE);
		await secrets.sweepSnapshots();
		await secrets.sweepSnapshots();
		expect(toasts()).toHaveLength(1);
		await secrets.store.delete(UNREAD);
		await secrets.sweepSnapshots();
		expect(toasts()).toEqual([]);
	});
});

describe("a key of a closed Agent that only the settings' file may name", () => {
	const CLOSED = secretRef(
		"devhub://local/agent-550e8400-e29b-41d4-a716-4466554400a0.openai_api_key",
	) as DevhubRef;

	it.each([
		["refused", { refusal: "settings.toml: 読み込めませんでした。" }],
		["waiting for the person", { pending: {} }],
	])("is not removed while the file is %s", async (_what, settings) => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		const { secrets } = world(settings as unknown as Partial<RunningSettings>);
		await secrets.store.set(CLOSED, VALUE);
		await secrets.sweepSnapshots();
		expect(await secrets.store.get(CLOSED)).toBe(VALUE);
	});

	it("is not removed in a run that did not begin from the last state saved", async () => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		const { secrets } = world({}, false);
		await secrets.store.set(CLOSED, VALUE);
		await secrets.sweepSnapshots();
		expect(await secrets.store.get(CLOSED)).toBe(VALUE);
	});

	it("is removed once the settings in use are the file's and do not name it", async () => {
		vi.spyOn(console, "info").mockImplementation(() => undefined);
		const { secrets } = world();
		await secrets.store.set(CLOSED, VALUE);
		await secrets.sweepSnapshots();
		expect(await secrets.store.get(CLOSED)).toBeUndefined();
	});
});

describe("`secrets migrate`", () => {
	it("moves nothing while the settings' file has a change the person was not shown", async () => {
		const { secrets, did } = world({
			textToRewrite: () => Promise.reject(new ChangedOutside("settings.toml")),
		});
		await expect(secrets.migrate()).rejects.toThrow(/DevHub の外で変更/u);
		expect(did).toEqual([]);
	});

	it.each([
		[
			{ moved: ["a → b"], rewritten: [], left: [] },
			{ level: "info", summary: "シークレットを参照に移しました。" },
		],
		[
			{ moved: ["a → b"], rewritten: [], left: ["c"] },
			{
				level: "error",
				summary: "シークレットを参照に移しました。移せなかったものがあります。",
			},
		],
		[
			{ moved: [], rewritten: [], left: ["c"] },
			{
				level: "error",
				summary: "シークレットを参照に移せなかったものがあります。",
			},
		],
	])("asked for as a command says what came of it: %j", async (done, said) => {
		const { secrets, notices } = world();
		const report = vi.spyOn(notices, "report");
		vi.spyOn(secrets, "migrate").mockResolvedValue(done);
		await secrets.commandActs.migrate_secrets();
		expect(report).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ ...said, detail: expect.any(String) }),
		);
	});

	it("asked for as a command says there was nothing to move, once", async () => {
		const { secrets, notices } = world();
		const report = vi.spyOn(notices, "report");
		vi.spyOn(secrets, "migrate").mockResolvedValue({
			moved: [],
			rewritten: [],
			left: [],
		});
		await secrets.commandActs.migrate_secrets();
		expect(report).toHaveBeenCalledExactlyOnceWith({
			level: "info",
			summary: expect.stringContaining("移すものはありませんでした"),
		});
	});
});
