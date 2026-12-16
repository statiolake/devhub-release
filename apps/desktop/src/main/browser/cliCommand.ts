/**
 * `devhub --tell browser <verb> …`: the words, as a `BrowserCommand`.
 *
 * The verbs are Playwright MCP's tools with the `browser_` taken off and `_`
 * as `-`, their arguments as flags of the same names (`--ref`, `--element`,
 * `--text`, `--submit`, `--slowly`, …), so an Agent that knows Playwright MCP
 * reads this without a table — the table is in `docs/browser.md` all the
 * same. Every verb takes `--tab N` (by index, from 0), and the asking Agent's
 * current tab is the default.
 *
 * A `-` where text is asked for (`type --text -`, `evaluate --function -`,
 * `fill-form --fields -`, `ask -`, `run -`) is read from the command's stdin.
 */

import type { BrowserCommand, FormField, Modifier } from "./driver.js";
import { SCRIPT_DEFAULT_TIMEOUT_MS, SCRIPT_MAX_TIMEOUT_MS } from "./script.js";
import { END_OF_OPTIONS, optionShaped } from "../cli/words.js";

/** A command line this vocabulary refuses: said as a usage error. */
export class BrowserUsage extends Error {}

export const BROWSER_USAGE = `browser (the workspace's browser, in a browser pane beside you: Playwright MCP's tools)
  To look at or screenshot a web page or a local dev server, use this browser:
  do not install Playwright or puppeteer, and do not write a browser script.
    browser navigate http://localhost:5173/
    browser wait-for --load
    browser take-screenshot --full-page        saved as a PNG: read that file
  browser navigate <url>                       browser_navigate: http(s), about:blank
                                               (a local HTML file: serve its folder
                                               over http, open it on localhost)
  browser navigate-back | navigate-forward     browser_navigate_back
  browser reload
  browser snapshot                             browser_snapshot: the page's accessibility
                                               tree, a [ref=eN] on each element (refs
                                               stay the same while the element exists)
  browser click --ref e6 [--element "Sign in"] [--double] [--button left|right|middle]
                [--modifiers Shift,Alt]        browser_click
  browser type --ref e5 --text <text|-> [--element …] [--submit] [--slowly]
                                               browser_type (replaces what the field held;
                                               --slowly presses key by key and appends)
  browser press-key <key>                      browser_press_key: Enter, a, Control+a
  browser hover --ref e6 [--element …]         browser_hover
  browser drag --start-ref e1 --end-ref e2 [--start-element … --end-element …]
  browser select-option --ref e7 --value a [--value b] [--element …]
  browser fill-form --fields <json|->          [{"name","type","ref","value"}, …]
  browser wait-for [--time S] [--text T] [--text-gone T] [--load] [--handed-back]
                                               the only waiting there is: no verb waits
                                               by itself (--load: until the page has
                                               loaded)
  browser tabs [list | new [<url>] [--incognito | --container <name>] [--background] | select <index> | close [<index>]]
  browser take-screenshot [--type png|jpeg] [--filename F] [--ref e6 --element …] [--full-page]
                                               the viewport, the full page, or the
                                               element --ref names; written to F (else
                                               a temporary file) and the answer says
                                               where. From a host, --json carries it
  browser evaluate --function <js|-> [--ref e6 --element …]
  browser console-messages | network-requests
  browser handle-dialog --accept|--dismiss [--prompt-text T]
  browser file-upload --path F [--path G] [--ref e9]
                                               send files to the file chooser the page
                                               opened (no dialog is shown while you act),
                                               or to the input --ref names; the person
                                               approves them unless they left sending to
                                               agents (then files inside the workspace's
                                               folder only). On this Mac only
  browser downloads                            your downloads: saved where (in the
                                               workspace's .devhub/downloads, never a
                                               dialog), or why not. Each answer also says
                                               the ones that ended since
  browser close                                closes your current tab
  browser ask <text|->                         hand the browser to the person (2FA, a
                                               captcha) and wait for them to hand it back
  browser status | log | cdp-endpoint
  browser run <script.js|-> [--timeout <ms>]   a script against Playwright's API (page,
                                               browser, context as globals; await at the
                                               top; what it returns comes back). No
                                               implicit waits; default timeout 60000 ms
  Every verb takes --tab <index>. Refused while the person has your workspace's
  browser switched off for agents (each workspace has its own mode, Off unless
  [browser] mode says otherwise): then ask the person to switch it on, and do not
  use a browser of your own instead. Refused too while they have taken it over.`;

interface Flags {
	readonly positional: string[];
	readonly values: Map<string, string[]>;
	readonly switches: Set<string>;
}

/**
 * `--container <name>`: a container of the Agent's own by name (made when
 * it has none of that name), or `full`, the full session.
 */
function containerOf(given: Flags): { container?: string } {
	const container = given.values.get("--container")?.[0];
	if (container === undefined) return {};
	if (container === "")
		throw new BrowserUsage(
			"--container takes a name of your own (letters, digits, '.', '_', '-'), or full (the full session).",
		);
	return { container };
}

function flags(
	words: readonly string[],
	values: readonly string[],
	switches: readonly string[],
): Flags {
	const all = {
		positional: [] as string[],
		values: new Map<string, string[]>(),
		switches: new Set<string>(),
	};
	for (let index = 0; index < words.length; index += 1) {
		const word = words[index]!;
		if (word === END_OF_OPTIONS) {
			all.positional.push(...words.slice(index + 1));
			break;
		}
		// An option's shape is an option (`../cli/words.ts`): known, taken;
		// otherwise refused, never text.
		if (optionShaped(word)) {
			const equals = word.indexOf("=");
			const name = equals > 2 ? word.slice(0, equals) : word;
			if (values.includes(name) || name === "--tab") {
				const value = equals > 2 ? word.slice(equals + 1) : words[++index];
				if (value === undefined)
					throw new BrowserUsage(`${name} needs a value.`);
				all.values.set(name, [...(all.values.get(name) ?? []), value]);
				continue;
			}
			if (switches.includes(name) && equals < 0) {
				all.switches.add(name);
				continue;
			}
			throw new BrowserUsage(`${word} is not an option of this verb.`);
		}
		all.positional.push(word);
	}
	return all;
}

function single(given: Flags, name: string): string | undefined {
	const all = given.values.get(name);
	if (all === undefined) return undefined;
	if (all.length > 1)
		throw new BrowserUsage(`${name} is given more than once.`);
	return all[0];
}

function required(given: Flags, name: string): string {
	const value = single(given, name);
	if (value === undefined) throw new BrowserUsage(`${name} is needed.`);
	return value;
}

function index(value: string, what: string): number {
	if (!/^\d+$/u.test(value))
		throw new BrowserUsage(
			`${what} takes a tab's index, a whole number from 0.`,
		);
	return Number(value);
}

function ref(value: string, what: string): string {
	if (!/^e\d+$/u.test(value))
		throw new BrowserUsage(`${what} takes a ref like e12, from a snapshot.`);
	return value;
}

function none(given: Flags, count = 0): void {
	if (given.positional.length > count)
		throw new BrowserUsage(
			`unexpected ${JSON.stringify(given.positional[count])}.`,
		);
}

/** Whether these words read text from stdin (a `-` where text goes). */
export function browserReadsStdin(words: readonly string[]): boolean {
	const [verb, ...rest] = words;
	if (verb === "ask" || verb === "run") return rest.includes("-");
	for (const flag of ["--text", "--function", "--fields"]) {
		const at = rest.indexOf(flag);
		if (at >= 0 && rest[at + 1] === "-") return true;
		if (rest.includes(`${flag}=-`)) return true;
	}
	return false;
}

function stdinFor(value: string, stdin: string | undefined): string {
	if (value !== "-") return value;
	if (stdin === undefined)
		throw new BrowserUsage("- reads stdin, and none was given.");
	return stdin;
}

const MODIFIERS: readonly Modifier[] = ["Alt", "Control", "Meta", "Shift"];
const FIELD_TYPES = [
	"textbox",
	"checkbox",
	"radio",
	"combobox",
	"slider",
] as const;

/** Parse the words after `browser`. `stdin` is what `-` reads. */
export function parseBrowserWords(
	words: readonly string[],
	stdin?: string,
	/** `run <file>`: the file's text, by the path in the words, read where the command ran. */
	files?: Readonly<Record<string, string>>,
): BrowserCommand {
	const [verb, ...rest] = words;
	const tabOf = (given: Flags): { tab?: number } => {
		const tab = single(given, "--tab");
		return tab === undefined ? {} : { tab: index(tab, "--tab") };
	};
	switch (verb) {
		case "navigate": {
			const given = flags(rest, [], []);
			none(given, 1);
			const url = given.positional[0];
			if (url === undefined) throw new BrowserUsage("navigate takes a URL.");
			return { verb, url, ...tabOf(given) };
		}
		case "navigate-back":
		case "navigate-forward":
		case "reload":
		case "snapshot":
		case "console-messages":
		case "network-requests":
		case "close":
		case "status":
		case "log":
		case "downloads":
		case "cdp-endpoint": {
			const given = flags(rest, [], []);
			none(given);
			return { verb, ...tabOf(given) };
		}
		case "click": {
			const given = flags(
				rest,
				["--ref", "--element", "--button", "--modifiers"],
				["--double"],
			);
			none(given);
			const button = single(given, "--button") ?? "left";
			if (button !== "left" && button !== "right" && button !== "middle")
				throw new BrowserUsage("--button is left, right or middle.");
			const modifiers = (single(given, "--modifiers") ?? "")
				.split(",")
				.filter((one) => one.length > 0)
				.map((one) => {
					if (!MODIFIERS.includes(one as Modifier))
						throw new BrowserUsage(
							`--modifiers takes ${MODIFIERS.join(", ")}.`,
						);
					return one as Modifier;
				});
			const element = single(given, "--element");
			return {
				verb,
				ref: ref(required(given, "--ref"), "--ref"),
				...(element === undefined ? {} : { element }),
				double: given.switches.has("--double"),
				button,
				modifiers,
				...tabOf(given),
			};
		}
		case "type": {
			const given = flags(
				rest,
				["--ref", "--element", "--text"],
				["--submit", "--slowly"],
			);
			none(given);
			const element = single(given, "--element");
			return {
				verb,
				ref: ref(required(given, "--ref"), "--ref"),
				...(element === undefined ? {} : { element }),
				text: stdinFor(required(given, "--text"), stdin),
				submit: given.switches.has("--submit"),
				slowly: given.switches.has("--slowly"),
				...tabOf(given),
			};
		}
		case "press-key": {
			const given = flags(rest, [], []);
			none(given, 1);
			const key = given.positional[0];
			if (key === undefined)
				throw new BrowserUsage("press-key takes a key: Enter, a, Control+a.");
			return { verb, key, ...tabOf(given) };
		}
		case "hover": {
			const given = flags(rest, ["--ref", "--element"], []);
			none(given);
			const element = single(given, "--element");
			return {
				verb,
				ref: ref(required(given, "--ref"), "--ref"),
				...(element === undefined ? {} : { element }),
				...tabOf(given),
			};
		}
		case "drag": {
			const given = flags(
				rest,
				["--start-ref", "--end-ref", "--start-element", "--end-element"],
				[],
			);
			none(given);
			const startElement = single(given, "--start-element");
			const endElement = single(given, "--end-element");
			return {
				verb,
				startRef: ref(required(given, "--start-ref"), "--start-ref"),
				endRef: ref(required(given, "--end-ref"), "--end-ref"),
				...(startElement === undefined ? {} : { startElement }),
				...(endElement === undefined ? {} : { endElement }),
				...tabOf(given),
			};
		}
		case "select-option": {
			const given = flags(rest, ["--ref", "--element", "--value"], []);
			none(given);
			const values = given.values.get("--value") ?? [];
			if (values.length === 0)
				throw new BrowserUsage("select-option takes --value, once per value.");
			const element = single(given, "--element");
			return {
				verb,
				ref: ref(required(given, "--ref"), "--ref"),
				...(element === undefined ? {} : { element }),
				values,
				...tabOf(given),
			};
		}
		case "fill-form": {
			const given = flags(rest, ["--fields"], []);
			none(given);
			const text = stdinFor(required(given, "--fields"), stdin);
			let parsed: unknown;
			try {
				parsed = JSON.parse(text);
			} catch {
				throw new BrowserUsage(
					'--fields takes JSON: [{"name", "type", "ref", "value"}, …].',
				);
			}
			if (!Array.isArray(parsed) || parsed.length === 0)
				throw new BrowserUsage("--fields takes a list of fields.");
			const fields: FormField[] = parsed.map((raw: unknown) => {
				const field = (raw ?? {}) as Record<string, unknown>;
				if (
					typeof field["name"] !== "string" ||
					typeof field["ref"] !== "string" ||
					typeof field["value"] !== "string" ||
					!FIELD_TYPES.includes(field["type"] as never)
				)
					throw new BrowserUsage(
						`each field is {"name": string, "type": ${FIELD_TYPES.join("|")}, "ref": "eN", "value": string}.`,
					);
				return {
					name: field["name"],
					type: field["type"] as FormField["type"],
					ref: ref(field["ref"], "a field's ref"),
					value: field["value"],
				};
			});
			return { verb, fields, ...tabOf(given) };
		}
		case "wait-for": {
			const given = flags(
				rest,
				["--time", "--text", "--text-gone"],
				["--load", "--handed-back"],
			);
			none(given);
			const time = single(given, "--time");
			const text = single(given, "--text");
			const textGone = single(given, "--text-gone");
			const load = given.switches.has("--load");
			const handedBack = given.switches.has("--handed-back");
			if (
				time === undefined &&
				text === undefined &&
				textGone === undefined &&
				!load &&
				!handedBack
			)
				throw new BrowserUsage(
					"wait-for takes --time, --text, --text-gone, --load or --handed-back.",
				);
			if (time !== undefined && !/^\d+(\.\d+)?$/u.test(time))
				throw new BrowserUsage("--time takes seconds.");
			return {
				verb,
				...(time === undefined ? {} : { time: Number(time) }),
				...(text === undefined ? {} : { text }),
				...(textGone === undefined ? {} : { textGone }),
				load,
				handedBack,
				...tabOf(given),
			};
		}
		case "tabs": {
			const [action = "list", ...more] = rest;
			const given = flags(
				more,
				["--container"],
				["--incognito", "--background"],
			);
			if (
				action !== "list" &&
				action !== "new" &&
				action !== "select" &&
				action !== "close"
			)
				throw new BrowserUsage("tabs takes list, new, select or close.");
			const position = given.positional[0];
			if (action === "new") {
				none(given, 1);
				return {
					verb,
					action,
					...(position === undefined ? {} : { url: position }),
					incognito: given.switches.has("--incognito"),
					...containerOf(given),
					background: given.switches.has("--background"),
					...tabOf(given),
				};
			}
			if (given.switches.size > 0)
				throw new BrowserUsage(
					"--incognito and --background are for tabs new.",
				);
			none(given, action === "list" ? 0 : 1);
			if (action === "select" && position === undefined)
				throw new BrowserUsage("tabs select takes a tab's index.");
			return {
				verb,
				action,
				...(position === undefined
					? {}
					: { index: index(position, `tabs ${action}`) }),
				incognito: false,
				background: false,
				...tabOf(given),
			};
		}
		case "take-screenshot": {
			const given = flags(
				rest,
				["--type", "--filename", "--ref", "--element"],
				["--full-page"],
			);
			none(given);
			const type = single(given, "--type") ?? "png";
			if (type !== "png" && type !== "jpeg")
				throw new BrowserUsage("--type is png or jpeg.");
			const filename = single(given, "--filename");
			const shot = single(given, "--ref");
			const element = single(given, "--element");
			return {
				verb,
				type,
				...(filename === undefined ? {} : { filename }),
				...(shot === undefined ? {} : { ref: ref(shot, "--ref") }),
				...(element === undefined ? {} : { element }),
				fullPage: given.switches.has("--full-page"),
				...tabOf(given),
			};
		}
		case "evaluate": {
			const given = flags(rest, ["--function", "--ref", "--element"], []);
			none(given);
			const on = single(given, "--ref");
			const element = single(given, "--element");
			return {
				verb,
				function: stdinFor(required(given, "--function"), stdin),
				...(on === undefined ? {} : { ref: ref(on, "--ref") }),
				...(element === undefined ? {} : { element }),
				...tabOf(given),
			};
		}
		case "handle-dialog": {
			const given = flags(rest, ["--prompt-text"], ["--accept", "--dismiss"]);
			none(given);
			const accept = given.switches.has("--accept");
			if (accept === given.switches.has("--dismiss"))
				throw new BrowserUsage("handle-dialog takes --accept or --dismiss.");
			const promptText = single(given, "--prompt-text");
			return {
				verb,
				accept,
				...(promptText === undefined ? {} : { promptText }),
				...tabOf(given),
			};
		}
		case "file-upload": {
			const given = flags(rest, ["--ref", "--path"], []);
			none(given);
			const paths = given.values.get("--path") ?? [];
			if (paths.length === 0)
				throw new BrowserUsage("file-upload takes --path, once per file.");
			const input = single(given, "--ref");
			return {
				verb,
				...(input === undefined ? {} : { ref: ref(input, "--ref") }),
				paths,
				...tabOf(given),
			};
		}
		case "resize": {
			const given = flags(rest, [], []);
			none(given, 2);
			return {
				verb,
				width: Number(given.positional[0]),
				height: Number(given.positional[1]),
				...tabOf(given),
			};
		}
		case "run": {
			const given = flags(rest, ["--timeout"], []);
			none(given, 1);
			const path = given.positional[0];
			if (path === undefined)
				throw new BrowserUsage(
					"run takes a script: browser run sign-in.js, or browser run - to read it from stdin.",
				);
			const timeout = single(given, "--timeout");
			if (timeout !== undefined && !/^\d+$/u.test(timeout))
				throw new BrowserUsage("--timeout takes milliseconds, a whole number.");
			const timeoutMs =
				timeout === undefined ? SCRIPT_DEFAULT_TIMEOUT_MS : Number(timeout);
			if (timeoutMs < 1 || timeoutMs > SCRIPT_MAX_TIMEOUT_MS)
				throw new BrowserUsage(
					`--timeout is from 1 to ${String(SCRIPT_MAX_TIMEOUT_MS)} ms.`,
				);
			const source = path === "-" ? stdinFor(path, stdin) : files?.[path];
			return {
				verb,
				filename: path === "-" ? "stdin" : path,
				...(source === undefined ? {} : { source }),
				timeoutMs,
			};
		}
		case "ask": {
			const text = flags(rest, [], []).positional.join(" ").trim();
			if (text.length === 0)
				throw new BrowserUsage(
					'ask takes what to ask the person: browser ask "Enter the code from your authenticator".',
				);
			return { verb, text: stdinFor(text, stdin) };
		}
		default:
			throw new BrowserUsage(
				`${verb === undefined ? "browser takes a verb" : `${verb} is not a browser verb`}: navigate, navigate-back, navigate-forward, reload, snapshot, click, type, press-key, hover, drag, select-option, fill-form, wait-for, tabs, take-screenshot, evaluate, console-messages, network-requests, handle-dialog, file-upload, downloads, close, ask, status, log, cdp-endpoint, run ('devhub --tell help' has them all).`,
			);
	}
}
