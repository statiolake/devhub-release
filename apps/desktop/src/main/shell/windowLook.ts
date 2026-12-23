/**
 * What DevHub looks like, told to whatever wears it: the window's document
 * and its layout, the browsers, the Editor pages, the extensions, and the
 * programs in its terminals. Which theme is worn is `shellTheme.ts`'s; here
 * it is told whenever it, or a setting it is made with, changes.
 */

import {
	type AppAppearanceWire,
	APPEARANCE_CALLS,
} from "../../ipc/appShell.js";
import { errorWireAt, withDetail, failureText } from "../../model/failure.js";
import { appearanceWire } from "../../model/wire.js";
import { shellWindow } from "./shellWindow.js";
import { shellThemeIfInstalled } from "./shellTheme.js";
import { themePublicationIfInstalled } from "./themePublication.js";
import { ThemePreview } from "./themePreview.js";
import { publishedThemeOf } from "../../model/publishedTheme.js";
import { noticeOf, type Notices } from "./notices.js";
import type { Config } from "../../model/config.js";
import type { AppModel } from "../../model/appModel.js";
import type { EditorHost } from "../editorHost/editorHost.js";
import type { ExtensionHosts } from "../extensionHosts/hosts.js";
import { answerCalls, type PageIpc } from "../pageIpc.js";
import { changed } from "../pageStates.js";

export interface WindowLookPorts {
	readonly config: () => Pick<Config, "appearance" | "terminal">;
	readonly model: () => Pick<AppModel, "terminalZoomPercent">;
	readonly notices: Pick<Notices, "answer">;
	readonly editors: () => Pick<EditorHost, "publishTheme">;
	readonly extensionHosts: () => Pick<ExtensionHosts, "themeChanged">;
	/** The window's layout, drawn again. */
	readonly publishLayoutState: () => void;
}

/** What DevHub looks like, and the telling of it. */
export class WindowLook {
	readonly #ports: WindowLookPorts;

	constructor(ports: WindowLookPorts) {
		this.#ports = ports;
	}

	/** Theme: Preview… (`themePreview.ts`). */
	readonly themePreview = new ThemePreview({
		theme: () => shellThemeIfInstalled(),
		choose: (rows, current) =>
			shellWindow().modals.choose({ kind: "theme-preview", rows, current }),
		report: (problem) => {
			this.#ports.notices.answer(
				noticeOf(withDetail(errorWireAt("color_theme_unavailable"), problem)),
			);
		},
	});

	/**
	 * The Editor's font: DevHub's monospace family, size and line height, the
	 * terminal panes' own. The Editor pages, an extension page's views and
	 * `ui.theme()` all wear this one.
	 */
	editorFont(): {
		readonly family: string;
		readonly size: number;
		readonly lineHeight: number;
	} {
		const appearance = this.appearance();
		return {
			family: appearance.terminalFontFamily,
			size: appearance.terminalFontSize,
			lineHeight: appearance.terminalLineHeight,
		};
	}

	/**
	 * The Editor's look (its theme or font) changed: the Editor pages and the
	 * page hosts, and the extensions' `ui.onDidChangeTheme`.
	 */
	publishEditorLook(): void {
		this.#ports.editors().publishTheme();
		this.#ports.extensionHosts().themeChanged();
	}

	/**
	 * What the window looks like, and the Agent panes' zoom beside it.
	 *
	 * The size is the setting's, untouched, and the zoom a scale of the
	 * whole page (`terminalZoom`) that the terminal pages and the
	 * conversations apply to themselves. A zoom that changed the font size
	 * alone left every other length on those pages — a row's leading, a
	 * float's padding, a badge's line, a border — where it was, so a zoomed
	 * pane looked cramped rather than bigger (`model/terminalZoom.ts`).
	 */
	appearance(): AppAppearanceWire {
		const config = this.#ports.config();
		return appearanceWire(
			config.appearance,
			// The colour theme's terminal colours. A controller built
			// without a theme (in a test) has DevHub's own.
			shellThemeIfInstalled()?.wornTheme(),
			config.terminal.mac_option_is_meta,
			this.#ports.model().terminalZoomPercent,
		);
	}

	/**
	 * Every page learns the appearance again: a setting changed, or the
	 * colour theme's terminal colours did.
	 */
	publishAppearance(): void {
		this.publishTerminalTheme();
		// The Editor's font is DevHub's monospace one.
		this.publishEditorLook();
		changed(APPEARANCE_CALLS.onAppearance);
		// The title bar is one of the numbers the layout is made of: changing
		// it moves every child in the window.
		this.#ports.publishLayoutState();
	}

	/**
	 * Theme: Preview…, from the command line or from Settings. Asked for again
	 * while its list stands, that list is the answer: no other is put up, and
	 * the window comes forward with the one there is.
	 */
	openThemePreview(): void {
		if (this.themePreview.isOpen) {
			shellWindow().comeForward();
			return;
		}
		void this.themePreview.open().catch((error: unknown) => {
			this.#ports.notices.answer(
				noticeOf(
					withDetail(
						errorWireAt("color_theme_unavailable"),
						failureText(error),
					),
				),
			);
		});
	}

	/**
	 * Tell the programs in DevHub's terminals the theme (`themePublication.ts`):
	 * its name, and the palette DevHub's own terminals are given under it,
	 * for the appearance worn now. Published
	 * whenever the appearance is, which is every change of theme, of
	 * appearance and of settings; an unchanged value goes nowhere.
	 */
	publishTerminalTheme(): void {
		const publication = themePublicationIfInstalled();
		const theme = shellThemeIfInstalled();
		if (!publication || !theme) return;
		publication.publish(
			publishedThemeOf(theme.wornTheme(), theme.temporaryTheme() !== undefined),
		);
	}

	/** Answers `APPEARANCE_CALLS`. */
	answer(ipc: Pick<PageIpc, "handle" | "on">): void {
		answerCalls(ipc, APPEARANCE_CALLS, {
			onAppearance: () => this.appearance(),
		});
	}
}
