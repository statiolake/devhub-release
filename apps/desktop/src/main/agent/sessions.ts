/**
 * An Agent is a PTY DevHub keeps running (`pty/ptyServer.ts`): its program
 * — a terminal Agent's CLI, a GUI Agent's host — started, read, typed into
 * and ended through the PTY server of the machine its Workspace is on. This
 * file knows nothing of the server under it (`pty/boundary.test.ts`).
 *
 * - **Launch** starts one PTY whose program is the Agent. The PTY ends when
 *   its program does, so the Agent's own lifetime is the PTY's and nothing
 *   has to be told about it.
 * - **Reconcile** lists the running PTYs. An id in the list is alive; an id
 *   the model has and the list does not is an Agent that ended. That is the
 *   only signal, so there is no second answer to disagree with it.
 * - **Terminate** ends that exact PTY, by the server's exact-record rule.
 * - **Respawn** runs the Agent's command again in its own PTY, so a terminal
 *   Agent's CLI is restarted without its PTY ever ending.
 *
 * A PTY that outlives a crash of DevHub is found again by the next launch's
 * round, which is what makes an Agent outlive DevHub.
 */

import {
	CancellationToken,
	type AgentSessionCommand,
	type AgentTerminalTarget,
} from "../terminal/ports.js";
import type { PtyServer, PtySpec } from "../pty/ptyServer.js";
import type { KeyStroke } from "../pane/ports.js";
import type { AgentScreen } from "./detect/detector.js";
import type { RuntimeId } from "../runtime/runtime.js";

/** One Agent, as the runtime needs to see it to start it. */
export interface AgentLaunchSpec extends AgentTerminalTarget {
	readonly command: AgentSessionCommand;
	/**
	 * What its PTY runs: the CLI a terminal Agent is viewed as, or a GUI
	 * Agent's host, whose protocol runs over pipes and which nothing views.
	 */
	readonly runs: "cli" | "host";
}

/** One live Agent session, as reconciliation reports it. */
export interface LiveAgentSession {
	readonly agentId: string;
	readonly workspaceId: string;
	/** When this Agent's program last wrote, to the second. */
	readonly activity: string | undefined;
}

export class AgentSessions {
	readonly #serverFor: (machine: RuntimeId) => Promise<PtyServer>;
	/**
	 * Agents whose launch has not finished.
	 *
	 * Between the row appearing and the session existing there is a window in
	 * which the reconciler would find nothing and correctly conclude "not
	 * running" from a snapshot that is simply early. Herdr answered this
	 * statistically — three consecutive absent rounds — which also delayed
	 * every *real* exit by a second. Naming the window exactly costs one set
	 * and lets an exit be reported on the very next round, which is what the
	 * sidebar is for.
	 */
	readonly #launching = new Set<string>();

	/** `serverFor`: each machine's PTY server (`pty/ptyServer.ts`). */
	constructor(serverFor: (machine: RuntimeId) => Promise<PtyServer>) {
		this.#serverFor = serverFor;
	}

	/**
	 * Whether Agents can run on one machine.
	 *
	 * Per machine, because it is a fact about a machine: a host with no PTY
	 * server is not a DevHub that cannot run Agents, it is one machine that
	 * cannot, and the Workspaces on every other machine are unaffected.
	 */
	async availableOn(machine: RuntimeId): Promise<boolean> {
		return (await this.#serverFor(machine)).available;
	}

	/**
	 * Start one Agent and do not return until its PTY runs. A launch that
	 * throws leaves nothing behind to clean up: the PTY server makes a PTY
	 * whole or not at all.
	 */
	async launch(
		spec: AgentLaunchSpec,
		cancel = new CancellationToken(),
	): Promise<void> {
		this.#launching.add(spec.agentId);
		try {
			await (await this.#serverFor(spec.machine)).spawn(ptyOf(spec), cancel);
		} finally {
			this.#launching.delete(spec.agentId);
		}
	}

	/**
	 * Start an Agent's command again in the PTY it runs in — a terminal
	 * Agent's Restart Session. The PTY is kept, so the Agent stays listed
	 * throughout; it counts as launching meanwhile all the same, so a round
	 * that reads the server mid-way cannot call it ended.
	 */
	async respawn(
		spec: AgentLaunchSpec,
		cancel = new CancellationToken(),
	): Promise<void> {
		this.#launching.add(spec.agentId);
		try {
			await (await this.#serverFor(spec.machine)).respawn(ptyOf(spec), cancel);
		} finally {
			this.#launching.delete(spec.agentId);
		}
	}

	/** True while this Agent's session is still being created. */
	isLaunching(agentId: string): boolean {
		return this.#launching.has(agentId);
	}

	/** Every Agent running on one machine right now. */
	async list(
		machine: RuntimeId,
		cancel = new CancellationToken(),
	): Promise<LiveAgentSession[]> {
		return (await this.round(machine, [], cancel)).live;
	}

	/**
	 * One reconcile round: which Agents are alive, and the screens asked for,
	 * from one look at the server (`PtyServer.round`). The screens to read are
	 * decided by the caller from the *previous* round's activity, because a
	 * round has to be composed before it runs — one round of lag, in exchange
	 * for one look instead of one per Agent.
	 */
	async round(
		machine: RuntimeId,
		captureIds: readonly string[],
		cancel = new CancellationToken(),
	): Promise<{
		readonly live: LiveAgentSession[];
		readonly screens: ReadonlyMap<string, AgentScreen>;
	}> {
		const listing = await (
			await this.#serverFor(machine)
		).list(captureIds, cancel);
		// An Agent's PTY goes with its program, so a PTY that is listed with
		// its program ended is not an Agent's and is not taken for a live one;
		// nor is a Workspace terminal's.
		const live = listing.ptys
			.filter((one) => one.kind !== "terminal" && one.exited === undefined)
			.map((one) => ({
				agentId: one.id,
				workspaceId: one.workspaceId,
				activity: one.activity,
			}));
		const screens = new Map<string, AgentScreen>();
		for (const [agentId, text] of listing.screens) {
			screens.set(agentId, {
				agentId,
				screen: text.screen,
				oscTitle: text.title,
				oscProgress: "",
			});
		}
		return { live, screens };
	}

	/**
	 * Send one Agent a block of text, as though a person had pasted it and
	 * pressed Return: `interrupts` presses Escape first, to stop a turn under
	 * way. The text goes bracketed whatever the CLI said it reads, and the
	 * Return is a key of its own a moment later (`PASTE_SUBMIT_DELAY_MS`):
	 * a TUI that times bursts reads a Return in the burst as a newline.
	 *
	 * The decision to send is not made here — see `injection.ts` for the rule
	 * about which screens may be typed into. This is only the delivery.
	 */
	async inject(
		machine: RuntimeId,
		agentId: string,
		text: string,
		interrupts = false,
		cancel = new CancellationToken(),
	): Promise<void> {
		if (text.trim().length === 0)
			throw new Error("an empty message is not sent");
		const server = await this.#serverFor(machine);
		const pause = () =>
			new Promise((resolve) => setTimeout(resolve, PASTE_SUBMIT_DELAY_MS));
		if (interrupts) {
			await server.input(agentId, { kind: "keys", keys: [ESCAPE] }, cancel);
			// The CLI takes a moment to leave the turn; text typed before then
			// is read as part of the turn it was stopping.
			await pause();
			cancel.check();
		}
		const body = text.replaceAll(/\r\n|\n/gu, "\r");
		await server.input(
			agentId,
			{ kind: "text", text: `\u001b[200~${body}\u001b[201~` },
			cancel,
		);
		await pause();
		cancel.check();
		await server.input(agentId, { kind: "keys", keys: [RETURN] }, cancel);
	}

	/** The pid of the process an Agent's PTY runs: its command, and so its CLI's. */
	async panePid(
		machine: RuntimeId,
		agentId: string,
		cancel = new CancellationToken(),
	): Promise<number> {
		const listing = await (await this.#serverFor(machine)).list([], cancel);
		const pty = listing.ptys.find((one) => one.id === agentId);
		if (pty === undefined || !(pty.pid > 0))
			throw new Error(`Agent ${agentId} has no program running`);
		return pty.pid;
	}

	/**
	 * End one Agent's PTY. One already gone is not a failure: the caller asked
	 * for it to be stopped, and it is stopped. One by that id that is not
	 * DevHub's to end throws, because it must stay intact.
	 */
	async terminate(
		machine: RuntimeId,
		agentId: string,
		cancel = new CancellationToken(),
	): Promise<void> {
		await (await this.#serverFor(machine)).kill(agentId, cancel);
	}
}

function ptyOf(spec: AgentLaunchSpec): PtySpec {
	return {
		id: spec.agentId,
		owner: {
			kind: spec.runs === "host" ? "agent-host" : "agent",
			agentId: spec.agentId,
		},
		workspaceId: spec.workspaceId,
		root: spec.root,
		command: spec.command,
		// An Agent's row goes the moment its program does.
		keepAfterExit: false,
	};
}

const ESCAPE = keyStroke("Esc");
const RETURN = keyStroke("CR");

function keyStroke(name: string): KeyStroke {
	return {
		spelled: `<${name}>`,
		ctrl: false,
		alt: false,
		shift: false,
		key: { name },
	};
}

/**
 * How long to wait between finishing a paste and pressing Return, and
 * between an interrupting Escape and the text.
 *
 * Not a guess, and not the "about a second" it feels like it should be. A TUI
 * that does not receive the bracketed-paste markers — some terminals never
 * send them — has to work out for itself whether a fast run of characters was
 * typed or pasted, and it does that on a timer. Codex's is in the open:
 * `PASTE_ENTER_SUPPRESS_WINDOW` in `tui/src/bottom_pane/paste_burst.rs` is
 * 120ms, and while that window is open a Return *inserts a newline instead of
 * submitting*. Worse for a multi-line instruction, each newline that lands
 * during the burst re-arms the window, so it runs from the last line rather
 * than the first — which is exactly the report: the text arrived, the Return
 * only added a blank line, and nothing was sent.
 *
 * So the wait has to clear that window with room for scheduling jitter, and
 * nothing is gained by making it longer: this is a race against a heuristic,
 * not against the Agent. Twice the documented window is the value, and when
 * the markers *do* arrive it costs a quarter second and changes nothing —
 * Codex clears its burst state outright on an explicit paste.
 */
export const PASTE_SUBMIT_DELAY_MS = 250;
