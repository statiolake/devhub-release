/**
 * Signing in to one of a GUI Agent's MCP servers: the CLI's own `<cli> mcp
 * login <server>`, run by DevHub on the Agent's machine and shown in the MCP
 * panel as it goes (`docs/agent-gui.md`, "MCP servers (`/mcp`)"). Neither CLI
 * has a way to run the flow from inside a structured session.
 *
 * It runs on a pseudo-terminal, with `TERM=dumb`: what reads the output is not
 * a terminal emulator, and saying so keeps a CLI from drawing for one.
 */

import { withoutEscapes } from "../../../model/terminalEscapes.js";
import { programEnded, succeeded } from "../../../model/endedWords.js";
import {
	withSecretReader,
	type ProfileProcess,
} from "../../secrets/secretLaunch.js";
import { Buffer } from "node:buffer";
import type { McpSignIn } from "../../../model/conversation.js";
import { findUrls } from "../../../model/urlText.js";
import type { LoopbackForward, Runtime } from "../../runtime/runtime.js";
import type { Pty } from "../../terminal/pty.js";
import { failureReason } from "../../failureReason.js";
import { isLoopbackHost } from "../../../model/webHost.js";

export type SignInMachine = Pick<
	Runtime,
	"environment" | "spawnPty" | "forwardLoopbackPort"
>;

export interface SignInPlan extends Readonly<ProfileProcess> {
	readonly machine: SignInMachine;
	/** Never its arguments. */
	readonly program: string;
	readonly cwd: string;
	readonly server: string;
	/** Told every change of how the sign-in stands, the last one included. */
	readonly show: (signIn: McpSignIn) => void;
	/**
	 * Have the Agent's CLI reconnect the server with the new credentials. A
	 * failure of it is the sign-in's to say.
	 */
	readonly signedIn: () => Promise<void>;
}

/**
 * Wide enough that no authorization URL wraps: a CLI that breaks its lines
 * at the terminal's width would otherwise put a newline in the middle of it.
 */
const COLUMNS = 4096;

// eslint-disable-next-line no-control-regex -- the control characters a text view drops
const CONTROLS = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/gu;

/**
 * What a terminal program printed, as the text a person would read on the
 * terminal: escapes gone, and a line a carriage return went back over is
 * what was written over it last.
 */
export function terminalText(printed: string): string {
	return withoutEscapes(printed)
		.replace(/\r\n/gu, "\n")
		.split("\n")
		.map((line) => {
			const parts = line.split("\r").filter((part) => part.length > 0);
			return (parts.at(-1) ?? "").replace(CONTROLS, "");
		})
		.join("\n");
}

/**
 * The port an authorization URL in `text` has the browser come back to. The
 * first such URL decides.
 */
export function callbackPort(text: string): number | undefined {
	for (const { text: found } of findUrls(text)) {
		if (!URL.canParse(found)) continue;
		const uri = new URL(found).searchParams.get("redirect_uri");
		if (uri === null || !URL.canParse(uri)) continue;
		const redirect = new URL(uri);
		if (!isLoopbackHost(redirect.hostname) || redirect.port === "") continue;
		return Number(redirect.port);
	}
	return undefined;
}

/**
 * One run of the command, started as it is made. `finished` never rejects:
 * whatever stopped the run is its `failure`, in the panel.
 */
export class McpSignInRun {
	readonly server: string;
	readonly finished: Promise<McpSignIn>;

	readonly #plan: SignInPlan;
	#state: McpSignIn;
	#printed = "";
	#pty: Pty | undefined;
	#cancelled = false;
	#forward: Promise<LoopbackForward | undefined> | undefined;

	constructor(plan: SignInPlan) {
		this.#plan = plan;
		this.server = plan.server;
		this.#state = {
			server: plan.server,
			phase: "running",
			output: "",
			callback: undefined,
			failure: undefined,
		};
		plan.show(this.#state);
		this.finished = this.#run();
	}

	get state(): McpSignIn {
		return this.#state;
	}

	input(text: string): void {
		const pty = this.#pty;
		if (pty === undefined || this.#state.phase !== "running") {
			throw new Error(
				`the sign-in to ${this.server} is not running, so it takes nothing typed`,
			);
		}
		pty.write(Buffer.from(`${text}\r`, "utf8"));
	}

	cancel(): void {
		if (this.#state.phase !== "running") return;
		this.#cancelled = true;
		this.#pty?.kill();
	}

	#show(patch: Partial<McpSignIn>): void {
		this.#state = { ...this.#state, ...patch };
		this.#plan.show(this.#state);
	}

	async #run(): Promise<McpSignIn> {
		const plan = this.#plan;
		const failures: string[] = [];
		let exitCode: number | undefined;
		try {
			exitCode = await this.#command();
		} catch (failure: unknown) {
			failures.push(
				failureReason(failure, "an MCP server's sign-in did not run"),
			);
		}
		try {
			await this.#closeForward();
		} catch (failure: unknown) {
			failures.push(
				failureReason(failure, "an MCP sign-in's forward was not closed"),
			);
		}
		const ended = { code: exitCode ?? null, signal: null };
		if (failures.length === 0 && !succeeded(ended)) {
			failures.push(
				this.#cancelled
					? "サインインは取り消されました。"
					: `${programEnded(`\`${plan.program} mcp login ${plan.server}\``, ended)}。`,
			);
		}
		if (failures.length > 0) {
			this.#show({ phase: "failed", failure: failures.join(" ") });
			return this.#state;
		}
		try {
			await plan.signedIn();
		} catch (failure: unknown) {
			this.#show({
				phase: "succeeded",
				failure: `サインインしましたが、サーバーに再接続できませんでした: ${failureReason(failure, "an MCP server was not connected again")}`,
			});
			return this.#state;
		}
		this.#show({ phase: "succeeded" });
		return this.#state;
	}

	async #command(): Promise<number | undefined> {
		const plan = this.#plan;
		const env = {
			...(await plan.machine.environment()),
			...plan.env,
			TERM: "dumb",
			NO_COLOR: "1",
		};
		if (this.#cancelled) return undefined;
		const [file, ...args] = withSecretReader(
			[plan.program, "mcp", "login", plan.server],
			plan.secrets,
		);
		const pty = plan.machine.spawnPty({
			file: file!,
			args,
			cwd: plan.cwd,
			cols: COLUMNS,
			rows: 40,
			pixelWidth: 0,
			pixelHeight: 0,
			env,
		});
		this.#pty = pty;
		const exited = new Promise<number | undefined>((resolve) => {
			pty.onExit(resolve);
		});
		// A character may be cut by a read: its first bytes wait for the rest.
		const decoder = new TextDecoder();
		pty.onData((bytes) => {
			this.#printed += decoder.decode(bytes, { stream: true });
			this.#show({ output: terminalText(this.#printed) });
			this.#forwardOnce();
		});
		return exited;
	}

	#forwardOnce(): void {
		if (this.#forward !== undefined) return;
		const port = callbackPort(this.#state.output);
		if (port === undefined) return;
		this.#forward = this.#plan.machine.forwardLoopbackPort(port).then(
			(forward) => {
				if (forward.to !== undefined) {
					this.#show({
						callback: { kind: "forwarded", port, to: forward.to },
					});
				}
				return forward;
			},
			(failure: unknown) => {
				// The redirect URL can still be pasted at the command's prompt, and the
				// panel says so.
				this.#show({
					callback: {
						kind: "unforwarded",
						port,
						reason: failureReason(
							failure,
							"an MCP sign-in's port was not forwarded",
						),
					},
				});
				return undefined;
			},
		);
	}

	async #closeForward(): Promise<void> {
		const forward = await this.#forward;
		await forward?.close();
	}
}
