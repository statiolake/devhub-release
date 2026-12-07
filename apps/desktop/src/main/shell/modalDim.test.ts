/**
 * What the questions' layer dims: the window under a sheet, and nothing
 * around a popover (`isPopover`) — the notification history dropped from the
 * title bar's bell leaves the window as it was, as a popover does, while a
 * sheet over it or under it still dims.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

/** Every background the layer's view was given, in order. */
const backgrounds: string[] = [];

class FakeWebContents {
	isFocused(): boolean {
		return true;
	}
	isDestroyed(): boolean {
		return false;
	}
	send(): void {}
	on(): this {
		return this;
	}
	setWindowOpenHandler(): void {}
	loadURL(): Promise<void> {
		return Promise.resolve();
	}
}

class FakeWebContentsView {
	readonly webContents = new FakeWebContents();
	setBounds(): void {}
	setBackgroundColor(color: string): void {
		backgrounds.push(color);
	}
}

vi.mock("../electron.js", () => ({
	electron: {
		WebContentsView: FakeWebContentsView,
		shell: { openExternal: () => {} },
	},
}));

const { PickerView } = await import("./pickerView.js");
const { CLEAR } = await import("./layerView.js");

const SCRIM = "rgba(0, 0, 0, 0.16)";
const RECT = { x: 0, y: 0, width: 800, height: 600 };
const BELL = { x: 700, y: 6, width: 28, height: 26 };

describe("what the questions' layer dims", () => {
	let modals: InstanceType<typeof PickerView>;
	const dim = (): string | undefined => backgrounds.at(-1);

	beforeEach(() => {
		backgrounds.length = 0;
		modals = new PickerView("preload.js", "devhub-app://shell/picker.html");
		modals.adopt({
			window: {
				once: () => undefined,
				isDestroyed: () => false,
				getContentSize: () => [800, 600],
				contentView: {
					addChildView: () => undefined,
					removeChildView: () => undefined,
				},
			} as unknown as Electron.BrowserWindow,
			focusSurface: () => undefined,
			focusModal: () => undefined,
			modalsChanged: () => {
				modals.place(RECT, modals.isAsking(), SCRIM);
			},
		});
	});

	it("dims the window under a sheet", () => {
		modals.openModal({ kind: "notification-history", rows: [] });
		expect(dim()).toBe(SCRIM);
	});

	it("leaves it clear around the history dropped from the bell", () => {
		const id = modals.openModal({
			kind: "notification-history",
			rows: [],
			anchor: BELL,
		});
		expect(backgrounds.filter((color) => color !== CLEAR)).toEqual([]);
		// A sheet over it dims, and the popover alone again does not.
		const sheet = modals.openModal({ kind: "chord-help", rows: [] });
		expect(dim()).toBe(SCRIM);
		modals.closeModal(sheet);
		expect(dim()).toBe(CLEAR);
		modals.closeModal(id);
		expect(dim()).toBe(CLEAR);
	});
});
