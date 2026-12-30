/**
 * The notifications DevHub gives the system to show, outside its window. When
 * there is something to say is each notifier's own rule
 * (`agentNotifications.ts`, `escalationNotifications.ts`,
 * `ShellWindow.comeForward`).
 */

import type { DirectOf } from "../../model/drawnOrder.js";
import { SYSTEM_CLOCK } from "../../model/clock.js";
import { electron } from "../electron.js";
import { formatDevhubLink } from "../../model/devhubLink.js";
import {
	type NotificationWords,
	AgentNotifier,
	type AgentNotification,
} from "./agentNotifications.js";
import {
	EscalationNotifier,
	type EscalationNotification,
	type EscalationRecords,
} from "./escalationNotifications.js";
import type { Notices } from "./notices.js";
import type { Config } from "../../model/config.js";
import type { AppModel } from "../../model/appModel.js";
import type { DevhubLinks } from "./devhubLinks.js";
import type { Operations } from "./operations.js";

/**
 * What the person's own act asks, or why it failed, waiting in the window while
 * they are in another app. `open` puts it back where it can have left the
 * window.
 */
export interface AwayWords {
	readonly body: string;
	readonly open?: () => void;
}

export interface SystemNotificationsPorts {
	readonly config: () => Pick<Config, "general">;
	readonly model: () => AppModel;
	readonly directOf: DirectOf;
	readonly tasks: () => EscalationRecords;
	readonly notices: Pick<Notices, "noteFailure">;
	readonly dispatchOwn: Operations["dispatchOwn"];
	readonly openDevhubUrl: DevhubLinks["openDevhubUrl"];
	readonly agentNow: DevhubLinks["agentNow"];
	readonly bringToFront: () => void;
}

export class SystemNotifications {
	readonly #ports: SystemNotificationsPorts;

	constructor(ports: SystemNotificationsPorts) {
		this.#ports = ports;
	}

	readonly #liveNotifications = new Set<Electron.Notification>();

	readonly agentNotifier = new AgentNotifier({
		model: () => this.#ports.model(),
		directOf: (agentId) => this.#ports.directOf(agentId),
		notify: (notification) => {
			this.#tellOfAgent(notification);
		},
		clock: SYSTEM_CLOCK,
	});

	readonly escalationNotifier = new EscalationNotifier({
		model: () => this.#ports.model(),
		store: () => this.#ports.tasks(),
		notify: (notification) => {
			this.#tellOfEscalation(notification);
		},
		clock: SYSTEM_CLOCK,
	});

	#tellOfAgent(info: AgentNotification): void {
		this.tellPerson(info, () => {
			this.#ports.dispatchOwn({
				kind: "select_context",
				context: {
					kind: "agent",
					agentId: this.#ports.agentNow(info.agentId) ?? info.agentId,
				},
			});
		});
	}

	#tellOfEscalation(info: EscalationNotification): void {
		const link = formatDevhubLink({
			kind: "escalation",
			number: info.number,
		});
		this.tellPerson(info, () => {
			this.#ports.openDevhubUrl(link).catch((error: unknown) => {
				this.#ports.notices.noteFailure(error);
			});
		});
	}

	/**
	 * The one place that asks the settings whether the person is told, and with
	 * what sound. What `devhub notify` says is asked for outright, and shown
	 * whatever they are (`showNotification`).
	 */
	tellPerson(info: NotificationWords, open: () => void): void {
		const { notify_on_idle, notify_sound } = this.#ports.config().general;
		if (notify_on_idle)
			this.showNotification(
				{ title: info.title, body: info.body, sound: notify_sound },
				open,
			);
	}

	tellAway({ body, open }: AwayWords): void {
		this.tellPerson({ title: "DevHub", body }, open ?? (() => undefined));
	}

	/**
	 * Every one DevHub sends goes through here. The system keeps them: DevHub's
	 * notification history is of its toasts (`model/notificationHistory.ts`). With
	 * no `sound`, the system's own choice.
	 */
	showNotification(
		info: NotificationWords & {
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
		notification.on("failed", (_event, error) => {
			done();
			console.warn(
				`[devhub] the system did not show the notification "${info.title}": ${error}`,
			);
		});
		notification.show();
	}
}
