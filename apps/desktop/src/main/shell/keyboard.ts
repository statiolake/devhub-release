/**
 * Main's key layer: where the one key-binding table (`docs/keybindings.md`)
 * meets Electron, in front of every web contents (`docs/window-and-pages.md`,
 * "Chords are answered in main").
 *
 * There is one router for the whole process and therefore **one queue**:
 * starting a sequence over a terminal and completing it over an editor is one
 * sequence, and no surface holds half of one that a switch away from it could
 * strand.
 *
 * The Mac's editing keys are answered here too, for the one surface that cannot
 * answer them itself (`editingCommands.ts`).
 */

import type { NavigationReason } from "../../model/intents.js";
import {
	isPaneCommandName,
	type PaneCommandName,
} from "../../model/paneCommands.js";
import { electron } from "../electron.js";
import {
	isModifierEvent,
	type Key,
	readKey,
	type KeyInput,
} from "../../model/vimKeys.js";
import {
	extensionCommandOf,
	MainKeymap,
	type Binding,
} from "../../model/keybindings.js";
import { hostPlatform } from "../../model/keyNotation.js";
import { ChordInputSource, type InputSourcePort } from "./chordInputSource.js";
import { editingCommandFor, type EditingRole } from "./editingCommands.js";
import { keyPlaceOf, type KeySurface } from "./keySurface.js";
import {
	notACommand,
	isBoundCommandId,
	isPageCommandId,
	pageCommandRepository,
	commandById,
} from "../../model/commands.js";
import type { LineAnswer } from "../../model/commandLine.js";
import { isBrowserCommand } from "../../model/browserCommands.js";
import {
	resolveChord,
	type ChordEffect,
	type CommandGround,
	type PlainCommandId,
} from "./chords.js";
import { KeyRouter, type RoutedKey } from "./keyRouter.js";
import type { ZoomStep } from "../../model/terminalZoom.js";
import { Refusal } from "../../model/refusal.js";
import type { ExtensionCommands } from "./extensionCommands.js";
import type { BrowserHost } from "../browser/browserHost.js";
import type { PagesShown } from "./pagesShown.js";
import type { ShellWindow } from "./shellWindow.js";
import type { KeyboardPlace } from "./keyboardPlace.js";

/** The effects that always act: all but those whose owner says whether it had something to do. */
type ActedEffect = Exclude<
	ChordEffect,
	{
		readonly kind:
			| "terminal-zoom"
			| "browser"
			| "find-in-page"
			| "focus-question";
	}
>;
type ActedKind = ActedEffect["kind"];
type ActedEffectOf<K extends ActedKind> = K extends PlainCommandId
	? { readonly kind: PlainCommandId }
	: Extract<ActedEffect, { readonly kind: K }>;

/**
 * What each effect of a chord does, by its kind. The Orchestrator's start is
 * waited for by who runs it by its name (`CommandRan.settled`); any other is
 * done once it is called, and one that settles later says its failure
 * (`ChordHost.reportFailure`).
 */
export type ChordEffects = {
	readonly [K in ActedKind]: (
		effect: ActedEffectOf<K>,
	) => K extends "orchestrator_start" ? Promise<void> : void | Promise<void>;
};

/**
 * What a chord needs from the rest of the app (`chordHost.ts`): the commands
 * DevHub can already be asked for by pointing at something, never a second
 * implementation of one.
 */
export interface ChordHost extends ChordEffects {
	ground(): CommandGround;
	/**
	 * Somebody did something on this surface: a key nothing here wanted, a click,
	 * a scroll. Whether it is a place is main's to say (`isDestinationSurface`).
	 */
	interacted(surface: KeySurface): void;
	keyPressed(): void;
	surfaceOf(contents: Electron.WebContents): KeySurface;
	/**
	 * Whether this key to `contents` was taken to wait for the keyboard's
	 * placement to land (`heldKeys.ts`).
	 */
	readonly held: ShellWindow["holdKey"];
	/**
	 * `pane …` / `term …` from a binding, its args the words after the name. A
	 * failure is said.
	 */
	runPaneCommand(name: PaneCommandName, args: readonly string[]): void;
	questionStandsBefore(): boolean;
	/** Answered where the keys are (`Panes.nothingToDo`). */
	nothingToDo(): void;
	readonly showPage: PagesShown["showPage"];
	readonly browserCommand: BrowserHost["command"];
	readonly findInPage: KeyboardPlace["findInPage"];
	focusQuestion(): boolean;
	/**
	 * Zoom every Agent pane's text one step, or forget the zoom. Declined while a
	 * question is up.
	 */
	terminalZoom(direction: ZoomStep): boolean;
	readonly runExtensionCommand: ExtensionCommands["runBoundExtensionCommand"];
	/**
	 * What a key could not do, or a command of one that settled later and failed:
	 * said where the person sees it.
	 */
	reportFailure(error: unknown): void;
}

/**
 * Made when the keyboard is installed: nothing routes a key before that but a
 * test driving `handleInput` directly.
 */
let inputSource: ChordInputSource | undefined;
let armingObserver: ArmingObserver | undefined;
const router = new KeyRouter(new MainKeymap([], hostPlatform()), {
	armed: (keys, digits) => {
		if (keys.length === 1) inputSource?.armed();
		armingObserver?.({ keys, digits });
	},
	disarmed: () => {
		armingObserver?.(undefined);
	},
});

/** `undefined` when the sequence ends. */
type ArmingObserver = (
	armed:
		| { readonly keys: readonly Key[]; readonly digits: readonly number[] }
		| undefined,
) => void;

export function setArmingObserver(observer: ArmingObserver | undefined): void {
	armingObserver = observer;
}
let installed = false;

/** Option is never Meta at main's layer, as in the Editor. */
const NO_LAYOUT = { base: () => undefined };

const keyInputOf = (input: Electron.Input): KeyInput => ({
	key: input.key,
	code: input.code,
	ctrlKey: input.control,
	altKey: input.alt,
	metaKey: input.meta,
	shiftKey: input.shift,
	isComposing: input.isComposing,
});

/**
 * The key in Vim notation, read by the Editor's own reader, so a binding means
 * the same key at both layers.
 */
export function routedKeyOf(
	input: Electron.Input,
	surface: KeySurface,
): RoutedKey {
	const read = readKey(keyInputOf(input), false, NO_LAYOUT);
	return {
		key: read.kind === "key" ? read.key : undefined,
		modifier: isModifierEvent(input),
		isAutoRepeat: input.isAutoRepeat,
		region: keyPlaceOf(surface),
	};
}

/**
 * `declined`: its owner leaves the key to the surface, as if it were bound to
 * nothing.
 */
export type CommandOutcome = "done" | "nothing" | "declined";

/** With, for one whose act settles later (`orchestrator_start`), that act. */
interface CommandRan {
	readonly outcome: CommandOutcome;
	readonly settled?: Promise<void>;
}

function perform(
	host: ChordHost,
	effect: ChordEffect,
	reason?: NavigationReason,
): CommandRan {
	if (effect.kind === "terminal-zoom")
		return {
			outcome: host.terminalZoom(effect.direction) ? "done" : "declined",
		};
	if (effect.kind === "find-in-page")
		return { outcome: host.findInPage(effect.act) ? "done" : "declined" };
	if (effect.kind === "focus-question")
		return { outcome: host.focusQuestion() ? "done" : "nothing" };
	if (effect.kind === "browser")
		return {
			outcome: host.browserCommand(effect.workspaceId, effect.command)
				? "done"
				: "declined",
		};
	if (effect.kind === "orchestrator_start")
		return { outcome: "done", settled: host[effect.kind](effect) };
	const settling = act(
		host,
		effect.kind === "select-context"
			? { ...effect, reason: effect.reason ?? reason }
			: effect,
	);
	if (settling instanceof Promise)
		settling.catch((error: unknown) => {
			host.reportFailure(error);
		});
	return { outcome: "done" };
}

function act<K extends ActedKind>(
	host: ChordEffects,
	effect: ActedEffectOf<K> & { readonly kind: K },
): void | Promise<void> {
	return host[effect.kind](effect);
}

/**
 * Run one command of the registry, the way its key would: the one path, whether
 * it was reached by a key, named on the command line or asked for by an
 * extension. Answers whether it acted.
 *
 * `reason: "explicit"` is the command line's: a command chosen by name is going
 * somewhere on purpose, so a selection it makes is a place in Back and Forward
 * at once, where the same command from its key may be stepping past places
 * (`next_tab`).
 */
export function runCommand(
	host: ChordHost,
	commandId: string,
	args: readonly string[] = [],
	reason?: NavigationReason,
): boolean {
	return said(host, commandRan(host, commandId, args, reason)) === "done";
}

/**
 * `runCommand` for who waits for the command chosen by its name (the command
 * line, a button, a phone): nothing once it is done, or that it has nothing to
 * act on now. The failure of what settles later is the caller's to say.
 */
export async function runNamedCommand(
	host: ChordHost,
	commandId: string,
	args: readonly string[] = [],
): Promise<LineAnswer | undefined> {
	const ran = commandRan(host, commandId, args, "explicit");
	if (ran.outcome !== "done")
		return {
			kind: "refused",
			reason: `「${commandById(commandId)?.title ?? commandId}」は今は何もできません`,
		};
	await ran.settled;
	return undefined;
}

/** Nobody waits for a key's: a failure of what settles later is said. */
function said(host: ChordHost, ran: CommandRan): CommandOutcome {
	ran.settled?.catch((error: unknown) => {
		host.reportFailure(error);
	});
	return ran.outcome;
}

function commandRan(
	host: ChordHost,
	commandId: string,
	args: readonly string[],
	reason?: NavigationReason,
): CommandRan {
	const extension = extensionCommandOf(commandId);
	if (extension !== undefined) {
		host.runExtensionCommand(extension, args);
		return { outcome: "done" };
	}
	if (isPaneCommandName(commandId)) {
		host.runPaneCommand(commandId, args);
		return { outcome: "done" };
	}
	if (!isBoundCommandId(commandId)) {
		// The Editor's commands are bound in its modes and run there; any other name
		// is none DevHub has.
		host.reportFailure(new Refusal(notACommand(commandId)));
		return { outcome: "nothing" };
	}
	const ground = host.ground();
	if (isPageCommandId(commandId)) {
		const inView = ground.model.selectedWorkspaceId();
		if (inView === undefined) return { outcome: "nothing" };
		host.showPage(inView, pageCommandRepository(commandId));
		return { outcome: "done" };
	}
	const effect = resolveChord(commandId, ground);
	// A browser command's keys are the page's too (Esc, Alt+arrows): when the
	// browser has nothing to do with one, it travels on to the page.
	if (!effect)
		return { outcome: isBrowserCommand(commandId) ? "declined" : "nothing" };
	return perform(host, effect, reason);
}

export function runBinding(host: ChordHost, binding: Binding): CommandOutcome {
	return said(host, commandRan(host, binding.command, binding.args));
}

/**
 * Decide one key event and, when the table's first layer wants it, take it.
 * `editing` runs one of the Mac's editing keys on the web contents.
 *
 * Exported so the whole decision can be tested against the exact `Input`
 * objects Electron delivers without an Electron window to attach to.
 */
export function handleInput(
	host: ChordHost,
	input: Electron.Input,
	surface: KeySurface,
	take: () => void,
	editing: (role: EditingRole) => void,
): void {
	if (input.type !== "keyDown") return;
	if (surface.kind === "page" && surface.recordsKeys === true) return;
	const decision = router.route(routedKeyOf(input, surface));
	if (decision.kind === "forward") return;
	if (decision.kind === "pass") {
		// Typed here, it is somebody being here (Back and Forward's history); a lone
		// modifier is not.
		if (!isModifierEvent(input)) host.interacted(surface);
		const command = editingCommandFor(surface, keyInputOf(input));
		if (!command) return;
		take();
		editing(command.role);
		return;
	}
	// A question stands (`docs/window-and-pages.md`, "No key acts behind one").
	if (decision.kind === "run" && host.questionStandsBefore()) {
		if (decision.binding.keys.length > 1) take();
		return;
	}
	if (decision.kind === "run" && decision.binding.keys.length === 1) {
		if (runBinding(host, decision.binding) !== "declined") take();
		return;
	}
	// Taken *before* the command is resolved, so a binding whose command has
	// nothing to act on is still swallowed: a half-eaten sequence reaching a
	// surface would be worse than one that did nothing.
	take();
	if (decision.kind !== "run") return;
	// A command with nothing to act on (no agents, no seventh workspace, nothing
	// closed to open again) is no failure.
	if (runBinding(host, decision.binding) === "nothing") host.nothingToDo();
}

/**
 * A pointer input that is somebody doing something where it landed. Not the
 * side buttons, which are Back and Forward, and not a wheel event that moves
 * nothing: the one a trackpad sends when fingers merely rest on it.
 */
export function isPointerInteraction(input: {
	readonly type: string;
	readonly button?: string;
	readonly deltaX?: number;
	readonly deltaY?: number;
}): boolean {
	if (input.type === "mouseWheel")
		return (input.deltaX ?? 0) !== 0 || (input.deltaY ?? 0) !== 0;
	return (
		input.type === "mouseDown" &&
		(input.button === "left" ||
			input.button === "middle" ||
			input.button === "right")
	);
}

/**
 * A modifier alone is not one: it is the first half of every chord, and of
 * Cmd+Tab out of DevHub.
 */
export function isKeyInteraction(
	input: Pick<Electron.Input, "type" | "key" | "code">,
): boolean {
	return input.type === "keyDown" && !isModifierEvent(input);
}

function attach(contents: Electron.WebContents, host: ChordHost): void {
	// Every pointer event this contents receives passes here, so the test is a
	// field read; only a press or a scroll goes further. An input method's keys
	// come here and never to `before-input-event`.
	contents.on("input-event", (_event, input) => {
		if (input.type === "rawKeyDown" || input.type === "keyDown") {
			host.keyPressed();
		} else if (isPointerInteraction(input)) {
			host.interacted(host.surfaceOf(contents));
		}
	});
	contents.on("before-input-event", (event, input) => {
		if (input.type === "keyDown") host.keyPressed();
		if (host.held(contents, input)) {
			event.preventDefault();
			return;
		}
		handleInput(
			host,
			input,
			host.surfaceOf(contents),
			() => {
				event.preventDefault();
			},
			(role) => {
				contents[role]();
			},
		);
	});
}

/** Called again every time the file changes (`runningKeymap.ts`). */
export function setKeymap(keymap: MainKeymap): void {
	router.setKeymap(keymap);
}

/**
 * Install once, for every web contents this process will ever own.
 *
 * `port` is the input source the chords switch; none where there is no input
 * source to switch. A failure of its is said as a key's is.
 */
export function installMainKeyboard(
	port: InputSourcePort | undefined,
	host: ChordHost,
): void {
	if (installed) return;
	installed = true;
	if (port !== undefined)
		inputSource = new ChordInputSource(port, (failure) => {
			host.reportFailure(failure);
		});
	electron.app.on("did-resign-active", () => {
		router.leave();
	});
	electron.app.on("web-contents-created", (_event, contents) => {
		attach(contents, host);
	});
	for (const contents of electron.webContents.getAllWebContents()) {
		attach(contents, host);
	}
}

export function resetChordRouterForTests(): void {
	router.forgetArmingForTests();
}
