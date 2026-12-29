/**
 * One short text step of DevHub's own (`quickText.ts`): the profile that
 * answers it, as its CLI's one-shot mode or as a session of its own, and what
 * is kept of it.
 */

import { purposePlace } from "../../model/orchestratorPurposes.js";
import { hushed } from "../../model/console.testKit.js";
import { anAgentProfileId } from "../../model/ids.testKit.js";
import { aConfiguredAgentProfile } from "../../model/configTables/agentProfiles.testKit.js";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppModel } from "../../model/appModel.js";
import type { ConfiguredAgentProfile } from "../../model/configTables/agentProfiles.js";
import { agentId, workspaceId } from "../../model/ids.js";
import type { IntentOutcome, UserIntent } from "../../model/intents.js";
import {
	pickPurposeProfile,
	type OrchestratorPurposes,
} from "../../model/orchestratorPurposes.js";
import { bothRead, Refusal } from "../../model/refusal.js";
import type { OneShotRun } from "../orchestrator/oneShot.js";
import type { QuickSessionPorts } from "../orchestrator/quickAsk.js";
import { AgentMoves } from "../agent/agentMoves.js";
import type { AskedAgent } from "./askedAgent.js";
import { toDomainProfile } from "./domainProfile.js";
import { servicesWith } from "./lateServices.testKit.js";
import type { QuickTextPorts } from "./quickText.js";
import { fakeOf } from "../../model/fake.testKit.js";

const runOneShot = vi.fn();
vi.mock("../orchestrator/oneShot.js", () => ({
	runOneShot: (run: OneShotRun): unknown => runOneShot(run),
}));
vi.mock("../runtime/registry.js", async (original) => ({
	...(await original<typeof import("../runtime/registry.js")>()),
	runtimeFor: () => ({ environment: async () => ({ PATH: "/usr/bin" }) }),
}));
vi.mock("./agentEnvironment.js", async (original) => ({
	...(await original<typeof import("./agentEnvironment.js")>()),
	agentShellEnvironment: async () => ({}),
}));
/** A question's whole life, its session's conversation read as answered. */
vi.mock("../orchestrator/quickAsk.js", async (original) => ({
	...(await original<typeof import("../orchestrator/quickAsk.js")>()),
	quickAsk: async (ports: QuickSessionPorts, prompt: string) => {
		const id = await ports.start(prompt);
		ports.close(id);
		return `answered by ${id}`;
	},
}));

const { QuickText } = await import("./quickText.js");

/** What a step asked "is it done?" is sent: the one rule of every step, then the question. */
const TOLD =
	"ツールは使わないでください。下の文面だけで答えてください。\n\nis it done?";

const LEADER = "550e8400-e29b-41d4-a716-4466554400a0";
const STARTED = agentId("550e8400-e29b-41d4-a716-4466554400a1");
const HOME = workspaceId("550e8400-e29b-41d4-a716-4466554400b0");
const SESSION = "550e8400-e29b-41d4-a716-4466554400c0";

let userData: string;
beforeEach(() => {
	userData = mkdtempSync(join(tmpdir(), "devhub-quick-"));
	runOneShot.mockReset().mockResolvedValue({
		code: 0,
		signal: null,
		stdout: JSON.stringify({
			type: "result",
			result: "yes",
			session_id: SESSION,
		}),
		stderr: "",
	});
	hushed("log");
	hushed("warn");
});
afterEach(() => {
	vi.restoreAllMocks();
	rmSync(userData, { recursive: true, force: true });
});

const profile = (
	more: Partial<ConfiguredAgentProfile> = {},
): ConfiguredAgentProfile =>
	aConfiguredAgentProfile({
		id: anAgentProfileId("quick"),
		display_name: "Quick",
		kind: "claude",
		command: "claude",
		...more,
	});

/** The pick itself, from `purposes`, each profile of them unusable as `unusable` says. */
const picking = (
	unusable?: Parameters<typeof pickPurposeProfile>[2],
	purposes: OrchestratorPurposes = { quick_text: ["quick"] },
): QuickTextPorts["usability"] => ({
	pickPurpose: (purpose) => pickPurposeProfile(purposes, purpose, unusable),
});

function world(
	configured: ConfiguredAgentProfile,
	ports: Partial<QuickTextPorts> = {},
) {
	const did: string[] = [];
	const remember = vi.fn();
	const quickText = new QuickText({
		model: () =>
			fakeOf<AppModel>("AppModel", {
				orchestratorWorkspaceId: HOME,
				workspace: () => ({ id: HOME }),
			}),
		moves: new AgentMoves(),
		services: servicesWith({
			orchestrator: { orchestratorAgentId: LEADER },
			billing: {
				claudeAccounts: {
					oneShotEnv: () => ({ CLAUDE_CONFIG_DIR: "/home/user/.claude-b" }),
				},
			},
			agents: {
				adapter: {
					queueInjection: ({ text }: { text: string }) => {
						did.push(`queue ${text}`);
					},
				},
			},
		}),
		profiles: fakeOf<QuickTextPorts["profiles"]>("AgentProfiles", {
			configured: () => configured,
			resolvedOn: async () => ({
				kind: "resolved",
				profile: toDomainProfile(configured),
			}),
		}),
		usability: picking(),
		ownSessions: {
			hold: (id) => did.push(`hold ${id}`),
			close: (id) => did.push(`close ${id}`),
		},
		askForAgent: async (start) => {
			did.push(`start ${start.profileId} for ${start.meta?.["purpose"] ?? ""}`);
			return {
				id: STARTED,
				started: Promise.resolve({} as IntentOutcome),
			} satisfies AskedAgent;
		},
		dispatch: async (intent: UserIntent) => {
			did.push(intent.type);
			return {} as IntentOutcome;
		},
		sessions: () => ({ remember }),
		userDataPath: userData,
		...ports,
	});
	return { quickText, did, remember };
}

describe("a step on a bare profile", () => {
	it("is its CLI's one-shot run in DevHub's own folder, on the account it would start on", async () => {
		const { quickText, did, remember } = world(profile({ bare: true }));
		expect(await quickText.ask("is it done?")).toBe("yes");
		expect(runOneShot).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({
				file: "claude",
				cwd: join(userData, "one-shot"),
				input: TOLD,
				env: expect.objectContaining({
					PATH: "/usr/bin",
					CLAUDE_CONFIG_DIR: "/home/user/.claude-b",
				}) as unknown,
			}),
		);
		expect(existsSync(join(userData, "one-shot"))).toBe(true);
		expect(did).toEqual([]);
		// Its session is kept as the leader's own step.
		expect(remember).toHaveBeenCalledExactlyOnceWith({
			kind: "claude",
			session: SESSION,
			meta: { purpose: "quick_text", parent: LEADER },
			name: "quick_text",
		});
	});

	it("is asked with every secret its question carries replaced", async () => {
		const { quickText } = world(profile({ bare: true }));
		await quickText.ask(`token=ghp_${"a".repeat(30)}`);
		const { input } = runOneShot.mock.calls[0]![0] as OneShotRun;
		expect(input).toContain("[redacted]");
		expect(input).not.toContain("ghp_");
	});

	it("is refused in words where the CLI has no one-shot mode, or only the API key is left", async () => {
		await expect(
			world(profile({ bare: true, kind: "cursor" })).quickText.ask("?"),
		).rejects.toThrow(/no one-shot mode/u);
		await expect(
			world(profile({ bare: true }), {
				usability: picking((_id, pass) =>
					pass === "paid"
						? { route: "api" }
						: { provider: "claude", reason: bothRead("its plan is out") },
				),
			}).quickText.ask("?"),
		).rejects.toThrow(/only the API key is left/u);
		expect(runOneShot).not.toHaveBeenCalled();
	});

	it("that fails is refused with why, and nothing is kept", async () => {
		runOneShot.mockRejectedValue(new Error("timed out"));
		const { quickText, remember } = world(profile({ bare: true }));
		const refused: unknown = await quickText
			.ask("?")
			.catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(Refusal);
		expect((refused as Refusal).message).toContain("timed out");
		expect((refused as Refusal).shown).toContain("別のプロファイル");
		expect(remember).not.toHaveBeenCalled();
	});

	it("that leaves no answer tells the person what was missing and what to do", async () => {
		runOneShot.mockResolvedValue({
			code: 0,
			signal: null,
			stdout: JSON.stringify([{ type: "system", subtype: "init" }]),
			stderr: "",
		});
		const { quickText } = world(profile({ bare: true }));
		const refused: unknown = await quickText
			.ask("?")
			.catch((error: unknown) => error);
		expect(refused).toBeInstanceOf(Refusal);
		expect((refused as Refusal).message).toContain("system/init");
		expect((refused as Refusal).shown).toBe(
			`プロファイル「Quick」での短い問いの実行に失敗しました。Claude Code の出力に答えが見つかりませんでした。プロファイルのコマンドが Claude Code をそのまま起動しているかを確かめ、Claude Code を更新してください。もう一度試しても続くときは、${purposePlace("quick_text")}で別のプロファイルを選んでください。`,
		);
	});
});

describe("a step on any other profile", () => {
	it("is a session of its own beside the leader, held, named and asked, then closed", async () => {
		const { quickText, did } = world(profile());
		expect(await quickText.ask("is it done?")).toBe(`answered by ${STARTED}`);
		expect(did).toEqual([
			"start quick for quick_text",
			`hold ${STARTED}`,
			"rename_agent",
			`queue ${TOLD}`,
			`close ${STARTED}`,
		]);
	});

	it("is refused in words while the leader's Workspace is not open", async () => {
		const { quickText, did } = world(profile(), {
			model: () =>
				fakeOf<AppModel>("AppModel", { orchestratorWorkspaceId: undefined }),
		});
		await expect(quickText.ask("?")).rejects.toThrow(/開いていません/u);
		expect(did).toEqual([]);
	});
});

it("no usable profile answers nothing", async () => {
	const { quickText } = world(profile(), {
		usability: picking(() => ({
			provider: "claude",
			reason: bothRead("its plan is out"),
		})),
	});
	expect(await quickText.ask("?")).toBeUndefined();
	// Who cannot go on without one is told why.
	await expect(quickText.reply("?")).rejects.toThrow(
		/its plan is out|no profile/u,
	);
});

describe("whether a step could be answered now", () => {
	const refused = (
		ports: Partial<QuickTextPorts>,
		one = profile(),
	): Refusal => {
		try {
			world(one, ports).quickText.ready();
		} catch (error) {
			if (error instanceof Refusal) return error;
		}
		throw new Error("it was not refused");
	};

	it("is said by a step that could be", () => {
		expect(() => {
			world(profile()).quickText.ready();
		}).not.toThrow();
		expect(() => {
			world(profile({ bare: true })).quickText.ready();
		}).not.toThrow();
	});

	it("names the setting where no profile is set", () => {
		const { message, shown } = refused({
			usability: picking(undefined, {}),
		});
		expect(message).toContain("[orchestrator.purposes] quick_text");
		expect(shown).toContain("「短い問いのプロファイル」");
	});

	it("says each profile that cannot be used, and why", () => {
		const { message, shown } = refused({
			usability: picking(() => ({
				provider: "claude",
				reason: { message: "5-hour 93%", shown: "5 時間枠 93%" },
			})),
		});
		expect(shown).toContain("quick: 5 時間枠 93%");
		expect(message).toContain("quick: 5-hour 93%");
	});

	it("is refused as the question itself would be", () => {
		expect(
			refused({
				model: () =>
					fakeOf<AppModel>("AppModel", { orchestratorWorkspaceId: undefined }),
			}).shown,
		).toContain("開いていません");
		expect(refused({}, profile({ bare: true, kind: "acp" })).message).toContain(
			"no one-shot mode",
		);
	});
});
