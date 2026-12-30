/** What the window's document asks about the window itself. */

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
	region: RegionInstances["get"],
	parts: WindowCallParts,
): void {
	const { projection, model, notices, questions, keyboard, editors } = parts;
	answerCalls(ipc, PAGE_CALLS, {
		// One way: a page that is told a failure never raises it again
		// (`raiseFailure`, `ipc/page.ts`), which is what keeps this from being a
		// loop.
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
	answerCalls(
		ipc,
		WINDOW_CALLS,
		{
			started: () => shellWindow().documentRead(),
			onWindowTitle: () => shellWindow().window.getTitle(),
			onWindowArrangement: () => shellWindow().arrangement(),
			onPlaceKeyboard: () => shellWindow().keyboardAsked(),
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
		openModal: (request) => {
			const { modals } = shellWindow();
			const act = modals.act();
			return modals.openModal(request, act);
		},
	});
	answerCalls(ipc, CONTEXT_MENU_CALLS, {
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
