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
import { helpEntry } from "../../model/ruleCards.js";

/** A command line this vocabulary refuses: said as a usage error. */
export class BrowserUsage extends Error {}

export const BROWSER_USAGE = `browser (ワークスペースのブラウザ。横のブラウザのペーンにあり、Playwright MCP のツールで操作する)
  Web ページやローカルの開発サーバーを見る・撮るときは、このブラウザを使う。
  Playwright や puppeteer を入れたり、ブラウザのスクリプトを書いたりしない。
    browser navigate http://localhost:5173/
    browser wait-for --load
    browser take-screenshot --full-page        PNG に保存される: そのファイルを読む
${[
	helpEntry(
		"  browser navigate <url>",
		"browser_navigate: http(s)、about:blank (ローカルの HTML ファイルは、そのフォルダを http で配信して localhost で開く)",
	),
	helpEntry(
		"  browser navigate-back | navigate-forward",
		"browser_navigate_back",
	),
	"  browser reload",
	helpEntry(
		"  browser snapshot",
		"browser_snapshot: ページのアクセシビリティツリー。各要素に [ref=eN] が付く (要素がある間 ref は変わらない)",
	),
	helpEntry(
		`  browser click --ref e6 [--element "Sign in"] [--double] [--button left|right|middle]
                [--modifiers Shift,Alt]`,
		"browser_click",
	),
	helpEntry(
		"  browser type --ref e5 --text <text|-> [--element …] [--submit] [--slowly]",
		"browser_type (欄の中身を置き換える。--slowly は 1 キーずつ押して後ろに足す)",
	),
	helpEntry(
		"  browser press-key <key>",
		"browser_press_key: Enter、a、Control+a",
	),
	helpEntry("  browser hover --ref e6 [--element …]", "browser_hover"),
	"  browser drag --start-ref e1 --end-ref e2 [--start-element … --end-element …]",
	"  browser select-option --ref e7 --value a [--value b] [--element …]",
	helpEntry(
		"  browser fill-form --fields <json|->",
		'[{"name","type","ref","value"}, …]',
	),
	helpEntry(
		"  browser wait-for [--time S] [--text T] [--text-gone T] [--load] [--handed-back]",
		"待つのはこれだけ: ほかの動詞は自分では待たない (--load: ページの読み込みが終わるまで)",
	),
	"  browser tabs [list | new [<url>] [--incognito | --container <name>] [--background] | select <index> | close [<index>]]",
	helpEntry(
		"  browser take-screenshot [--type png|jpeg] [--filename F] [--ref e6 --element …] [--full-page]",
		"表示範囲、ページ全体、または --ref の要素。F (なければ一時ファイル) に書き、答えが場所を言う。ホストからなら --json で中身を運ぶ",
	),
	"  browser evaluate --function <js|-> [--ref e6 --element …]",
	"  browser console-messages | network-requests",
	helpEntry(
		"  browser handle-dialog --accept|--dismiss [--prompt-text T]",
		"ページが開いたダイアログ (alert・confirm・prompt、離れる前の確認) に答える。ダイアログはネイティブには出ず、答えの ### Modal state に出る。答えるまでそのページへのほかのコマンドは断られる。マスターがペインで先に答えることもある",
	),
	helpEntry(
		"  browser file-upload --path F [--path G] [--ref e9]",
		"ページが開いたファイル選択 (操作中はダイアログを出さない) か、--ref の input にファイルを送る。マスターが送信をエージェントに任せていなければマスターが承認する (任せていればワークスペースのフォルダの中のファイルだけ)。この Mac でだけ",
	),
	helpEntry(
		"  browser downloads",
		"自分のダウンロード: どこに保存したか (ワークスペースの .devhub/downloads。ダイアログは出さない)、できなかったならなぜか。どの答えも、前回から終わったものを言う",
	),
	helpEntry("  browser close", "今のタブを閉じる"),
	helpEntry(
		"  browser ask <text|->",
		"ブラウザをマスターに渡し (2FA、captcha)、返されるまで待つ",
	),
	helpEntry(
		"  browser logins",
		"今のタブのページに合うログイン情報: ユーザー ID、出どころ、ヒント (値は出さない)。ヒントで使う ID を選ぶ",
	),
	helpEntry(
		"  browser fill-login [--user <id>] [--username-ref e3] [--password-ref e5] [--otp]",
		"DevHub がログインフォームに ID とパスワードを入れる (あなたには値は渡らない)。入力のたびにマスターが承認する。--user なしで候補が複数ならマスターが選ぶ。欄は自動で見つけ、見つからなければ ref で指す。送信はしない (click か press-key Enter)。--otp: 直前に承認したログインのワンタイムパスワードを、コードの欄に入れる (2 分以内)。許可「ログイン情報を入力する」が要る",
	),
	helpEntry(
		"  browser fill-secret --ref e7 [--element …] <reference>",
		"マスターが [secrets] for_agents に書いた参照の値を 1 つの欄に入れる (PIN、API キーなど)。承認と許可は fill-login と同じ",
	),
	"  browser status | log | cdp-endpoint",
	helpEntry(
		"  browser run <script.js|-> [--timeout <ms>]",
		"Playwright の API に対するスクリプト (page、browser、context がグローバル。最上位で await できる。返したものが返る)。暗黙の待ちはない。既定のタイムアウトは 60000 ms",
	),
].join("\n")}
  どの動詞も --tab <index> を取る。マスターがこのエージェントに DevHub のブラウザ
  (フルセッションかプライベート) を許可していない間は断る (許可はエージェントごとで、
  [browser] agent_access がなければ何もない)。そのときはマスターに一度許可を頼み、
  繰り返さず、自分のブラウザを代わりに使わない。マスターが操作を引き取っている間も断る。`;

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
			"--container には自分で決めた名前 (英数字、'.'、'_'、'-') か full (完全なセッション) を渡してください。",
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
					throw new BrowserUsage(`${name} には値を付けてください。`);
				all.values.set(name, [...(all.values.get(name) ?? []), value]);
				continue;
			}
			if (switches.includes(name) && equals < 0) {
				all.switches.add(name);
				continue;
			}
			throw new BrowserUsage(`${word} はこの動詞のオプションではありません。`);
		}
		all.positional.push(word);
	}
	return all;
}

function single(given: Flags, name: string): string | undefined {
	const all = given.values.get(name);
	if (all === undefined) return undefined;
	if (all.length > 1)
		throw new BrowserUsage(`${name} が 2 回以上あります。1 回にしてください。`);
	return all[0];
}

function required(given: Flags, name: string): string {
	const value = single(given, name);
	if (value === undefined) throw new BrowserUsage(`${name} を付けてください。`);
	return value;
}

function index(value: string, what: string): number {
	if (!/^\d+$/u.test(value))
		throw new BrowserUsage(
			`${what} にはタブの番号 (0 からの整数) を渡してください。`,
		);
	return Number(value);
}

function ref(value: string, what: string): string {
	if (!/^e\d+$/u.test(value))
		throw new BrowserUsage(
			`${what} には snapshot の e12 のような ref を渡してください。`,
		);
	return value;
}

function none(given: Flags, count = 0): void {
	if (given.positional.length > count)
		throw new BrowserUsage(
			`${JSON.stringify(given.positional[count])} は余分です。外してください。`,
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
		throw new BrowserUsage("- は標準入力を読みますが、何も渡されていません。");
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
			if (url === undefined)
				throw new BrowserUsage("navigate には URL を付けてください。");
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
		case "logins":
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
				throw new BrowserUsage(
					"--button には left、right、middle のどれかを渡してください。",
				);
			const modifiers = (single(given, "--modifiers") ?? "")
				.split(",")
				.filter((one) => one.length > 0)
				.map((one) => {
					if (!MODIFIERS.includes(one as Modifier))
						throw new BrowserUsage(
							`--modifiers には ${MODIFIERS.join("、")} を渡してください。`,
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
				throw new BrowserUsage(
					"press-key にはキーを付けてください: Enter、a、Control+a。",
				);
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
				throw new BrowserUsage(
					"select-option には値ごとに --value を付けてください。",
				);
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
					'--fields には JSON を渡してください: [{"name", "type", "ref", "value"}, …]。',
				);
			}
			if (!Array.isArray(parsed) || parsed.length === 0)
				throw new BrowserUsage(
					"--fields にはフィールドのリストを渡してください。",
				);
			const fields: FormField[] = parsed.map((raw: unknown) => {
				const field = (raw ?? {}) as Record<string, unknown>;
				if (
					typeof field["name"] !== "string" ||
					typeof field["ref"] !== "string" ||
					typeof field["value"] !== "string" ||
					!FIELD_TYPES.includes(field["type"] as never)
				)
					throw new BrowserUsage(
						`フィールドはそれぞれ {"name": string, "type": ${FIELD_TYPES.join("|")}, "ref": "eN", "value": string} にしてください。`,
					);
				return {
					name: field["name"],
					type: field["type"] as FormField["type"],
					ref: ref(field["ref"], "フィールドの ref"),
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
					"wait-for には --time、--text、--text-gone、--load、--handed-back のどれかを付けてください。",
				);
			if (time !== undefined && !/^\d+(\.\d+)?$/u.test(time))
				throw new BrowserUsage("--time には秒数を渡してください。");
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
				throw new BrowserUsage(
					"tabs のあとには list、new、select、close のどれかを付けてください。",
				);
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
					"--incognito と --background は tabs new 用です。",
				);
			none(given, action === "list" ? 0 : 1);
			if (action === "select" && position === undefined)
				throw new BrowserUsage("tabs select にはタブの番号を付けてください。");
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
				throw new BrowserUsage("--type には png か jpeg を渡してください。");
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
				throw new BrowserUsage(
					"handle-dialog には --accept か --dismiss を付けてください。",
				);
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
				throw new BrowserUsage(
					"file-upload にはファイルごとに --path を付けてください。",
				);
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
					"run にはスクリプトを付けてください: browser run sign-in.js、標準入力から読むなら browser run -。",
				);
			const timeout = single(given, "--timeout");
			if (timeout !== undefined && !/^\d+$/u.test(timeout))
				throw new BrowserUsage("--timeout にはミリ秒を整数で渡してください。");
			const timeoutMs =
				timeout === undefined ? SCRIPT_DEFAULT_TIMEOUT_MS : Number(timeout);
			if (timeoutMs < 1 || timeoutMs > SCRIPT_MAX_TIMEOUT_MS)
				throw new BrowserUsage(
					`--timeout は 1 から ${String(SCRIPT_MAX_TIMEOUT_MS)} ms にしてください。`,
				);
			const source = path === "-" ? stdinFor(path, stdin) : files?.[path];
			return {
				verb,
				filename: path === "-" ? "stdin" : path,
				...(source === undefined ? {} : { source }),
				timeoutMs,
			};
		}
		case "fill-login": {
			const given = flags(
				rest,
				["--user", "--username-ref", "--password-ref"],
				["--otp"],
			);
			none(given);
			const user = single(given, "--user");
			const usernameRef = single(given, "--username-ref");
			const passwordRef = single(given, "--password-ref");
			const otp = given.switches.has("--otp");
			if (
				otp &&
				(user !== undefined ||
					usernameRef !== undefined ||
					passwordRef !== undefined)
			)
				throw new BrowserUsage(
					"--otp は直前に承認したログインのコードを入れるだけで、--user、--username-ref、--password-ref は取りません。",
				);
			if (user !== undefined && user.trim() === "")
				throw new BrowserUsage(
					"--user にはユーザー ID を渡してください (browser logins で見られます)。",
				);
			return {
				verb,
				...(user === undefined ? {} : { user }),
				...(usernameRef === undefined
					? {}
					: { usernameRef: ref(usernameRef, "--username-ref") }),
				...(passwordRef === undefined
					? {}
					: { passwordRef: ref(passwordRef, "--password-ref") }),
				otp,
				...tabOf(given),
			};
		}
		case "fill-secret": {
			const given = flags(rest, ["--ref", "--element"], []);
			none(given, 1);
			const reference = given.positional[0];
			if (reference === undefined)
				throw new BrowserUsage(
					"fill-secret には入れるシークレットの参照を付けてください: browser fill-secret --ref e7 devhub://local/staging-pin (マスターが [secrets] for_agents に書いたものだけ)。",
				);
			const element = single(given, "--element");
			return {
				verb,
				ref: ref(required(given, "--ref"), "--ref"),
				...(element === undefined ? {} : { element }),
				reference,
				...tabOf(given),
			};
		}
		case "ask": {
			const text = flags(rest, [], []).positional.join(" ").trim();
			if (text.length === 0)
				throw new BrowserUsage(
					'ask にはマスターに頼むことを付けてください: browser ask "認証アプリのコードを入れてください"。',
				);
			return { verb, text: stdinFor(text, stdin) };
		}
		default:
			throw new BrowserUsage(
				`${verb === undefined ? "browser のあとには動詞を付けてください" : `${verb} は browser の動詞ではありません`}: navigate, navigate-back, navigate-forward, reload, snapshot, click, type, press-key, hover, drag, select-option, fill-form, wait-for, tabs, take-screenshot, evaluate, console-messages, network-requests, handle-dialog, file-upload, downloads, close, ask, logins, fill-login, fill-secret, status, log, cdp-endpoint, run (devhub --tell help にすべてあります)。`,
			);
	}
}
