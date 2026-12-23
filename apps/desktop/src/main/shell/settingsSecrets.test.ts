/**
 * シークレット over IPC: only the Settings window's own page is answered, a
 * request of another shape is refused without repeating it, a change is
 * told as the whole list, and a window closed unanswered waits for nothing.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Family } from "../../ipc/calls.js";
import { EXTENSION_CALLS } from "../../ipc/extensions.js";
import { SECRET_CALLS, type SecretsWire } from "../../ipc/secrets.js";
import { SETTINGS_CALLS } from "../../ipc/settings.js";
import { TRUST_CALLS } from "../../ipc/trust.js";
import { Refusal } from "../../model/refusal.js";
import { fakeOf } from "../../model/fake.testKit.js";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

const { handlers, listeners, session, FakeWindow } = vi.hoisted(() => {
	const session = {};
	const page = () => {
		const mainFrame = { url: "devhub-app://shell/settings.html" };
		return {
			session,
			mainFrame,
			send: vi.fn(),
			isDestroyed: () => false,
			on: vi.fn(),
			once: vi.fn(),
			getURL: () => mainFrame.url,
		};
	};
	class FakeWindow {
		static last: FakeWindow | undefined;
		destroyed = false;
		readonly webContents = page();
		readonly #handlers = new Map<string, () => void>();
		constructor() {
			FakeWindow.last = this;
		}
		static page = page;
		isDestroyed() {
			return this.destroyed;
		}
		isMinimized() {
			return false;
		}
		isFocused() {
			return true;
		}
		show() {}
		focus() {}
		close() {
			this.destroyed = true;
			this.#handlers.get("closed")?.();
		}
		loadURL() {
			return Promise.resolve();
		}
		on(event: string, handler: () => void) {
			this.#handlers.set(event, handler);
		}
		once(event: string, handler: () => void) {
			this.#handlers.set(event, handler);
		}
	}
	return {
		handlers: new Map<string, Handler>(),
		listeners: new Map<string, Handler>(),
		session,
		FakeWindow,
	};
});

vi.mock("../electron.js", async () => ({
	electron: {
		BrowserWindow: FakeWindow,
		screen: (await import("./displays.testKit.js")).screen,
		session: { defaultSession: session },
		ipcMain: {
			handle: (channel: string, handler: Handler) => {
				handlers.set(channel, handler);
			},
			on: (channel: string, handler: Handler) => {
				listeners.set(channel, handler);
			},
		},
	},
}));

const { installSettingsWindow, openSettingsWindow, settingsWindow } =
	await import("./settingsWindow.js");

/** A test value: no secret. */
const VALUE = "value-for-tests-only";
const LIST: SecretsWire = { store: "file", rows: [] };

let changed: () => void = () => undefined;
const secrets = {
	list: vi.fn(() => Promise.resolve(LIST)),
	save: vi.fn(() => Promise.resolve("devhub://local/a")),
	remove: vi.fn(() => Promise.resolve()),
	register: vi.fn(),
	dismiss: vi.fn(),
	openMakeAt: vi.fn(() => Promise.resolve()),
	onChanged: (listener: () => void) => {
		changed = listener;
		return () => undefined;
	},
};
installSettingsWindow(
	fakeOf<Parameters<typeof installSettingsWindow>[0]>("SettingsHost", {
		preloadPath: "/preload.js",
		secrets,
		themes: undefined,
		trust: undefined,
		extensions: undefined,
		claudeApiKeyState: undefined,
		readApiKeyAgain: undefined,
	}),
);

/** `channel`, asked by `contents`' main frame. */
const ask = async (
	contents: ReturnType<typeof FakeWindow.page>,
	channel: string,
	...args: unknown[]
) =>
	handlers.get(channel)!(
		{ sender: contents, senderFrame: contents.mainFrame },
		...args,
	);

/** `contents` begins to listen to the secrets. */
const listen = (contents: ReturnType<typeof FakeWindow.page>) => {
	void listeners.get(SECRET_CALLS.onSecrets.channel)!({
		sender: contents,
		senderFrame: contents.mainFrame,
	});
};

/** What `contents` was told of the secrets. */
const told = (contents: ReturnType<typeof FakeWindow.page>) =>
	contents.send.mock.calls.filter(
		([channel]) => channel === SECRET_CALLS.onSecrets.channel,
	);

beforeEach(() => {
	settingsWindow.close();
	vi.clearAllMocks();
	openSettingsWindow("Secrets");
});

describe("シークレット over IPC", () => {
	it("answers the Settings window, and no other page of DevHub's", async () => {
		const settings = FakeWindow.last!.webContents;
		listen(settings);
		await vi.waitFor(() => {
			expect(told(settings)).toEqual([
				[SECRET_CALLS.onSecrets.channel, { value: LIST }],
			]);
		});
		const other = FakeWindow.page();
		listen(other);
		// Nor is anything else of the Settings window's.
		const asked = [SECRET_CALLS, SETTINGS_CALLS, TRUST_CALLS, EXTENSION_CALLS]
			.flatMap((family): readonly Family[string][] => Object.values(family))
			.filter((member) => member.kind === "call");
		expect(asked.length).toBeGreaterThan(20);
		for (const { channel } of asked)
			await expect(ask(other, channel, "devhub://local/a")).rejects.toThrow(
				"DevHub の設定画面からだけ",
			);
		expect(told(other)).toEqual([]);
		expect(secrets.list).toHaveBeenCalledTimes(1);
		expect(secrets.save).not.toHaveBeenCalled();
		expect(secrets.remove).not.toHaveBeenCalled();
	});

	it("refuses a request of another shape, without repeating what was in it", async () => {
		const settings = FakeWindow.last!.webContents;
		for (const request of [
			undefined,
			{ kind: "row", value: VALUE },
			{ kind: "login", site: "https://example.com", user: "a", value: VALUE },
			{ kind: "other", ref: "devhub://local/a", value: VALUE },
		]) {
			const failure = await ask(
				settings,
				SECRET_CALLS.save.channel,
				request,
			).then(
				() => undefined,
				(error: unknown) => error as Error,
			);
			expect(failure).toBeInstanceOf(Error);
			expect(failure!.message).not.toContain(VALUE);
		}
		expect(secrets.save).not.toHaveBeenCalled();
		const whole = { kind: "row", ref: "devhub://local/a", value: VALUE };
		await ask(settings, SECRET_CALLS.save.channel, whole);
		expect(secrets.save).toHaveBeenCalledWith(whole);
	});

	it("tells the whole list when it changed, and why where it could not be read", async () => {
		const settings = FakeWindow.last!.webContents;
		listen(settings);
		await vi.waitFor(() => {
			expect(told(settings)).toHaveLength(1);
		});
		const more: SecretsWire = { ...LIST, problem: "x" };
		secrets.list.mockResolvedValueOnce(more);
		changed();
		await vi.waitFor(() => {
			expect(told(settings)[1]?.[1]).toEqual({ value: more });
		});
		secrets.list.mockRejectedValueOnce(new Refusal("応答なし"));
		await ask(settings, SECRET_CALLS.readAgain.channel);
		await vi.waitFor(() => {
			expect(told(settings)[2]?.[1]).toMatchObject({
				unread: { detail: expect.stringContaining("応答なし") as string },
			});
		});
	});

	it("waits for nothing once the window is closed", () => {
		settingsWindow.close();
		expect(secrets.dismiss).toHaveBeenCalled();
	});
});
