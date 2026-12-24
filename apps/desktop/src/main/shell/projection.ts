/**
 * The projection: the model as a page is handed it, with what main alone knows
 * added, and its telling whenever the model or one of those facts moves.
 */

import {
	type AgentWire,
	type AppOutcomeWire,
	type AppSnapshotWire,
	PROJECTION_CALLS,
	type PromptCachesWire,
} from "../../ipc/appShell.js";
import type { AppCoordinator } from "../../model/coordinator.js";
import {
	type AgentId,
	workspaceId as parseWorkspaceId,
} from "../../model/ids.js";
import type { AgentProfile } from "../../model/agentProfile.js";
import type { GrantStore } from "../../model/grantStore.js";
import type { TerminalGrant } from "../../model/grants.js";
import type { IntentOutcome } from "../../model/intents.js";
import type { KeysByLine } from "../../model/keybindings.js";
import { allPanes } from "../../model/layoutShape.js";
import { asKnownNow } from "../../model/wire.js";
import {
	outcomeWire,
	promptCachesWire,
	snapshotWire,
	type RepositoryOf,
	type HomeOf,
	type DirectOf,
} from "../../model/wire.js";
import { apiBillingOf } from "../agent/claudeBilling.js";
import type { BrowserAgents } from "../browser/browserAgents.js";
import type { TellMemory } from "../cli/tell/memory.js";
import { noteMainActivity } from "../diagnostics/eventLoopLag.js";
import type { CredentialCards } from "./credentialCards.js";
import type { EnabledExtensions } from "./enabledExtensions.js";
import type { LateServices } from "./lateServices.js";
import type { MachineReach } from "./machineReach.js";
import { changed } from "../pageStates.js";

export interface ProjectionPorts {
	readonly coordinator: Pick<
		AppCoordinator,
		"model" | "snapshot" | "readiness"
	>;
	readonly repositoryOf: RepositoryOf;
	readonly homeOf: HomeOf;
	readonly directOf: DirectOf;
	readonly services: LateServices;
	/** The entries the extensions add to the action areas. */
	readonly taskCommands: EnabledExtensions["taskCommands"];
	/** How many notifications the person has not read. */
	readonly unread: () => number;
	readonly machines: Pick<MachineReach, "silenceOf">;
	readonly cards: Pick<CredentialCards, "wire">;
	readonly browserGrants: BrowserAgents["held"];
	readonly terminalGrants: GrantStore<TerminalGrant>["held"];
	/** The key table's keys, by the line each runs. */
	readonly keysByLine: () => KeysByLine;
	/** The settings DevHub runs on (`RunningSettings.revision`). */
	readonly settingsRevision: () => string | undefined;
	/** What follows the projection, told each one that may have changed. */
	readonly changed: (snapshot: AppSnapshotWire) => void;
	/** The Agents as the model has just left them, at that time. */
	readonly observeAgents: TellMemory["observe"];
}

/** What the pages draw the model from. */
export class Projection {
	readonly #ports: ProjectionPorts;

	constructor(ports: ProjectionPorts) {
		this.#ports = ports;
	}

	/** As main reads it: what is sent of it is `shown`. */
	snapshot(): AppSnapshotWire {
		return this.#projected(
			snapshotWire(
				this.#ports.coordinator.snapshot(),
				this.#ports.coordinator.readiness,
				this.#ports.repositoryOf,
				this.#ports.homeOf,
				this.#ports.directOf,
			),
		);
	}

	/**
	 * The projection as a page is handed it, by whichever way: what a machine
	 * that does not answer is doing is said to be not known (`asKnownNow`). A
	 * page draws it as it comes.
	 */
	shown(): AppSnapshotWire {
		return asKnownNow(this.snapshot());
	}

	/**
	 * The answer to a page whose request is done: the model as it is now, the
	 * request's own change in it.
	 */
	done(): AppOutcomeWire {
		return this.outcomeOf({
			kind: "updated",
			snapshot: this.#ports.coordinator.snapshot(),
		});
	}

	/** A model outcome as a page is handed it: its snapshot as `shown`. */
	outcomeOf(outcome: IntentOutcome): AppOutcomeWire {
		const wire = outcomeWire(
			outcome,
			this.#ports.coordinator.readiness,
			this.#ports.repositoryOf,
			this.#ports.homeOf,
			this.#ports.directOf,
		);
		return { ...wire, snapshot: asKnownNow(this.#projected(wire.snapshot)) };
	}

	/**
	 * The model's snapshot with what main adds to it: the extensions' task
	 * entries and each Agent's account and billing. Every snapshot a page is
	 * handed goes through here — the one it reads, the pushed one and a
	 * dispatch's outcome — since a page draws the last one it got: one without
	 * these would take them off the page until the next push.
	 */
	#projected(model: AppSnapshotWire): AppSnapshotWire {
		const taskCommands = this.#ports.taskCommands();
		const unreadNotifications = this.#ports.unread();
		const settingsRevision = this.#ports.settingsRevision();
		const wire = {
			...model,
			...(taskCommands.length === 0 ? {} : { taskCommands }),
			...(unreadNotifications === 0 ? {} : { unreadNotifications }),
			keysByLine: this.#ports.keysByLine(),
			...(settingsRevision === undefined ? {} : { settingsRevision }),
		};
		const fallback = this.#ports.services.billing.apiFallback;
		const accounts = this.#ports.services.billing.claudeAccounts;
		const movedTo = (agentId: AgentId): string | undefined => {
			const profile = this.#profileIdOf(agentId);
			return profile === undefined
				? undefined
				: accounts.movedTo(agentId, profile);
		};
		// Billed to an API key for as long as the session is, whether DevHub
		// switched it (`api_switch`) or its profile hands it a key: the one
		// decision (`apiBillingOf`), level-triggered, never a turn's.
		const via = (agentId: AgentId) =>
			apiBillingOf(fallback.onApi(agentId) ?? false, this.#profileOf(agentId));
		const billed = (agent: AgentWire): AgentWire => {
			const ask = fallback.askOf(agent.id);
			const billingVia = via(agent.id);
			const account = movedTo(agent.id);
			if (
				billingVia === undefined &&
				ask === undefined &&
				account === undefined
			)
				return agent;
			return {
				...agent,
				...(account === undefined ? {} : { account }),
				...(billingVia === undefined
					? {}
					: { billing: "api" as const, billingVia }),
				...(ask === undefined
					? {}
					: {
							apiAsk: {
								...(ask.resetsAt === undefined
									? {}
									: { resetsAt: ask.resetsAt }),
								agents: ask.agents,
								...(ask.noKey === undefined ? {} : { noKey: ask.noKey }),
							},
						}),
			};
		};
		return {
			...wire,
			workspaces: wire.workspaces.map((workspace) => ({
				...workspace,
				...this.#ports.machines.silenceOf(parseWorkspaceId(workspace.id)),
				// Each Agent's own grants (`BrowserAgents.held`).
				agents: workspace.agents.map((agent) => ({
					...billed(agent),
					...this.#ports.cards.wire(agent.id),
					grants: this.#ports.browserGrants(agent.id),
				})),
				// Each pane's terminal's grants (`terminalAccess`), by pane id.
				terminalAccess: Object.fromEntries(
					allPanes(
						this.#ports.coordinator.model.terminalLayout(
							parseWorkspaceId(workspace.id),
						) ?? { tabs: [], active: 0 },
					).map((pane) => [pane.id, this.#ports.terminalGrants(pane.id)]),
				),
			})),
		};
	}

	/** The profile an Agent was started with, when it is known. */
	#profileIdOf(agentId: string): string | undefined {
		return this.#profileOf(agentId)?.id;
	}

	/** The profile an Agent was launched with (its copy, kept from the launch). */
	#profileOf(agentId: string): AgentProfile | undefined {
		return this.#ports.coordinator.model.agent(agentId as AgentId)?.profile;
	}

	/** Each Workspace's name, as the Sidebar says it. */
	labels(): ReadonlyMap<string, string> {
		return new Map(
			this.snapshot().workspaces.map(
				(workspace) => [workspace.id, workspace.label] as const,
			),
		);
	}

	/** Each Agent's prompt cache as it stands. */
	promptCaches(): PromptCachesWire {
		const { agents } = this.#ports.coordinator.model;
		return promptCachesWire(
			agents.map(({ id, reading }) => ({
				id,
				promptCache: reading.promptCache,
			})),
		);
	}

	/** Something main adds to it moved. */
	publish(): void {
		changed(PROJECTION_CALLS.onSnapshot);
		this.#ports.changed(this.snapshot());
	}

	/**
	 * A round of operations moved the model. The projection as it left it is
	 * made once: `snapshot()`, not an event's own, since it adds what main
	 * alone knows of an Agent (API billing, its Claude account).
	 */
	moved(): void {
		const latest = this.snapshot();
		noteMainActivity("snapshot publish");
		changed(PROJECTION_CALLS.onSnapshot);
		changed(PROJECTION_CALLS.onPromptCaches);
		this.#ports.changed(latest);
		this.#ports.observeAgents(
			latest.workspaces.flatMap((workspace) =>
				workspace.agents.map(({ id, drawn, activity }) => ({
					id,
					status: drawn.status,
					activity,
				})),
			),
			Date.now(),
		);
	}
}
