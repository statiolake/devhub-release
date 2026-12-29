/**
 * What the window's document asks about the window itself: how it is drawn and
 * where its keyboard is, its sheets and menus, the clipboard, files dropped on
 * a page, a deck saved, and what a page could not do.
 */

import type { AppModel } from "../../model/appModel.js";
import { access, writeFile } from "node:fs/promises";
import { PROJECTION_CALLS } from "../../ipc/appShell.js";
import { CLIPBOARD_CALLS } from "../../ipc/clipboard.js";
import { CONTEXT_MENU_CALLS } from "../../ipc/contextMenu.js";
import { LIGHTBOX_CALLS } from "../../ipc/lightbox.js";
import { MODAL_CALLS } from "../../ipc/modals.js";
import { PAGE_CALLS } from "../../ipc/page.js";
import { PAGE_DROP_CALLS } from "../../ipc/pageDrops.js";
import { PAGE_HOST_PAGE_CALLS } from "../../ipc/pageHost.js";
import { SLIDE_CALLS } from "../../ipc/slides.js";
import { SAID_CALLS } from "../../ipc/said.js";
import { WEB_PICTURE_CALLS } from "../../ipc/webPicture.js";
import { WINDOW_CALLS } from "../../ipc/window.js";

import type { EditorHost } from "../editorHost/editorHost.js";
import { electron } from "../electron.js";
import { answerCalls, type PageAnswers } from "../pageIpc.js";
import { askForPage, type Questions } from "../questions/questions.js";
import { writeClipboardImage } from "./clipboardImage.js";
import { putClipboardText } from "./clipboardText.js";
import { popupContextMenu } from "./contextMenu.js";
import { placeDroppedFiles } from "./droppedFiles.js";
import { documentRegionOf } from "./keySurface.js";
import type { KeyboardPlace } from "./keyboardPlace.js";
import { noticeOf, type Notices } from "./notices.js";
import type { Projection } from "./projection.js";
import type { RegionInstances } from "./regionInstances.js";
import { shellThemeIfInstalled } from "./shellTheme.js";
import { shellWindow, shellDocument } from "./shellWindow.js";
import {
	saveSlideImages,
	saveSlidesPdf,
	type SlideExportHost,
} from "./slideExport.js";
import { askWeb, readWebPicture } from "./webPicture.js";

/** What the window's questions are answered from. */
export interface WindowCallParts {
	readonly projection: Projection;
	readonly model: () => AppModel;
	readonly notices: Notices;
	readonly questions: Questions;
	readonly keyboard: KeyboardPlace;
	readonly editors: EditorHost;
}

export function answerWindowCalls(
	ipc: PageAnswers,
	/** The region's instance a request names; an ended one is refused. */
	region: RegionInstances["get"],
	parts: WindowCallParts,
): void {
	const { projection, model, notices, questions, keyboard, editors } = parts;
	answerCalls(ipc, PAGE_CALLS, {
		// A failure that *began* on a page arrives here, and goes out on the
		// same channel every failure main raises goes out on. One display site,
		// one lifetime rule, whichever page the failure began on. One way, and
		// received-is-never-raised on the page side, is what keeps this from
		// being a loop — see `raiseFailure` in `ipc/page.ts`.
		raiseFailure: (error) => {
			notices.report(noticeOf(error));
		},
		onTheme: () => shellThemeIfInstalled()?.palette(),
	});
	answerCalls(ipc, PROJECTION_CALLS, {
		onSnapshot: () => projection.shown(),
		onPromptCaches: () => projection.promptCaches(),
	});
	answerCalls(
		ipc,
		SAID_CALLS,
		{
			askSaid: () => {
				shellWindow().document.tell(SAID_CALLS.onSaid, null);
			},
		},
		shellDocument,
	);
	// The window, as the document draws it and says its focus of it.
	answerCalls(
		ipc,
		WINDOW_CALLS,
		{
			started: () => shellWindow().documentRead(),
			onWindowTitle: () => shellWindow().window.getTitle(),
			onWindowArrangement: () => shellWindow().arrangement(),
			onPlaceKeyboard: () => shellWindow().keyboardAsked(),
			// The keys' surface, and whether the person put them there
			// (`ShellWindow.regionFocused`).
			contentFocused: (focus) => {
				shellWindow().regionFocused(focus);
			},
			walkHistory: ({ direction, region, tab }) => {
				keyboard.history(direction, documentRegionOf(region), tab);
			},
			keyboardLanded: (sequence) => {
				shellWindow().keyboardLanded(sequence);
			},
			findHere: (here) => {
				keyboard.findHere = here;
			},
			questionHere: (there) => {
				keyboard.questionHere = there;
			},
			compositionChanged: (composing) => {
				shellWindow().modals.compositionChanged(composing);
			},
			// A landed placement that did not hold: logged with where the
			// focus was, every time; one that missed again after the document
			// placed it again is the person's to know, with 「もう一度」.
			keyboardChecked: (check) => {
				keyboard.checked(check);
			},
			focusSurface: () => {
				keyboard.placeOnSurface();
			},
		},
		shellDocument,
	);
	answerCalls(ipc, MODAL_CALLS, {
		// One way in and one way out for every modal DevHub shows. Main owns the
		// set that is open because the overlay view is a fact about the window,
		// not about whichever page happened to ask.
		openModal: (request) => {
			const { modals } = shellWindow();
			// A press in the document, just now.
			const act = modals.act();
			return modals.openModal(request, act);
		},
	});
	answerCalls(ipc, CONTEXT_MENU_CALLS, {
		// A row's context menu (or a diagram's), as a native menu over the
		// window, at the point the document asked, in the window's coordinates.
		showContextMenu: (request) =>
			popupContextMenu(shellWindow().window, request),
	});
	answerCalls(ipc, LIGHTBOX_CALLS, {
		lightboxOpen: (page, open) => {
			keyboard.lightboxOpen(page, open);
		},
	});
	answerCalls(ipc, CLIPBOARD_CALLS, {
		readClipboard: () => electron.clipboard.readText(),
		writeClipboard: (text) => putClipboardText(text),
		writeClipboardImage: (png) => writeClipboardImage(png),
		writeClipboardRich: ({ text, html }) =>
			electron.clipboard.write([
				new electron.ClipboardItem({ "text/plain": text, "text/html": html }),
			]),
	});
	// Files from the OS dropped on an Agent's page: how they go in, asked
	// in the quick pick, and a copy into the Workspace's folder made here.
	answerCalls(
		ipc,
		PAGE_DROP_CALLS,
		{
			placeDroppedFiles: (workspaceId, paths, canAttach) =>
				placeDroppedFiles(
					{
						questions,
						location: (id) => model().workspace(id)?.location,
						copy: (id, dropped) => editors.copyDropped(id, dropped),
					},
					workspaceId,
					paths,
					canAttach,
				),
		},
		shellDocument,
	);
	answerCalls(
		ipc,
		PAGE_HOST_PAGE_CALLS,
		{
			askPage: (_side, request) => askForPage(questions, request),
			tellPage: (_side, said) => {
				notices.report(said);
			},
		},
		region,
	);
	// A deck from a GUI Agent's answer, saved where the person says, the
	// dialog a sheet over the window (`slideExport.ts`).
	const slideExport: SlideExportHost = {
		showSaveDialog: (options) =>
			electron.dialog.showSaveDialog(shellWindow().window, options),
		createWindow: (options) => new electron.BrowserWindow(options),
		writeFile: (path, bytes) => writeFile(path, bytes),
		exists: (path) =>
			access(path).then(
				() => true,
				() => false,
			),
		ask: (request) => askForPage(questions, request),
	};
	answerCalls(ipc, SLIDE_CALLS, {
		saveSlidesPdf: (request) => saveSlidesPdf(slideExport, request),
		saveSlideImages: (request) => saveSlideImages(slideExport, request),
	});
	answerCalls(ipc, WEB_PICTURE_CALLS, {
		readWebPicture: (url) => readWebPicture(askWeb(electron.net), url),
	});
}
