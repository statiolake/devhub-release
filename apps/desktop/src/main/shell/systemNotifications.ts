/**
 * The notifications DevHub gives the system to show, outside its window: an
 * Agent's turn that ended, an escalation that reached the person, what waits
 * in the window for a person who is in another app, and what `devhub notify`
 * says.
 *
 * When there is something to say is each notifier's own rule
 * (`agentNotifications.ts`, `escalationNotifications.ts`,
 * `ShellWindow.comeForward`). Here they are
 * given what they watch, and what they say is shown; a click on it brings
 * the window to the front at what it is about.
 */

import { SYSTEM_CLOCK } from "../../model/clock.js";
import { electron } from "../electron.js";
import { formatDevhubLink } from "../../model/devhubLink.js";
import { AgentNotifier, type AgentNotification } from "./agentNotifications.js";
import {
	EscalationNotifier,
	type EscalationNotification,
} from "./escalationNotifications.js";
import type { Notices } from "./notices.js";
import type { Config } from "../../model/config.js";
import type { AppModel } from "../../model/appModel.js";
import type { DirectOf } from "../../model/wire.js";
import type { BoardWire } from "../orchestrator/boardWire.js";
import type { UserIntent } from "../../model/intents.js";
import type { DevhubLinks } from "./devhubLinks.js";

/**
 * What the person's own act asks, or why it failed, waiting in the window
 * while they are in another app (`ShellWindow.comeForward`).
 */
export interface AwayWords {
	readonly body: string;
	/** Puts it back in the window that has come forward, where it can have left it. */
	readonly open?: () => void;
}

export interface SystemNotificationsPorts {
	readonly config: () => Pick<Config, "general">;
	readonly model: () => AppModel;
	readonly directOf: DirectOf;
	/** The Orchestrator, whose board is watched. */
	readonly orchestrator: () => { readonly board: Pick<BoardWire, "wire"> };
	readonly notices: Pick<Notices, "noteFailure">;
	/** An intent of DevHub's own. */
	readonly dispatchOwn: (intent: UserIntent) => void;
	readonly openDevhubUrl: DevhubLinks["openDevhubUrl"];
	/** Put DevHub in front of whatever the person was looking at. */
	readonly bringToFront: () => void;
}

/** What the system shows of DevHub outside its window. */
export class SystemNotifications {
	readonly #ports: SystemNotificationsPorts;

	constructor(ports: SystemNotificationsPorts) {
		this.#ports = ports;
	}

	readonly #liveNotifications = new Set<Electron.Notification>();

	/**
	 * Notifies when an Agent of the person's finishes or needs them. See
	 * `agentNotifications.ts`.
	 */
	readonly agentNotifier = new AgentNotifier({
		model: () => this.#ports.model(),
		directOf: (agentId) => this.#ports.directOf(agentId),
		notify: (notification) => {
			this.#tellOfAgent(notification);
		},
		clock: SYSTEM_CLOCK,
	});

	/**
	 * Notifies each time an escalation reaches the person. See
	 * `escalationNotifications.ts`.
	 */
	readonly escalationNotifier = new EscalationNotifier({
		model: () => this.#ports.model(),
		board: () => this.#ports.orchestrator().board.wire(),
		notify: (notification) => {
			this.#tellOfEscalation(notification);
		},
		clock: SYSTEM_CLOCK,
	});

	#tellOfAgent(info: AgentNotification): void {
		this.tellPerson(info, () => {
			this.#ports.dispatchOwn({
				type: "select_context",
				context: { kind: "agent", agentId: info.agentId },
			});
		});
	}

	/** Its click opens the escalation as its `devhub:` link does: the graph's and popover's move. */
	#tellOfEscalation(info: EscalationNotification): void {
		const link = formatDevhubLink({
			kind: "escalation",
			id: info.escalationId,
		});
		this.tellPerson(info, () => {
			this.#ports.openDevhubUrl(link).catch((error: unknown) => {
				this.#ports.notices.noteFailure(error);
			});
		});
	}

	/**
	 * Something for the person, where the settings have them told of it, and
	 * with the sound they have it told with: the one place that asks them.
	 * What `devhub notify` says is asked for outright, and shown whatever they
	 * are (`showNotification`).
	 */
	tellPerson(
		info: { readonly title: string; readonly body: string },
		open: () => void,
	): void {
		const { notify_on_idle, notify_sound } = this.#ports.config().general;
		if (notify_on_idle)
			this.showNotification(
				{ title: info.title, body: info.body, sound: notify_sound },
				open,
			);
	}

	/** What waits in the window, which its click brings to the front. */
	tellAway({ body, open }: AwayWords): void {
		this.tellPerson({ title: "DevHub", body }, open ?? (() => undefined));
	}

	/**
	 * An OS notification whose click brings the window to the front, then
	 * `open`s. Every one DevHub sends goes through here. The system keeps
	 * them; DevHub's notification history is its toasts
	 * (`model/notificationHistory.ts`), not these.
	 */
	showNotification(
		info: {
			readonly title: string;
			readonly body: string;
			/** Absent: the system's own choice, as `devhub notify` has. */
			readonly sound?: boolean;
		},
		open: () => void,
	): void {
		const { Notification } = electron;
		if (!Notification.isSupported()) return;
		const notification = new Notification({
			title: info.title,
			body: info.body,
			...(info.sound === undefined ? {} : { silent: !info.sound }),
			...(info.sound === true ? { sound: "Glass" } : {}),
		});
		this.#liveNotifications.add(notification);
		const done = (): void => {
			this.#liveNotifications.delete(notification);
		};
		notification.on("click", () => {
			done();
			this.#ports.bringToFront();
			open();
		});
		notification.on("close", done);
		notification.on("failed", done);
		notification.show();
	}
}
