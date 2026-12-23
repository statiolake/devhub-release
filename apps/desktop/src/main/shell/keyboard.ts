/**
 * Main's key layer: where the one key-binding table (`model/keybindings.ts`,
 * `docs/keybindings.md`) meets Electron, in front of every web contents.
 *
 * Every `WebContents` DevHub owns — the window's document, each browser tab's
 * page, the Settings window — gets the same handler. Each key is read in Vim
 * notation (`model/vimKeys.ts` `readKey`, by the character printed on the
 * key) and looked up in `global`'s bindings and the focused region's
 * (`MainKeymap`, `keyRouter.ts`): a binding runs its command and the key never
 * reaches the surface; a prefix of one is held; anything else is the focused
 * thing's own and travels on untouched (the Editor's engine looks up its own
 * modes' bindings there). There is one router for the whole process and
 * therefore **one queue**: starting a sequence over a terminal and completing
 * it over an editor is one sequence, and no surface holds half of one that a
 * switch away from it could strand.
 *
 * Moving the keyboard does **not** disarm it, and that is a decision rather
 * than an omission. It used to: every `focus` on every web contents cleared
 * the armed prefix. That was written for a window with two pages in it, where
 * the keyboard moving between contents was rare. A focus move between the
 * window's regions — the Sidebar, the Agents, the Editor, a browser tab's
 * page, the picker — is what using the app looks like, so the old rule would
 * have cancelled chords for going on with the work. The prefix belongs to the
 * application for one second; see `KeyRouter.disarm`.
 *
 * `before-input-event` is the only place this can work. A chord typed in the
 * Editor, a terminal or a browser tab's page has to be caught before that
 * surface sees it, and only
 * the main process sits in front of every surface at once. A completed chord
 * is `preventDefault`ed rather than merely acted on, so its keys never reach
 * the surface underneath.
 *
 * It is **not** in front of an input method. On macOS Chromium lets the input
 * method see a key first, and a key the input method takes is never raised as
 * `before-input-event` at all — with Japanese input on, the second stroke of a
 * chord would simply become preedit text. The prefix is Command-modified,
 * which an input method leaves alone, so it always arrives; and while it is
 * armed the input source is an ASCII-capable one (`chordInputSource.ts`), so
 * the second stroke arrives too, as the character it is.
 *
 * Sitting in front of every surface is also what lets this module answer the
 * Mac's editing keys for the one surface that cannot answer them itself:
 * they are a text field's own keys, not the table's (the table's boundary). See
 * `editingCommands.ts`: Cmd+A in a Settings text box is decided here, per web
 * contents, because a menu accelerator would decide it for the whole
 * application and take Select All away from the editor.
 *
 * While a sequence waits for its next key the window shows the keys so far,
 * in the title bar (`shell/ChordKeys.tsx`), and the Sidebar's rows wear
 * their digits (`setArmingObserver`).
 */

import { selectedWorkspace } from "../../model/sidebarOrder.js";
import {
	isPaneCommandName,
	type PaneCommandName,
} from "../../model/paneCommands.js";
import { electron } from "../electron.js";
import {
	isModifierEvent,
	isModifierKey,
	type Key,
	readKey,
} from "../../model/vimKeys.js";
import {
	extensionCommandOf,
	MainKeymap,
	type Binding,
	type ExtensionCommand,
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
import {
	type BrowserCommandId,
	isBrowserCommand,
} from "../../model/browserCommands.js";
import {
	resolveChord,
	type ChordEffect,
	type PlainCommandId,
	type KeyStroke,
} from "./chords.js";
import { KeyRouter, type RoutedKey } from "./keyRouter.js";
import type { TerminalZoomDirection } from "../../model/terminalZoom.js";
import type { AppSnapshotWire } from "../../ipc/appShell.js";
import type { FindAct } from "../../ipc/window.js";
import { Refusal } from "../../model/refusal.js";

/** An effect the host's table performs: all but those whose owner says whether it had something to do. */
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
 * What each effect of a chord does, by its kind: one nobody performs does
 * not compile. The Orchestrator's start is waited for by who runs it by its
 * name (`CommandRan.settled`); any other is done once it is called, and one
 * that settles later says its failure (`ChordHost.reportFailure`).
 */
export type ChordEffects = {
	readonly [K in ActedKind]: (
		effect: ActedEffectOf<K>,
	) => K extends "orchestrator_start" ? Promise<void> : void | Promise<void>;
};

/**
 * What a chord needs from the rest of the app (`chordHost.ts`): what each
 * effect does, and the questions and the acts that are no effect of the
 * registry's commands.
 *
 * Deliberately the same handful of commands the rest of DevHub can already be
 * asked for by pointing at something: a chord is another way to raise a command
 * DevHub has, never a second implementation of one.
 */
export interface ChordHost extends ChordEffects {
	/** The model as the page sees it, with what main alone knows that a command is resolved by. */
	snapshot(): AppSnapshotWire;
	/**
	 * Somebody did something on this surface — a key the chords and the
	 * history keys did not want (a modifier alone aside), a click, a scroll.
	 * Main decides whether that surface is a place (`isDestinationSurface`),
	 * and if so the place on screen enters Back and Forward's history.
	 */
	interacted(surface: KeySurface): void;
	/**
	 * A key went down, whatever it is for and wherever it goes: a question
	 * that came up by itself waits until none has for a while
	 * (`Modals.keyPressed`).
	 */
	keyPressed(): void;
	/**
	 * Where input to `contents` lands: the region of the window's document
	 * that holds its focus, or the page `contents` is (`keySurface.ts`).
	 */
	surfaceOf(contents: Electron.WebContents): KeySurface;
	/**
	 * Whether this key to `contents` was taken to wait for the keyboard's
	 * placement to land (`heldKeys.ts`): it is typed again then.
	 */
	held(contents: Electron.WebContents, input: Electron.Input): boolean;
	/**
	 * `pane …` / `term …` from a binding, its args the words after the
	 * name: run for the person; a failure is said.
	 */
	runPaneCommand(name: PaneCommandName, args: readonly string[]): void;
	/**
	 * Whether a question of the whole window has the keyboard: no key acts
	 * behind it, and the question itself says so (`Modals.standsBefore`).
	 */
	questionStandsBefore(): boolean;
	/** A key's command had nothing to act on: answered where the keys are (`Panes.nothingToDo`). */
	nothingToDo(): void;
	/**
	 * `show_page:<owner/repo>`: that extension's page, a pane of the
	 * Workspace's tree right of the focused one.
	 */
	showPage(workspaceId: string, repository: string): void;
	/**
	 * A browser pane's act on the page in front of the Workspace's browser
	 * (`BrowserCommandId`). Answers whether it took the key: `Esc` with
	 * nothing under way declines, and the key travels on to the page.
	 */
	browserCommand(workspaceId: string, command: BrowserCommandId): boolean;
	/**
	 * The one find bar, on the page with the keyboard. Answers whether it took
	 * the key: a page that cannot be searched, and a step with no bar open,
	 * decline it.
	 */
	findInPage(act: FindAct): boolean;
	/** `focus_question`. Answers whether a question waits where the keyboard is. */
	focusQuestion(): boolean;
	/**
	 * Zoom every Agent pane's text one step, or forget the zoom.
	 *
	 * Answers whether it acted. It declines while a question is up — that is
	 * main's fact to know, not one to read off a URL — and a key it declined is
	 * left alone rather than swallowed, so it reaches the surface underneath
	 * exactly as an unbound key does.
	 */
	terminalZoom(direction: TerminalZoomDirection): boolean;
	/**
	 * Run an extension's command, or the person's own (`ext:o/r:id`,
	 * `user:id`), for the Workspace in view, through the broker; a failure
	 * (no such extension or command, one that throws) is said, never
	 * swallowed.
	 */
	runExtensionCommand(command: ExtensionCommand, args: readonly string[]): void;
	/** What a key could not do, or a command of one that settled later and failed: said where the person sees it. */
	reportFailure(error: unknown): void;
}

/**
 * The input source that follows the arming, once the keyboard is installed.
 *
 * Nothing routes a key before `installMainKeyboard` attaches the handler, so the
 * only arming it can miss is a test's driving `handleInput` directly.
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

/** Told of the sequence under way each time it grows (`ArmingListener.armed`), and `undefined` when it ends. */
type ArmingObserver = (
	armed:
		| { readonly keys: readonly Key[]; readonly digits: readonly number[] }
		| undefined,
) => void;

export function setArmingObserver(observer: ArmingObserver | undefined): void {
	armingObserver = observer;
}
let installed = false;

/** Option is never Meta at main's layer, as in the Editor (`editor/page/mount.tsx`). */
const NO_LAYOUT = { base: () => undefined };

/**
 * One Electron input event as main's layer reads it: the key in Vim
 * notation, read by the Editor's own reader (`model/vimKeys.ts`), so a
 * binding means the same key at both layers. A key of a composition, a
 * dead key and a lone modifier are no key.
 */
export function routedKeyOf(
	input: Electron.Input,
	surface: KeySurface,
): RoutedKey {
	const read = readKey(
		{
			key: input.key,
			code: input.code,
			ctrlKey: input.control,
			altKey: input.alt,
			metaKey: input.meta,
			shiftKey: input.shift,
			isComposing: input.isComposing,
		},
		false,
		NO_LAYOUT,
	);
	return {
		key: read.kind === "key" ? read.key : undefined,
		modifier: isModifierEvent(input),
		isAutoRepeat: input.isAutoRepeat,
		region: keyPlaceOf(surface),
	};
}

/** The event as the editing keys and the history's interaction rule read it. */
function strokeOf(input: Electron.Input): KeyStroke {
	return {
		key: input.key.length === 1 ? input.key : input.key.toLowerCase(),
		code: input.code,
		command: input.meta,
		shift: input.shift,
		option: input.alt,
		control: input.control,
		isAutoRepeat: input.isAutoRepeat,
	};
}

/** Whether the event is a modifier and nothing else. */
function isModifierCode(code: string): boolean {
	return /^(Shift|Control|Alt|Meta|OS)(Left|Right)?$|^CapsLock$|^Fn$/u.test(
		code,
	);
}

/** What running a command came to: it acted, had nothing to act on, or its owner declined the key. */
export type CommandOutcome = "done" | "nothing" | "declined";

/**
 * What running a command came to, and, for one whose act settles later
 * (`orchestrator_start`), that act: resolved once done, rejected with why
 * it failed.
 */
interface CommandRan {
	readonly outcome: CommandOutcome;
	readonly settled?: Promise<void>;
}

function perform(
	host: ChordHost,
	effect: ChordEffect,
	reason?: "explicit",
): CommandRan {
	if (effect.kind === "terminal-zoom")
		// Main declines a zoom while a question is up: the key travels on.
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
	// Nobody waits for one that settles later: its failure is said.
	if (settling instanceof Promise)
		settling.catch((error: unknown) => {
			host.reportFailure(error);
		});
	return { outcome: "done" };
}

/** Do `effect`, by the host's row of its kind. */
function act<K extends ActedKind>(
	host: ChordEffects,
	effect: ActedEffectOf<K> & { readonly kind: K },
): void | Promise<void> {
	return host[effect.kind](effect);
}

/**
 * Run one command of the registry, the way its key would.
 *
 * The one path a command takes whether it was reached by a key (main's or
 * the Editor's), named on the command line or asked for by an
 * extension, so they cannot disagree about what it does. Answers whether
 * it did anything: a command with nothing to act on is a no-op.
 * `reason: "explicit"` is the command line's: a command chosen by name is going
 * somewhere on purpose, so a selection it makes is a place in Back and
 * Forward at once, where the same command from its key may be stepping
 * past places (`Cmd+Q N`).
 */
export function runCommand(
	host: ChordHost,
	commandId: string,
	args: readonly string[] = [],
	reason?: "explicit",
): boolean {
	return said(host, commandRan(host, commandId, args, reason)) === "done";
}

/**
 * `runCommand` for who waits for the command chosen by its name (the command
 * line, a button, a phone): nothing once it is done, or that it has nothing
 * to act on now, by its title. What settles later is waited for, and its
 * failure is the caller's to say.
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

/** A failure of what settles later, said: nobody waits for a key's. */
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
	reason?: "explicit",
): CommandRan {
	const extension = extensionCommandOf(commandId);
	if (extension !== undefined) {
		host.runExtensionCommand(extension, args);
		return { outcome: "done" };
	}
	if (isPaneCommandName(commandId)) {
		// `pane` / `term`: the words are the command's (`model/paneCommands.ts`).
		host.runPaneCommand(commandId, args);
		return { outcome: "done" };
	}
	if (!isBoundCommandId(commandId)) {
		// The Editor's commands are bound in its modes and run there; any
		// other name is none DevHub has. Said, never dropped.
		host.reportFailure(new Refusal(notACommand(commandId)));
		return { outcome: "nothing" };
	}
	const snapshot = host.snapshot();
	if (isPageCommandId(commandId)) {
		const inView = selectedWorkspace(snapshot);
		if (inView === undefined) return { outcome: "nothing" };
		host.showPage(inView.id, pageCommandRepository(commandId));
		return { outcome: "done" };
	}
	const effect = resolveChord(commandId, snapshot);
	// A browser command's keys are the page's too (Esc, Alt+arrows): when the
	// browser has nothing to do with one, it travels on to the page.
	if (!effect)
		return { outcome: isBrowserCommand(commandId) ? "declined" : "nothing" };
	return perform(host, effect, reason);
}

/** Run what a binding names, with its arguments. */
export function runBinding(host: ChordHost, binding: Binding): CommandOutcome {
	return said(host, commandRan(host, binding.command, binding.args));
}

/**
 * Decide one key event and, when the table's first layer wants it, take it.
 *
 * Exported so the whole decision can be tested against the exact `Input`
 * objects Electron delivers without an Electron window to attach to. `take`
 * is what `preventDefault` would do; `editing` runs one of the Mac's
 * editing keys on the web contents.
 */
export function handleInput(
	host: ChordHost,
	input: Electron.Input,
	surface: KeySurface,
	take: () => void,
	editing: (role: EditingRole) => void,
): void {
	if (input.type !== "keyDown") return;
	if ("url" in surface && surface.recordsKeys === true) return;
	const decision = router.route(routedKeyOf(input, surface));
	// `forward` and `pass` both mean the same thing to Electron: leave the
	// event alone and let the surface have it. They are separate decisions
	// because they mean different things to a reader.
	if (decision.kind === "forward") return;
	if (decision.kind === "pass") {
		const stroke = strokeOf(input);
		// No binding wants this key: it is the focused thing's own. Typed
		// here, it is somebody being here (Back and Forward's history) —
		// not a lone modifier.
		if (!isModifierCode(stroke.code)) host.interacted(surface);
		// The Mac's editing keys, on a surface that has no menu to answer
		// them: DevHub's own chrome (`editingCommands.ts`). They are the text
		// field's own keys, not the table's.
		const command = editingCommandFor(surface, stroke);
		if (!command) return;
		take();
		editing(command.role);
		return;
	}
	// A question stands: what the keys name is not done behind it. A binding
	// of one key is the question's own then, as if bound to nothing.
	if (decision.kind === "run" && host.questionStandsBefore()) {
		if (decision.binding.keys.length > 1) take();
		return;
	}
	// A one-key binding whose owner declines it (a zoom while a picker is
	// up) leaves the key to the surface, as if it were bound to nothing.
	if (decision.kind === "run" && decision.binding.keys.length === 1) {
		if (runBinding(host, decision.binding) !== "declined") take();
		return;
	}
	// Everything else is the table's: armed, cancelled, consumed or run.
	// Taken *before* the command is resolved, so a binding whose command has
	// nothing to act on is still swallowed — a half-eaten sequence reaching
	// a surface would be worse than one that did nothing.
	take();
	if (decision.kind !== "run") return;
	// A command with nothing to act on — no agents, no seventh workspace,
	// nothing closed to open again — is no failure: the pane's edge answers.
	if (runBinding(host, decision.binding) === "nothing") host.nothingToDo();
}

/**
 * A pointer input that is somebody doing something where it landed: a press
 * of the ordinary buttons (a drag starts with one) or a scroll that moves.
 * Not a move, not the side buttons, which are Back and Forward
 * (`historyButtons.ts`), and not a wheel event that moves nothing — the one
 * a trackpad sends when fingers merely rest on it.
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
 * A key input that is somebody doing something where the keys are: a key
 * pressed that is not a modifier alone (the first half of every chord, of
 * Cmd+Tab out of DevHub) — what `isPointerInteraction` is for the pointer.
 */
export function isKeyInteraction(input: {
	readonly type: string;
	readonly key: string;
}): boolean {
	return input.type === "keyDown" && !isModifierKey(input.key);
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

/**
 * Adopt the table the configuration produced: the router is one object for
 * the whole process (one arming, one table), and this is called again
 * every time the file changes (`runningKeymap.ts`).
 */
export function setKeymap(keymap: MainKeymap): void {
	router.setKeymap(keymap);
}

/**
 * Install once, for every web contents this process will ever own.
 *
 * `port` is the input source the chords switch (see `chordInputSource.ts`) —
 * none where there is no input source to switch (`chordInputSourcePort`). A
 * failure of its is said as a key's is.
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
	// Leaving DevHub ends a chord. See `KeyRouter.leave`.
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

/** For tests only: forget the arming between cases. */
export function resetChordRouterForTests(): void {
	router.forgetArmingForTests();
}
