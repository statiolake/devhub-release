/**
 * The Agents' launches (`AgentAdapter.launch`): a launch effect becomes the
 * command of a PTY on the Workspace's machine (`main/agent/sessions.ts`): the
 * profile's as `AgentHosts` puts it together; a GUI Agent's
 * host, or the person's own command. What takes the place of a program an
 * Agent's PTY runs already is started by the same steps (`startAgain`).
 *
 * An Agent is in the model before its launch: until it has started, what is
 * said to it waits here (`untilStarted`), and closing it ends the launch and
 * undoes it (`close`).
 */

import { openAgentIds } from "./openIds.js";
import { machineOf } from "./workspaceMachines.js";
import { isThisMachine } from "../../model/machineId.js";
import type { MachineId } from "../../model/machineId.js";
import type { Workspace } from "../../model/workspace.js";
import type { SessionId, AgentId, WorkspaceId } from "../../model/ids.js";
import type { AgentProfile } from "../../model/agentProfile.js";
import type { AgentLaunchResult } from "../../model/intents.js";
import { failureText, reasonOf } from "../../model/failure.js";
import { seedJournal } from "../agent/conversation/hostCommand.js";
import type { ConversationRegistry } from "../agent/conversation/registry.js";
import { sessionHistory } from "../agent/conversation/resume.js";
import {
	resumedSession,
	resumedWord,
} from "../agent/conversation/sessionArgs.js";
import type { AgentSessions } from "../agent/sessions.js";
import { signInReason, untilSignInStands } from "../runtime/tailscaleCheck.js";
import { failureWithoutLinks } from "../../model/withoutLinks.js";
import { CancellationToken } from "../terminal/ports.js";
import type { AgentLaunchSays } from "./adapters.js";
import { portRefusal } from "./agentFailure.js";
import type { AgentHosts, AgentPlace } from "./agentHosts.js";
import type { AgentWiringOptions } from "./agentWiring.js";
import { WorkspaceNotOpen } from "../../model/notOpen.js";
import { Refusal } from "../../model/refusal.js";

export type AgentStartsOptions = Pick<
	AgentWiringOptions,
	| "carriedInto"
	| "earlierRuns"
	| "locateProfile"
	| "machineRuntime"
	| "model"
	| "report"
>;

/** The parts of the wiring a launch is made with. */
export interface AgentStartsParts {
	readonly sessions: AgentSessions;
	readonly registry: ConversationRegistry;
	readonly hosts: AgentHosts;
}

/**
 * One Agent's launch: from the model having it to it having started or being
 * closed, through as many tries as that takes.
 */
interface StartUnderWay {
	/** Resolves once it has started; refused when its Agent is closed first. */
	readonly started: Promise<void>;
	readonly markStarted: () => void;
	/** Its Agent was closed: the try under way ends, and what it made goes. */
	readonly closed: CancellationToken;
	/** The machine its last try was on; undefined before the first. */
	machine: MachineId | undefined;
	/** The last try, however it ended. */
	running: Promise<unknown>;
	/** Its state directory there, once made; undefined: nothing to remove. */
	directory: string | undefined;
	/** A session was asked for there, and may be there. */
	session: boolean;
	/**
	 * An earlier run of DevHub launched it (`AgentAsk.earlierRun`), and nobody
	 * knows how far it got: a session and a state directory may be there.
	 */
	left: boolean;
}

export class AgentStarts {
	readonly #options: AgentStartsOptions;
	readonly #sessions: AgentSessions;
	readonly #registry: ConversationRegistry;
	readonly #hosts: AgentHosts;
	/**
	 * The Agents in the model that have not started: their launch is under
	 * way, or failed. Each is on screen from the ask, saying how far it is
	 * (`Agent.launch`), and what is said to it meanwhile waits for `started`.
	 */
	readonly #starts = new Map<AgentId, StartUnderWay>();

	constructor(options: AgentStartsOptions, parts: AgentStartsParts) {
		this.#options = options;
		this.#sessions = parts.sessions;
		this.#registry = parts.registry;
		this.#hosts = parts.hosts;
	}

	/** Launch an Agent the model has; asked again for one whose launch failed. */
	async launch(
		workspaceId: WorkspaceId,
		agentId: AgentId,
		profile: AgentProfile,
		place: Promise<Workspace>,
		says: AgentLaunchSays,
	): Promise<AgentLaunchResult> {
		const entry = this.#startFor(agentId);
		const closed = new Promise<"closed">((resolve) =>
			entry.closed.onCancelled(() => resolve("closed")),
		);
		try {
			const machine = machineOf(this.#options.model(), workspaceId);
			if (machine === undefined) {
				throw new WorkspaceNotOpen(workspaceId, { of: "このエージェント" });
			}
			const start = async () => {
				const at = await place;
				entry.closed.check();
				// A try before this one may have got as far as its machine.
				await this.#undo(agentId, entry);
				entry.machine = machine;
				return this.#startAgent(
					machine,
					at.id,
					agentId,
					profile,
					at.root,
					entry,
				);
			};
			const running = start();
			entry.running = running;
			// Its first answer is what says the machine is there; one that
			// does not answer is the launch's own failure.
			if (!isThisMachine(machine))
				this.#options
					.machineRuntime(machine)
					.home()
					.then(
						() => says.step("starting"),
						() => undefined,
					);
			untilSignInStands(machine, this.#hosts.signInOf, running).then(
				(race) => {
					if (race.kind === "held") says.held();
				},
				() => undefined,
			);
			const ended = await Promise.race([running, closed]);
			if (ended === "closed" || this.#starts.get(agentId) !== entry)
				return { kind: "closed" };
			this.#starts.delete(agentId);
			entry.markStarted();
			return { kind: "started", profile: ended };
		} catch (failure: unknown) {
			if (this.#starts.get(agentId) !== entry) return { kind: "closed" };
			console.warn(
				`[devhub] agent ${agentId} did not start: ${failureWithoutLinks(failure)}`,
			);
			// The model needs to know no Agent is running, so this stays a
			// `failed` result rather than a throw — the row has to be
			// retryable rather than pretending.
			const signIn =
				entry.machine === undefined
					? undefined
					: this.#hosts.signInOf(entry.machine);
			if (signIn?.kind === "failed")
				return {
					kind: "failed",
					code: "machine_sign_in",
					reason: signInReason(signIn),
				};
			// What it says is `portRefusal`'s answer, the same translation
			// every other Agent operation's failure goes through. It used to
			// be a flat "runtime_unavailable" plus a stringified message, so
			// a session conflict, a timeout and a tmux that is genuinely not
			// there all reached the person as "the agent runtime is
			// unavailable" — which sent every one of them to look at a tmux
			// that was answering.
			const refusal = portRefusal(failure);
			return {
				kind: "failed",
				code: refusal.code,
				reason: refusal.reason ?? reasonOf(failure),
				...(refusal.secret === undefined ? {} : { secret: refusal.secret }),
			};
		}
	}

	/** Start `profile` in the place of the program the Agent's PTY runs. */
	startAgain(
		machine: MachineId,
		workspaceId: WorkspaceId,
		agentId: AgentId,
		profile: AgentProfile,
		root: string,
	): Promise<AgentProfile> {
		return this.#startAgent(
			machine,
			workspaceId,
			agentId,
			profile,
			root,
			undefined,
		);
	}

	/**
	 * Resolves once `agentId` has started; at once for one that has. Refused
	 * when it is closed first: its conversation, which waits here for a host,
	 * is ended by the close, and the close waits for that end.
	 */
	untilStarted(agentId: AgentId): Promise<void> {
		return this.#notStarted(agentId)
			? this.#startFor(agentId).started
			: Promise.resolve();
	}

	#notStarted(agentId: AgentId): boolean {
		return (
			this.#starts.has(agentId) ||
			this.#options.model().agent(agentId)?.launch !== undefined
		);
	}

	/**
	 * Close an Agent that has not started: false for one that has. The person
	 * is not kept waiting for its machine, which may be the very thing it
	 * waited on: the step under way ends, and what the launch made is removed
	 * behind it.
	 */
	async close(agentId: AgentId): Promise<boolean> {
		if (!this.#notStarted(agentId)) return false;
		const entry = this.#startFor(agentId);
		this.#starts.delete(agentId);
		entry.closed.cancel();
		void entry.running
			.catch(() => undefined)
			.then(() => this.#undo(agentId, entry))
			.catch((failure: unknown) => {
				this.#options.report({
					summary:
						"起動中に閉じたエージェントのあとを片付けられませんでした。次に DevHub を起動したときに片付けます。",
					technical: failureText(failure),
				});
			});
		await this.#registry.close(agentId);
		return true;
	}

	#startFor(agentId: AgentId): StartUnderWay {
		const known = this.#starts.get(agentId);
		if (known !== undefined) return known;
		let markStarted = () => {};
		const closed = new CancellationToken();
		const started = new Promise<void>((resolve, reject) => {
			markStarted = resolve;
			closed.onCancelled(() => {
				reject(
					new Refusal(
						"This Agent was closed before it had started.",
						"このエージェントは、起動する前に閉じられました。",
					),
				);
			});
		});
		// Nobody has to be waiting.
		started.catch(() => undefined);
		const left = this.#options.model().agent(agentId)?.ask?.earlierRun === true;
		const entry: StartUnderWay = {
			started,
			markStarted,
			closed,
			machine: left ? this.#hosts.machineOfAgent(agentId) : undefined,
			running: Promise.resolve(),
			directory: undefined,
			session: left,
			left,
		};
		this.#starts.set(agentId, entry);
		return entry;
	}

	/** What a try left on its machine, gone: its session, then its files. */
	async #undo(agentId: AgentId, entry: StartUnderWay): Promise<void> {
		const { machine } = entry;
		this.#hosts.forget(agentId);
		if (machine === undefined) return;
		if (entry.left) {
			entry.directory = await this.#hosts.stateDirectory(machine, agentId);
			entry.left = false;
		}
		if (entry.session) {
			await this.#sessions.terminate(machine, agentId);
			entry.session = false;
		}
		if (entry.directory !== undefined) {
			await this.#options.machineRuntime(machine).removeTree(entry.directory);
			entry.directory = undefined;
		}
	}

	/**
	 * Before `agentId` goes on with `session`, by a start or by its own
	 * `/resume`: end what still runs of the Agent under an id it had before
	 * (`ranAs`). Each resume is a new id, so a session nothing in the model
	 * names (left by a run that began without the last state saved, or on a
	 * machine that did not answer when its row went) would go on beside the
	 * new one, two CLIs on one conversation. One the model has is an Agent of
	 * its own. One that cannot be ended refuses it.
	 */
	async endEarlier(
		machine: MachineId,
		agentId: AgentId,
		session: SessionId,
	): Promise<void> {
		const open = openAgentIds(this.#options.model());
		const earlier = new Set(
			this.#options
				.earlierRuns?.(agentId, session)
				.filter((id) => !open.has(id)),
		);
		if (earlier.size === 0) return;
		for (const { agentId: left } of await this.#sessions.list(machine)) {
			if (!earlier.has(left)) continue;
			try {
				await this.#sessions.terminate(machine, left);
			} catch (failure: unknown) {
				throw new Refusal(
					`Agent ${agentId} did not go on with session ${session}: it still runs under the Agent's earlier id ${left} on ${machine}, and that could not be ended: ${failureText(failure)}. Ask for it again; DevHub also ends it when it next starts.`,
					"この会話は前のセッションでまだ動いていて、終了できなかったため、再開しませんでした。もう一度試してください。残っているセッションは、DevHub を次に起動したときにも終了します。",
					{ cause: failure },
				);
			}
			console.log(
				`[devhub] agent ${agentId}: ended its earlier session ${left} on ${machine}, still running, before it goes on with ${session}`,
			);
		}
	}

	/**
	 * The launch's own steps, from the profile on. The profile is as the
	 * settings have it; its command is looked up here, on the machine. An
	 * Agent closed meanwhile goes no further than the step it was at.
	 */
	async #startAgent(
		machine: MachineId,
		workspaceId: WorkspaceId,
		agentId: AgentId,
		configured: AgentProfile,
		workspaceRoot: string,
		/**
		 * Its launch; undefined: it takes the place of the program its PTY
		 * runs (`startAgain`).
		 */
		entry: StartUnderWay | undefined,
	): Promise<AgentProfile> {
		const profile =
			this.#options.locateProfile === undefined
				? configured
				: await this.#options.locateProfile(machine, configured);
		entry?.closed.check();
		const at = { agentId, machine, root: workspaceRoot };
		// A CLI DevHub draws the conversation of runs under the host, in
		// structured mode; the person's own command runs as it is. Everything
		// else about the session — its markers, its tmux, its Stop — is the
		// same session.
		const gui = profile.presentation === "gui";
		const directory = gui
			? await this.#hosts.stateDirectory(machine, agentId)
			: undefined;
		const cli = await this.#hosts.launched(at, profile, {
			closed: entry?.closed,
			ready: async () => {
				entry?.closed.check();
				if (directory !== undefined)
					await this.#furnish(at, profile, directory, entry);
			},
		});
		const spec = {
			machine,
			agentId,
			workspaceId,
			root: workspaceRoot,
			command:
				directory === undefined
					? this.#hosts.inSession(at, cli)
					: this.#hosts.hosted(at, directory, cli),
			runs: gui ? ("host" as const) : ("cli" as const),
		};
		if (entry === undefined) await this.#sessions.respawn(spec);
		else {
			entry.closed.check();
			entry.session = true;
			await this.#sessions.launch(spec, entry.closed.child());
		}
		if (gui) this.#hosts.started(agentId);
		return profile;
	}

	/**
	 * What a host needs on its machine before it starts: its directory, no
	 * other CLI on the session it goes on with, and first in its journal what
	 * its CLI does not print of its past.
	 */
	async #furnish(
		{ agentId, machine, root }: AgentPlace,
		profile: AgentProfile,
		directory: string,
		entry: StartUnderWay | undefined,
	): Promise<void> {
		const runtime = this.#options.machineRuntime(machine);
		if (entry !== undefined) entry.directory = directory;
		await runtime.makeDirectory(directory);
		const resumed = resumedSession(profile.kind, profile.args);
		if (resumed === undefined) {
			const word = resumedWord(profile.kind, profile.args);
			if (word === undefined) return;
			throw new Refusal(
				`Agent ${agentId} did not start: its profile's arguments go on with ${JSON.stringify(word)}, which is no session's id. Take it out of the profile's \`args\`, or put a session's id there.`,
				`プロファイルの引数が続きから始めるセッションに ${JSON.stringify(word)} を指していますが、これはセッションの ID ではないため、始められませんでした。設定の \`args\` から外すか、セッションの ID にしてください。`,
			);
		}
		await this.endEarlier(machine, agentId, resumed);
		await seedJournal(
			runtime,
			directory,
			await sessionHistory(runtime, profile, root, resumed),
			// An Agent started already has them where it left them.
			entry === undefined
				? []
				: (this.#options.carriedInto?.(profile.kind, resumed) ?? []),
		);
	}
}
