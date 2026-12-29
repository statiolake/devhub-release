import { workspaceId, agentId as parseAgentId } from "../../model/ids.js";
import { workspaceRoot } from "../../model/location.js";
import { anAgentId, aWorkspaceId } from "../../model/ids.testKit.js";
import { randomUUID } from "node:crypto";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { defaultConfig } from "../../model/config.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { AppModel } from "../../model/appModel.js";
import { MAX_CLIPBOARD_BYTES } from "../cli/protocol.js";
import { settledCaller, type Connected } from "../cli/whoConnected.js";
import { tellCaller } from "../cli/tell/caller.js";
import { setup, workspace } from "../cli/tell/service.testKit.js";
import type { AskForAgent } from "./askedAgent.js";
import type { CliRequestsPorts } from "./cliRequests.js";
import { Refusal } from "../../model/refusal.js";
import { quietNotices } from "./notices.testKit.js";
import { THIS_MACHINE, machineOfHost } from "../../model/machineId.js";

let held = "";
const writeText = vi.fn(async (text: string) => {
	held = text;
});
vi.mock("../electron.js", () => ({
	electron: {
		clipboard: {
			readText: async () => held,
			writeText: (text: string) => writeText(text),
		},
	},
}));

const { CliRequests } = await import("./cliRequests.js");

function requests(remoteRead: boolean) {
	const config = defaultConfig();
	const model = scratchModel();
	return new CliRequests({
		config: () => ({
			...config,
			terminal: { ...config.terminal, remote_clipboard_read: remoteRead },
		}),
		model: () => model,
		notices: quietNotices(),
	} as Partial<CliRequestsPorts> as CliRequestsPorts);
}

beforeEach(() => {
	held = "";
	writeText.mockClear();
});

describe("`devhub clipboard`", () => {
	it("leaves the clipboard as it is when the text is there already", async () => {
		held = "same";
		await requests(false).clipboardWrite("same");
		expect(writeText).not.toHaveBeenCalled();
		await requests(false).clipboardWrite("other");
		expect(held).toBe("other");
	});

	it("reads it here, and on a host only where the settings allow it", async () => {
		held = "text";
		expect(await requests(false).clipboardRead(THIS_MACHINE)).toBe("text");
		await expect(
			requests(false).clipboardRead(machineOfHost("host")),
		).rejects.toThrow("remote_clipboard_read = false");
		expect(await requests(true).clipboardRead(machineOfHost("host"))).toBe(
			"text",
		);
	});

	it("does not send more than the socket carries", async () => {
		held = "x".repeat(MAX_CLIPBOARD_BYTES + 1);
		await expect(requests(false).clipboardRead(THIS_MACHINE)).rejects.toThrow(
			"16 MB",
		);
	});
});

describe("`devhub --agent`", () => {
	const ROOT = realpathSync(mkdtempSync(join(tmpdir(), "devhub-agent-")));
	afterAll(() => {
		rmSync(ROOT, { recursive: true });
	});
	const AGENT = anAgentId("aaaa1111-0000");
	const WORKSPACE = aWorkspaceId(randomUUID());

	/** What `devhub --agent` starts, asked by `connected`, whatever its environment says. */
	function starts() {
		const { service, ports } = setup();
		ports.spaces[0] = workspace({
			id: workspaceId(WORKSPACE),
			root: workspaceRoot(ROOT),
		});
		const model = new AppModel(localWorkspace(ROOT, WORKSPACE));
		const asked: AskForAgent[] = [];
		const waited: string[] = [];
		/** What the start is told to tell the command by (`AskedAgents.ask`). */
		const told: unknown[] = [];
		const held = () => undefined;
		/** What the wait for the Workspace's panes ends with. */
		const wait: { refused?: Refusal } = {};
		const cli = new CliRequests({
			config: defaultConfig,
			model: () => model,
			notices: quietNotices(),
			bringToFront: () => undefined,
			panes: () => ({
				free: (id, act) => {
					waited.push(`${id} ${act}`);
					return wait.refused === undefined
						? Promise.resolve()
						: Promise.reject(wait.refused);
				},
			}),
			askedAgents: () => ({
				ask: (start, _context, _asked, held) => {
					asked.push(start);
					told.push(held);
					return Promise.resolve({
						id: parseAgentId(randomUUID()),
						started: Promise.resolve({
							kind: "noop" as const,
							snapshot: model.snapshot(),
						}),
					});
				},
			}),
			cliTell: () => ({
				caller: ({ origin, machine }) =>
					Promise.resolve(
						settledCaller(
							tellCaller({ origin, machine }),
							connected,
							() => WORKSPACE,
						),
					),
				run: (command, caller) => service.run(command, caller),
			}),
		} as Partial<CliRequestsPorts> as CliRequestsPorts);
		let connected: Connected = { kind: "elsewhere" };
		return {
			ports,
			asked,
			waited,
			wait,
			told,
			held,
			by: (who: Connected, args: string[] = [], profileId = "claude") => {
				connected = who;
				return cli.addAgent(
					{ kind: "add-agent", profileId, args, cwd: ROOT },
					THIS_MACHINE,
					{ gone: new AbortController().signal, held },
					undefined,
				);
			},
		};
	}

	const own = { kind: "agent", agentId: AGENT } as const;

	it("is `agent new` for an Agent's process, whatever its environment leaves out: recorded as that Agent's, and nothing selected", async () => {
		const { by, ports, asked } = starts();
		await by(own);
		expect(ports.calls).toContain(`create ${WORKSPACE} claude gui`);
		expect(ports.calls).toContain(`meta new-agent parent ${AGENT}`);
		expect(asked).toEqual([]);
	});

	it("takes no arguments for the CLI from an Agent, nor from who is not known to be the person", async () => {
		const { by, ports, asked } = starts();
		for (const who of [
			own,
			{ ...own, opened: true },
			{ kind: "terminal", others: true },
			{ kind: "elsewhere" },
		] as const)
			await expect(by(who, ["--model", "x"])).rejects.toThrow(
				/^エージェントは、始めるエージェントの CLI に引数を渡せません|^始めるエージェントの CLI に引数を渡すのは、マスターが/u,
			);
		await expect(
			by({ kind: "unknown", reason: "why" }, ["--model", "x"]),
		).rejects.toThrow("確かめられなかった");
		expect(ports.calls).toEqual([]);
		expect(asked).toEqual([]);
	});

	it("refuses the Orchestrator's side what `agent new --unmanaged` refuses it, naming `agent new`", async () => {
		const { by, ports } = starts();
		await ports.manageAgent(AGENT);
		ports.calls.length = 0;
		await expect(by(own)).rejects.toThrow(
			/--managed を付けてください[\s\S]*devhub --tell agent new --workspace .* --unmanaged と同じ開始です/u,
		);
		expect(ports.calls).toEqual([]);
	});

	it("is the person's New Agent in a terminal of their own, with any arguments, and without them wherever no Agent is named", async () => {
		const { by, ports, asked } = starts();
		await by({ kind: "terminal" }, ["--model", "x"]);
		await by({ kind: "elsewhere" });
		expect(asked.map((one) => one.extraArgs)).toEqual([["--model", "x"], []]);
		expect(asked[0]!.focus).toBeUndefined();
		expect(ports.calls).toEqual([]);
	});

	it("waits for the panes another Agent's start has before it asks for one, and asks for none when it is given up", async () => {
		const { by, asked, waited, wait } = starts();
		wait.refused = new Refusal("取りやめられました。");
		await expect(by({ kind: "terminal" })).rejects.toThrow("取りやめられ");
		expect(waited).toEqual([`${WORKSPACE} エージェントを始める`]);
		expect(asked).toEqual([]);
	});

	it("tells the command what the start of its Agent waits for", async () => {
		const { by, told, held } = starts();
		await by({ kind: "terminal" });
		expect(told).toEqual([held]);
	});

	it("names the profiles there are when the one asked for is not", async () => {
		await expect(
			starts().by({ kind: "terminal" }, [], "nobody"),
		).rejects.toThrow(
			"「nobody」というエージェントプロファイルはありません。設定にあるプロファイルは",
		);
	});
});
