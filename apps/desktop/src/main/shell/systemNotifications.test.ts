/**
 * What the system shows of DevHub (`systemNotifications.ts`): the
 * notification as it is asked for, and where a click on it leads. When there
 * is something to say is `agentNotifications.test.ts`'s and
 * `escalationNotifications.test.ts`'s.
 */

import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SystemNotificationsPorts } from "./systemNotifications.js";
import { quietNotices } from "./notices.testKit.js";
import { addRunningAgent } from "../../model/agents.testKit.js";
import { AgentProfile } from "../../model/agentProfile.js";
import { agentId, agentProfileId, workspaceId } from "../../model/ids.js";
import {
	localWorkspace,
	scratchModel,
} from "../../model/workspaces.testKit.js";
import { NOTIFICATION_DEBOUNCE_MS } from "./agentNotifications.js";
import { fakeOf } from "../../model/fake.testKit.js";

let supported = true;
let shown: { readonly options: unknown; emit(event: string): boolean }[] = [];
vi.mock("../electron.js", () => ({
	electron: {
		Notification: class extends EventEmitter {
			static readonly isSupported = () => supported;
			readonly options: unknown;
			constructor(options: unknown) {
				super();
				this.options = options;
			}
			show(): void {
				shown.push(this);
			}
		},
	},
}));

const { SystemNotifications } = await import("./systemNotifications.js");

beforeEach(() => {
	supported = true;
	shown = [];
});

const REPO = workspaceId("550e8400-e29b-41d4-a716-4466554400d0");
const AGENT = agentId("550e8400-e29b-41d4-a716-4466554400e0");

function world() {
	const model = scratchModel();
	model.addWorkspace(localWorkspace("/src/repo", REPO));
	addRunningAgent(
		model,
		REPO,
		AGENT,
		AgentProfile.create(agentProfileId("claude"), "Claude", "claude", "claude"),
		"none",
	);
	model.setWindowFocused(false);
	const went: string[] = [];
	const general = { notify_on_idle: true, notify_sound: false };
	const notifications = new SystemNotifications({
		config: () =>
			({ general }) as unknown as ReturnType<
				SystemNotificationsPorts["config"]
			>,
		model: () => model,
		directOf: () => false,
		tasks: () =>
			fakeOf<ReturnType<SystemNotificationsPorts["tasks"]>>("TaskStore", {}),
		notices: quietNotices(),
		dispatchOwn: () => went.push("dispatched"),
		openDevhubUrl: async (url) => {
			went.push(url);
		},
		bringToFront: () => went.push("front"),
	});
	return { went, general, notifications, model };
}

describe("a notification", () => {
	it("has the system's own sound unless one is asked for", () => {
		const { notifications } = world();
		const nothing = () => undefined;
		const words = { title: "DevHub", body: "b" };
		notifications.showNotification(words, nothing);
		notifications.showNotification({ ...words, sound: true }, nothing);
		notifications.showNotification({ ...words, sound: false }, nothing);
		expect(shown.map((one) => one.options)).toEqual([
			words,
			{ ...words, silent: false, sound: "Glass" },
			{ ...words, silent: true },
		]);
	});

	it("brings the window to the front when it is clicked, then what it is about", () => {
		const { went, notifications } = world();
		notifications.showNotification({ title: "DevHub", body: "b" }, () => {
			went.push("opened");
		});
		expect(went).toEqual([]);
		shown[0]!.emit("click");
		expect(went).toEqual(["front", "opened"]);
	});

	it("is not made where the system shows none", () => {
		supported = false;
		const { notifications } = world();
		notifications.showNotification(
			{ title: "DevHub", body: "b" },
			() => undefined,
		);
		expect(shown).toEqual([]);
	});

	it("of what waits in the window is told under the settings, and its click brings the window, then puts it back", () => {
		const { went, general, notifications } = world();
		notifications.tellAway({
			body: "失敗しました。",
			open: () => went.push("again"),
		});
		expect(shown.map((one) => one.options)).toEqual([
			{ title: "DevHub", body: "失敗しました。", silent: true },
		]);
		shown[0]!.emit("click");
		expect(went).toEqual(["front", "again"]);

		general.notify_on_idle = false;
		notifications.tellAway({ body: "答えを待っています: 閉じますか？" });
		expect(shown).toHaveLength(1);
	});

	it("of an Agent goes by the settings as they are then, and what `devhub notify` says by none", () => {
		vi.useFakeTimers();
		try {
			const { general, notifications, model } = world();
			const turn = () => {
				for (const status of ["working", "idle"] as const) {
					model.setAgentStatus(AGENT, status);
					notifications.agentNotifier.observe();
				}
				vi.advanceTimersByTime(NOTIFICATION_DEBOUNCE_MS + 1);
			};
			turn();
			expect(shown.map((one) => one.options)).toEqual([
				{ title: "Claude — repo", body: "完了", silent: true },
			]);
			general.notify_on_idle = false;
			turn();
			expect(shown).toHaveLength(1);
			notifications.showNotification(
				{ title: "DevHub", body: "b" },
				() => undefined,
			);
			expect(shown).toHaveLength(2);
		} finally {
			vi.useRealTimers();
		}
	});
});
