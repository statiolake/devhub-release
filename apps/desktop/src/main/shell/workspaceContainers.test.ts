/**
 * The Workspaces' containers as the person chooses them
 * (`workspaceContainers.ts`): what is said while one is built and when it
 * fails, and what DevHub remembers of one it started. What `docker` is asked
 * is `containers.test.ts`'s and `runtime/devcontainer.test.ts`'s.
 */

import { reachLines } from "../../model/reachLines.js";
import type { TrustBecause } from "../../model/trust.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppModel } from "../../model/appModel.js";
import { containerAttachment } from "../../model/container.js";
import type { ContainerRef } from "../../../../../packages/extension-api/devhub.js";
import type { Workspace } from "../../model/workspace.js";
import type { UserIntent } from "../../model/intents.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { errorWireAt, withDetail } from "../../model/failure.js";
import type {
	applyShutdownAction,
	reopenInContainer,
} from "../runtime/devcontainer.js";
import { portFailure } from "../terminal/ports.js";
import { noticeOf } from "./notices.js";
import { quietNotices } from "./notices.testKit.js";
import { questionsFor } from "../questions/questions.testKit.js";
import { bothRead } from "../../model/refusal.js";
import { THIS_MACHINE } from "../../model/machineId.js";
import { loneFolder } from "../../model/trust.testKit.js";

const CONFIG = "/home/user/app/.devcontainer/devcontainer.json";
const REF = { by: "devcontainer", configFile: CONFIG } as const;
const STARTED = "a".repeat(64);

const dockerFor = vi.fn(async () => ({
	machine: { names: {} },
	machineShown: (particle: string) => `このマシン${particle}`,
	containerShown: (name: string) => `このマシンのコンテナ ${name}`,
}));
const reopen = vi.fn<typeof reopenInContainer>();
const shutdown = vi.fn<typeof applyShutdownAction>();

vi.mock("../runtime/registry.js", async (original) => ({
	...(await original<typeof import("../runtime/registry.js")>()),
	dockerFor: () => dockerFor(),
	runtimeFor: () => ({ id: "local", home: async () => "/home/user" }),
}));
vi.mock("../runtime/devcontainer.js", async (original) => ({
	...(await original<typeof import("../runtime/devcontainer.js")>()),
	devContainerConfigsIn: async () => [CONFIG],
	reopenInContainer: (...input: Parameters<typeof reopenInContainer>) =>
		reopen(...input),
	applyShutdownAction: (...input: Parameters<typeof applyShutdownAction>) =>
		shutdown(...input),
}));

vi.mock("./containers.js", async (original) => ({
	...(await original<typeof import("./containers.js")>()),
	verifiedAttachment: async (
		_docker: unknown,
		{ ref }: { ref: ContainerRef },
	) => ({
		attachment: containerAttachment({ ref }),
		container: { name: "app-web-1", image: "example/web:2" },
	}),
}));

const { Containers } = await import("./workspaceContainers.js");

/** The containers of a model with one Workspace, `/home/user/app`. */
function world(
	trust: { trusted: boolean; onAsk?: boolean } = { trusted: true },
	answer?: Parameters<typeof questionsFor>[0],
) {
	const asking = questionsFor(answer);
	const askedTrust: {
		folder: string;
		because: TrustBecause | undefined;
	}[] = [];
	const model: AppModel = scratchModel();
	const workspace = localWorkspace("/home/user/app");
	model.addWorkspace(workspace);
	const notices = quietNotices();
	const dispatched: UserIntent[] = [];
	const containers = new Containers({
		model: () => model,
		dispatchOwn: (intent) => {
			dispatched.push(intent);
		},
		notices,
		questions: asking.questions,
		folderTrust: () => ({
			trustOf: async (_runtime, folder) => ({
				unit: loneFolder(folder),
				realFolder: folder,
				trusted: trust.trusted,
			}),
			askFolder: async (_of, folder, _asker, because) => {
				askedTrust.push({ folder, because });
				trust.trusted = trust.onAsk ?? false;
			},
		}),
		userDataPath: "/home/user/data",
	});
	return {
		model,
		workspace,
		notices,
		dispatched,
		containers,
		askedTrust,
		drawn: asking.drawn,
	};
}

/** `workspace` attached by `REF`, `startedId` the container DevHub started. */
function attach(model: AppModel, workspace: Workspace, startedId?: string) {
	const attachment = containerAttachment({ ref: REF, startedId });
	model.setWorkspaceContainer(workspace.id, attachment);
	return attachment;
}

beforeEach(() => {
	vi.clearAllMocks();
});

describe("a dev container being built", () => {
	it("is said for as long as it builds, and its failure in its own words, the log named", async () => {
		const { workspace, notices, dispatched, containers } = world();
		const shown = () => notices.board.toasts().map((toast) => toast.summary);
		const detail =
			"devcontainer up に失敗しました。ログ: /home/user/data/a.log";
		const during: string[][] = [];
		reopen.mockImplementation(async (request) => {
			request.onBuild?.(true);
			during.push(shown());
			throw portFailure("failed", { reason: bothRead(detail) });
		});
		const report = vi.spyOn(notices, "report");
		await containers.reopenWorkspaceInContainer(workspace.id);
		expect(during).toEqual([
			["このマシンで ~/app の Dev Container をビルドしています…"],
		]);
		expect(report.mock.calls).toEqual([
			[noticeOf(withDetail(errorWireAt("container_unavailable"), detail))],
		]);
		expect(shown()).toEqual(["そのコンテナを使用できませんでした。"]);
		expect(dispatched).toEqual([]);
	});

	it("writes its log under the profile's user data", async () => {
		const { workspace, containers } = world();
		reopen.mockResolvedValue({ kind: "declined" });
		await containers.reopenWorkspaceInContainer(workspace.id);
		expect(reopen.mock.calls[0]?.[0].logPath).toMatch(/^\/home\/user\/data\//u);
	});
});

describe("the first build of a dev container", () => {
	const NOTHING = { kind: "read", reaches: [] } as const;
	const REACHES = {
		kind: "read",
		reaches: [
			{ what: "command", value: "./prepare.sh --all" },
			{ what: "mount", value: "type=bind,source=/home/user/keys,target=/keys" },
			{ what: "privilege", value: "privileged" },
		],
	} as const;
	/** What of each is said. */
	const SAID: readonly (readonly [
		Parameters<
			Parameters<typeof reopenInContainer>[0]["confirmBuild"]
		>[0]["onMachine"],
		readonly string[],
	])[] = [
		[NOTHING, ["このフォルダとそのリポジトリだけ"]],
		[
			REACHES,
			[
				"先に実行するコマンド: ./prepare.sh --all",
				"コンテナに入れるもの: type=bind,source=/home/user/keys,target=/keys",
				"コンテナに与える権限: privileged",
			],
		],
		[{ kind: "unread" }, ["定義を JSON として読めないため"]],
	];
	/** Asks whether to build, as `reopenInContainer` does, and says the answer. */
	const building = (
		onMachine: Parameters<
			Parameters<typeof reopenInContainer>[0]["confirmBuild"]
		>[0]["onMachine"],
	) => {
		const answers: boolean[] = [];
		reopen.mockImplementation(async (request) => {
			answers.push(
				await request.confirmBuild({
					command: "devcontainer up",
					logPath: "/log",
					onMachine,
					changed: false,
					unread: [],
				}),
			);
			return { kind: "declined" };
		});
		return answers;
	};
	const first = () => Promise.resolve(0);

	it("says what it runs and reaches in a trusted folder, with no question more", async () => {
		const answers = building(REACHES);
		const { workspace, containers, drawn, askedTrust } = world(
			{ trusted: true },
			first,
		);
		await containers.reopenWorkspaceInContainer(workspace.id);
		expect(answers).toEqual([true]);
		expect(askedTrust).toEqual([]);
		expect(drawn).toHaveLength(1);
		const reach = drawn[0]?.facts?.reach;
		expect(reachLines(reach!)).toEqual(
			expect.arrayContaining([...SAID[1]![1]]),
		);
		expect(reach?.quiet).toBeUndefined();
		expect(drawn[0]?.facts?.more).toEqual([
			{ label: "コマンド", values: ["devcontainer up"] },
			{ label: "ログ", values: ["/log"] },
		]);
	});

	it("tells what is run and given before the rest, each value whole and by itself", async () => {
		building({
			kind: "read",
			reaches: [
				{ what: "variable", value: "HOME" },
				{ what: "context", value: ".." },
				{ what: "feature", value: "example.com/feature:1" },
				{ what: "argument", value: "-v" },
				{ what: "argument", value: "/:/host" },
				{ what: "command", value: "./prepare.sh" },
			],
		});
		const { workspace, containers, drawn } = world({ trusted: true }, first);
		await containers.reopenWorkspaceInContainer(workspace.id);
		const facts = drawn[0]?.facts?.reach?.facts;
		expect(facts?.map(({ values }) => values)).toEqual([
			["./prepare.sh"],
			["-v", "/:/host"],
			["example.com/feature:1"],
			[".."],
			["HOME"],
		]);
		expect(facts?.[2]?.note).toContain("読み取れません");
	});

	it.each(SAID)(
		"is not built in a folder the person does not trust: %j",
		async (onMachine, said) => {
			const answers = building(onMachine);
			const { workspace, containers, drawn, askedTrust, notices } = world(
				{ trusted: false },
				first,
			);
			await containers.reopenWorkspaceInContainer(workspace.id);
			expect(answers).toEqual([]);
			expect(drawn).toEqual([]);
			expect(askedTrust).toHaveLength(1);
			expect(askedTrust[0]?.folder).toBe("/home/user/app");
			const because = reachLines(askedTrust[0]!.because!.reach).join("\n");
			for (const line of said) expect(because).toContain(line);
			expect(JSON.stringify(notices.board.history())).toContain(
				"信頼していないため",
			);
			for (const line of said)
				expect(JSON.stringify(notices.board.history())).toContain(line);
		},
	);

	it("is built once the person trusts the folder", async () => {
		const answers = building(REACHES);
		const { workspace, containers } = world(
			{ trusted: false, onAsk: true },
			first,
		);
		await containers.reopenWorkspaceInContainer(workspace.id);
		expect(answers).toEqual([true]);
	});
});

describe("a container an extension attaches", () => {
	const WEB = { by: "name", name: "app-web-1" } as const;

	it("is attached once the person agrees, told which it is and what it takes the place of", async () => {
		const { model, workspace, dispatched, containers } = world();
		attach(model, workspace);
		const asked: string[] = [];
		const answer = (yes: boolean) => async (question: string) => {
			asked.push(question);
			return yes;
		};
		expect(
			await containers.attachContainerRef(workspace.id, WEB, answer(false)),
		).toBe(false);
		expect(dispatched).toEqual([]);
		for (const part of ["~/app", "app-web-1", "example/web:2", CONFIG])
			expect(asked[0]).toContain(part);
		expect(
			await containers.attachContainerRef(workspace.id, WEB, answer(true)),
		).toBe(true);
		expect(dispatched).toEqual([
			{
				type: "set_workspace_container",
				workspaceId: workspace.id,
				container: containerAttachment({ ref: WEB }),
			},
		]);
	});

	it("is not asked about when the Workspace has it already", async () => {
		const { model, workspace, containers } = world();
		attach(model, workspace);
		const agreed = vi.fn(async () => false);
		expect(await containers.attachContainerRef(workspace.id, REF, agreed)).toBe(
			true,
		);
		expect(agreed).not.toHaveBeenCalled();
	});
});

describe("Scratch", () => {
	it("is given no container, and no machine is asked", async () => {
		const { model, dispatched, containers } = world();
		const scratch = model.scratchWorkspaceId;
		await containers.chooseWorkspaceContainer(scratch);
		await containers.reopenWorkspaceInContainer(scratch);
		await containers.attachContainerRef(scratch, REF, async () => true);
		expect(dockerFor).not.toHaveBeenCalled();
		expect(dispatched).toEqual([]);
	});
});

describe("a container DevHub started", () => {
	const started = {
		machine: THIS_MACHINE,
		root: "/home/user/app",
		ref: REF,
		containerId: STARTED,
	};

	it("is remembered by the Workspace attached to it, once", () => {
		const { model, workspace, dispatched, containers } = world();
		containers.rememberContainerStarted(started);
		expect(dispatched).toEqual([]);
		attach(model, workspace);
		containers.rememberContainerStarted(started);
		expect(dispatched).toEqual([
			{
				type: "set_workspace_container",
				workspaceId: workspace.id,
				container: containerAttachment({ ref: REF, startedId: STARTED }),
			},
		]);
		attach(model, workspace, STARTED);
		containers.rememberContainerStarted(started);
		expect(dispatched).toHaveLength(1);
	});

	it("is stopped with its Workspace, the other Workspaces' containers told; one DevHub did not start is not", async () => {
		const { model, workspace, containers } = world();
		const other = localWorkspace("/home/user/other");
		model.addWorkspace(other);
		attach(model, other);
		await containers.shutDownContainer(
			workspace.id,
			workspace.location,
			attach(model, workspace),
		);
		expect(shutdown).not.toHaveBeenCalled();
		const attachment = attach(model, workspace, STARTED);
		await containers.shutDownContainer(
			workspace.id,
			workspace.location,
			attachment,
		);
		expect(shutdown.mock.calls.map(([, input]) => input)).toEqual([
			{
				folder: "/home/user/app",
				attachment,
				others: [{ folder: "/home/user/other", ref: REF }],
			},
		]);
	});

	it("that cannot be stopped is said, and the close goes on", async () => {
		const { model, workspace, notices, containers } = world();
		shutdown.mockRejectedValue(
			portFailure("failed", { reason: bothRead("exit 1") }),
		);
		await containers.shutDownContainer(
			workspace.id,
			workspace.location,
			attach(model, workspace, STARTED),
		);
		expect(notices.board.history()).toHaveLength(1);
	});
});
