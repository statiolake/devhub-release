/**
 * The projection: the model as a page is handed it, with what main alone knows
 * added, and its telling whenever the model or one of those facts moves.
 */

import {
	type AgentId,
	type AgentProfileId,
	type PtyId,
	type WorkspaceId,
} from "../../model/ids.js";
import type { RepositoryOf, DirectOf } from "../../model/drawnOrder.js";
import {
	type AgentWire,
	type AppOutcomeWire,
	type AppSnapshotWire,
	PROJECTION_CALLS,
	type PromptCachesWire,
} from "../../ipc/appShell.js";
import type { AppCoordinator } from "../../model/coordinator.js";
import type { AgentProfile } from "../../model/agentProfile.js";
import type { GrantStore } from "../../model/grantStore.js";
import type { TerminalGrant } from "../../model/grants.js";
import type { IntentOutcome } from "../../model/intents.js";
import type { KeysByLine } from "../../model/keybindings.js";
import { pagesOfKind } from "../../model/workspacePages.js";
import {
	asKnownNow,
	outcomeWire,
	promptCachesWire,
	snapshotWire,
	type HomeOf,
} from "./snapshotWire.js";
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
	readonly taskCommands: EnabledExtensions["taskCommands"];
	readonly unread: () => number;
	readonly machines: Pick<MachineReach, "silenceOf">;
	readonly cards: Pick<CredentialCards, "wire">;
	readonly browserGrants: BrowserAgents["held"];
	readonly terminalGrants: GrantStore<TerminalGrant, PtyId>["held"];
	readonly keysByLine: () => KeysByLine;
	readonly settingsRevision: () => string | undefined;
	/** What follows the projection, told each one that may have changed. */
	readonly changed: (snapshot: AppSnapshotWire) => void;
	readonly observeAgents: TellMemory["observe"];
}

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

	/** The projection as a page is handed it, by whichever way. */
	shown(): AppSnapshotWire {
		return asKnownNow(this.snapshot());
	}

	done(): AppOutcomeWire {
		return this.outcomeOf({
			kind: "updated",
			snapshot: this.#ports.coordinator.snapshot(),
		});
	}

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
	 * Every snapshot a page is handed goes through here — the one it reads, the
	 * pushed one and a dispatch's outcome — since a page draws the last one it
	 * got: one without what main adds would take it off the page until the next
	 * push.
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
			const profileId = this.#profileIdOf(agentId);
			return profileId === undefined
				? undefined
				: accounts.movedTo({ agentId, profileId });
		};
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
				...(ask === undefined ? {} : { apiAsk: ask }),
			};
		};
		return {
			...wire,
			workspaces: wire.workspaces.map((workspace) => ({
				...workspace,
				...this.#ports.machines.silenceOf(workspace.id),
				agents: workspace.agents.map((agent) => ({
					...billed(agent),
					...this.#ports.cards.wire(agent.id),
					grants: this.#ports.browserGrants(agent.id),
				})),
				terminalAccess: Object.fromEntries(
					pagesOfKind(
						this.#ports.coordinator.model.pages(workspace.id),
						"terminal",
					).map(
						({ id, content }) =>
							[id, this.#ports.terminalGrants(content.ptyId)] as const,
					),
				),
			})),
		};
	}

	#profileIdOf(agentId: AgentId): AgentProfileId | undefined {
		return this.#profileOf(agentId)?.id;
	}

	#profileOf(agentId: AgentId): AgentProfile | undefined {
		return this.#ports.coordinator.model.agent(agentId)?.profile;
	}

	labels(): ReadonlyMap<WorkspaceId, string> {
		return new Map(
			this.snapshot().workspaces.map(
				(workspace) => [workspace.id, workspace.label] as const,
			),
		);
	}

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
	 * The snapshot is made here, not taken from an event, which lacks what main
	 * alone knows.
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
