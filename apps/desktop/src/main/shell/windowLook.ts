/**
 * What DevHub looks like, told to whatever wears it. Which theme is worn is
 * `shellTheme.ts`'s.
 */

import { monospaceFontOf } from "../../model/fontFamily.js";
import type { MonospaceFont } from "../../model/fontFamily.js";
import {
	type AppAppearanceWire,
	APPEARANCE_CALLS,
} from "../../ipc/appShell.js";
import { failureText } from "../../model/failure.js";
import { appearanceWire } from "./snapshotWire.js";
import { shellWindow } from "./shellWindow.js";
import { shellThemeIfInstalled } from "./shellTheme.js";
import { themePublicationIfInstalled } from "./themePublication.js";
import { ThemePreview } from "./themePreview.js";
import { publishedThemeOf } from "../../model/publishedTheme.js";
import { type Notices, noticeAbout } from "./notices.js";
import type { Config } from "../../model/config.js";
import type { AppModel } from "../../model/appModel.js";
import type { EditorHost } from "../editorHost/editorHost.js";
import type { ExtensionHosts } from "../extensionHosts/hosts.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import { changed } from "../pageStates.js";

export interface WindowLookPorts {
	readonly config: () => Pick<Config, "appearance" | "terminal">;
	readonly model: () => Pick<AppModel, "terminalZoomPercent">;
	readonly notices: Pick<Notices, "answer">;
	readonly editors: () => Pick<EditorHost, "publishTheme">;
	readonly extensionHosts: () => Pick<ExtensionHosts, "themeChanged">;
	readonly publishLayoutState: () => void;
}

export class WindowLook {
	readonly #ports: WindowLookPorts;

	constructor(ports: WindowLookPorts) {
		this.#ports = ports;
	}

	readonly themePreview = new ThemePreview({
		theme: () => shellThemeIfInstalled(),
		choose: (rows, current) =>
			shellWindow().modals.choose({ kind: "theme-preview", rows, current }),
		report: (problem) => {
			this.#ports.notices.answer(
				noticeAbout("color_theme_unavailable", problem),
			);
		},
	});

	/** What an extension page's views and `ui.theme()` wear too. */
	editorFont(): MonospaceFont {
		return monospaceFontOf(this.appearance());
	}

	publishEditorLook(): void {
		this.#ports.editors().publishTheme();
		this.#ports.extensionHosts().themeChanged();
	}

	/**
	 * The size is the setting's, untouched: the zoom is a scale beside it
	 * (`model/terminalZoom.ts`).
	 */
	appearance(): AppAppearanceWire {
		const config = this.#ports.config();
		return appearanceWire(
			config.appearance,
			// A controller built without a theme (in a test) has DevHub's own.
			shellThemeIfInstalled()?.wornTheme(),
			config.terminal.mac_option_is_meta,
			this.#ports.model().terminalZoomPercent,
		);
	}

	publishAppearance(): void {
		this.publishTerminalTheme();
		this.publishEditorLook();
		changed(APPEARANCE_CALLS.onAppearance);
		// The title bar is one of the numbers the layout is made of: changing it
		// moves every child in the window.
		this.#ports.publishLayoutState();
	}

	/**
	 * Asked for again while its list stands, that list is the answer: the window
	 * comes forward with it.
	 */
	openThemePreview(): void {
		if (this.themePreview.isOpen) {
			shellWindow().comeForward();
			return;
		}
		void this.themePreview.open().catch((error: unknown) => {
			this.#ports.notices.answer(
				noticeAbout("color_theme_unavailable", failureText(error)),
			);
		});
	}

	publishTerminalTheme(): void {
		const publication = themePublicationIfInstalled();
		const theme = shellThemeIfInstalled();
		if (!publication || !theme) return;
		publication.publish(
			publishedThemeOf(theme.wornTheme(), theme.temporaryTheme() !== undefined),
		);
	}

	answer(ipc: PageAnswers): void {
		answerCalls(ipc, APPEARANCE_CALLS, {
			onAppearance: () => this.appearance(),
		});
	}
}
