/**
 * What of a repository's own configuration may start a program, and what git
 * is given in its place in a folder the person has not trusted.
 *
 * A repository's `.git/config` can name programs for git to run, and its
 * `hooks` folder holds some. In a folder that is trusted they are the
 * person's to have. In one that is not, DevHub's git runs as if the repository
 * had none: each such key has the value it would have without the
 * repository's configuration, which is the person's own (their
 * `~/.gitconfig`, the machine's), or else git's default.
 *
 * It is said as git's highest scope (`GIT_CONFIG_COUNT`, `git help config`),
 * which wins over the repository's, and over a worktree's and a file it
 * includes. That scope wins over the person's as well, so theirs is read
 * first and said again. The keys are from `git help --config` and
 * git-lfs-config(5); what each does is git-config(1)'s.
 *
 * A key whose name the repository chooses (`filter.<name>.clean`) is found by
 * reading, just before. Who can write the folder at that moment can put one in
 * between the reading and the run: the keys of one name are held always, so
 * what is left to that is a filter, a driver or a remote's own program.
 */

import { OLDEST_GIT } from "./folderInGit.js";
import { machineScript } from "../runtime/machineScript.js";
import { shellQuote } from "../../model/shellQuote.js";

/** One setting of git's highest scope. */
type Said = readonly [key: string, value: string];

/** A value as `git config --list --show-scope -z` gives it. */
interface Entry {
	readonly scope: string;
	readonly key: string;
	/** Undefined: the key alone, which is `true`. */
	readonly value: string | undefined;
}

/** What of the repository was not used, and what git is given in its place. */
export interface HeldFromGit {
	/** The repository's keys and hooks not used, as git spells them. */
	readonly names: readonly string[];
	readonly environment: Readonly<Record<string, string>>;
}

/** The scopes a repository writes; the others are the person's and the machine's. */
const REPOSITORYS: ReadonlySet<string> = new Set(["local", "worktree"]);

/** A list of hooks that is nobody's. */
const NO_HOOKS = "/dev/null";

type Environment = Readonly<Record<string, string>>;

/** The keys of one name: what each is without anybody's configuration. */
const NAMED: Readonly<Record<string, string | ((env: Environment) => string)>> =
	{
		"core.fsmonitor": "false",
		"core.hookspath": NO_HOOKS,
		// What git itself falls back to when this key is not set.
		"core.sshcommand": (env) =>
			env["GIT_SSH"] === undefined || env["GIT_SSH"] === ""
				? "ssh"
				: shellQuote(env["GIT_SSH"]),
		"core.askpass": (env) => env["SSH_ASKPASS"] ?? "",
		"core.alternaterefscommand": "true",
		// DevHub's git has no terminal, so it neither pages nor edits.
		"core.pager": "cat",
		"core.editor": "false",
		"sequence.editor": "false",
		"gpg.program": "gpg",
		"gpg.openpgp.program": "gpg",
		"gpg.x509.program": "gpgsm",
		"gpg.ssh.program": "ssh-keygen",
		"gpg.ssh.defaultkeycommand": "",
		"protocol.ext.allow": "never",
		// `gc` runs a hook of the configuration, and this is what starts it.
		"gc.auto": "0",
		"maintenance.auto": "false",
		"lfs.standalonetransferagent": "",
	};

/**
 * The keys whose middle the repository names: what takes the place of each.
 * `diff.external` is here because no value of it is git's own diff:
 * `NO_PROGRAMS` is what keeps it from being asked for.
 */
const PATTERNS: readonly (readonly [
	RegExp,
	(section: string) => readonly Said[],
])[] = [
	// Only the keys that are there: git takes an empty `process` for one, and
	// then leaves the person's `clean` and `smudge` aside.
	[/^(filter\..*\.(?:clean|smudge|process))$/su, (key) => [[key, ""]]],
	// A filter that is required and not there fails, so it is not required.
	[
		/^(filter\..*)\.(?:clean|smudge|process|required)$/su,
		(filter) => [[`${filter}.required`, "false"]],
	],
	[/^(diff\.external)$/su, (key) => [[key, ""]]],
	[/^(diff\..*\.command)$/su, (key) => [[key, ""]]],
	[/^(diff\..*\.textconv)$/su, (key) => [[key, "cat"]]],
	// Git's own three-way merge of a file.
	[
		/^(merge\..*\.driver)$/su,
		(key) => [[key, "git merge-file --marker-size=%L %A %O %B"]],
	],
	[/^(remote\..*\.vcs)$/su, (key) => [[key, ""]]],
	[/^(protocol\.allow)$/su, (key) => [[key, "user"]]],
	[/^(protocol\..*\.allow)$/su, (key) => [[key, "user"]]],
	[/^(pager\..+)$/su, (key) => [[key, "false"]]],
	[/^(alias\..+)$/su, (key) => [[key, ""]]],
	[/^(trailer\..*\.(?:command|cmd))$/su, (key) => [[key, "true"]]],
	[/^(hook\..*)\.command$/su, (hook) => [[`${hook}.enabled`, "false"]]],
	[/^(lfs\..*\.standalonetransferagent)$/su, (key) => [[key, ""]]],
	[/^(lfs\.customtransfer\..*\.path)$/su, (key) => [[key, "false"]]],
	[/^(lfs\.extension\..*\.(?:clean|smudge))$/su, (key) => [[key, "cat"]]],
];

/**
 * What a remote is served by, started here for a folder and on the host for
 * ssh. No value of ours wins over it, so where a repository names one its
 * remotes are reached only by the ways that start none of it.
 */
const PACK = /^remote\..*\.(?:uploadpack|receivepack)$/su;

/** `allowed` (`GIT_ALLOW_PROTOCOL`), of which only what starts no `PACK`. */
function withoutPrograms(allowed: string | undefined): string {
	const none = ["http", "https", "git"];
	return (
		allowed === undefined
			? none
			: none.filter((one) => allowed.split(":").includes(one))
	).join(":");
}

/**
 * Keys whose loss shows nowhere: DevHub's git neither pages nor edits, and
 * tidying up is left to the person's own git. The others are said.
 */
const UNSEEN =
	/^(?:pager\..+|filter\..*\.required|(?:core\.pager|core\.editor|sequence\.editor|gc\.auto|maintenance\.auto))$/su;

/** `credential.helper` and `credential.<url>.helper`: one list, in order. */
const HELPER = /^credential\.(?:.+\.)?helper$/su;

/**
 * The exit of a reading whose git does not take what it is told in its
 * environment (before `OLDEST_GIT`): said, or it would run the repository's programs.
 */
export const TOO_OLD = 97;

/**
 * What the shell of a machine is asked, before git runs in `$PWD`: the whole
 * configuration with whose each value is, then the hook `$2` would run, if the
 * repository has it.
 */
const READING = [
	`GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=devhub.says GIT_CONFIG_VALUE_0=1 "$1" config --get devhub.says >/dev/null || exit ${String(TOO_OLD)}`,
	'"$1" config --list --show-scope -z || exit',
	'[ -n "$2" ] || exit 0',
	'hook=$("$1" rev-parse --git-path "hooks/$2" 2>/dev/null) || exit 0',
	'[ ! -x "$hook" ] || printf "hook\\0%s\\0" "$2"',
].join("\n");

export function readingOf(git: string, args: readonly string[]): string[] {
	return machineScript(READING, [git, hookOf(args) ?? ""]);
}

/** The hook a git DevHub runs would start: a new worktree's. */
function hookOf(args: readonly string[]): string | undefined {
	return args[0] === "worktree" && args[1] === "add"
		? "post-checkout"
		: undefined;
}

/** `READING`'s answer, read strictly: one that does not read is not guessed at. */
function read(answer: string): {
	readonly entries: readonly Entry[];
	readonly hooks: readonly string[];
} {
	const parts = answer.split("\0");
	const entries: Entry[] = [];
	const hooks: string[] = [];
	if (parts.pop() !== "" || parts.length % 2 !== 0)
		throw new Error(
			`git config --list --show-scope -z answered what DevHub cannot read (${String(parts.length)} parts); it needs git ${OLDEST_GIT} or newer`,
		);
	for (let at = 0; at < parts.length; at += 2) {
		const scope = parts[at]!;
		const text = parts[at + 1]!;
		if (scope === "hook") {
			hooks.push(text);
			continue;
		}
		const line = text.indexOf("\n");
		entries.push({
			scope,
			key: line === -1 ? text : text.slice(0, line),
			value: line === -1 ? undefined : text.slice(line + 1),
		});
	}
	return { entries, hooks };
}

/** Whether `value` is one of git's words for yes or no, and so no program. */
function isBoolean(value: string | undefined): boolean {
	return (
		value === undefined ||
		/^(?:true|yes|on|1|false|no|off|0|)$/iu.test(value.trim())
	);
}

/** What takes the place of the repository's own, by `answer`, what `readingOf` was answered. */
export function heldFrom(answer: string, env: Environment): HeldFromGit {
	const { entries, hooks } = read(answer);
	const theirs = entries.filter((one) => REPOSITORYS.has(one.scope));
	const own = entries.filter((one) => !REPOSITORYS.has(one.scope));
	const names = new Set<string>();
	const said: Said[] = [];
	/** A value of the person's, said again: what git reads without the repository. */
	const mine = (key: string): Entry | undefined =>
		own.filter((one) => one.key === key).at(-1);
	const say = (key: string, otherwise: string): void => {
		const kept = mine(key);
		said.push([key, kept === undefined ? otherwise : (kept.value ?? "true")]);
	};

	for (const [key, neutral] of Object.entries(NAMED)) {
		const without = typeof neutral === "string" ? neutral : neutral(env);
		if (key === "core.hookspath") {
			// The person's own folder of hooks, not one read against the repository.
			const kept = mine(key)?.value;
			const usable = kept !== undefined && /^[/~]/u.test(kept);
			said.push([key, usable ? kept : without]);
			if (!usable) for (const hook of hooks) names.add(`hooks/${hook}`);
		} else say(key, without);
	}
	/** Say what is not used, unless the person has the very same or it shows nowhere. */
	const name = ({ key, value }: Entry): void => {
		if (UNSEEN.test(key) || mine(key)?.value === value) return;
		// A yes or a no to git's own monitor starts none of theirs.
		if (key === "core.fsmonitor" && isBoolean(value)) return;
		names.add(key);
	};
	for (const one of theirs) if (Object.hasOwn(NAMED, one.key)) name(one);

	const seen = new Set<string>();
	for (const one of theirs)
		for (const [pattern, instead] of PATTERNS) {
			const section = pattern.exec(one.key)?.[1];
			if (section === undefined || Object.hasOwn(NAMED, one.key)) continue;
			name(one);
			for (const [each, neutral] of instead(section)) {
				if (seen.has(each)) continue;
				seen.add(each);
				say(each, neutral);
			}
		}

	// An empty helper empties the list; the person's come after it, in order.
	said.push(["credential.helper", ""]);
	for (const { key, value } of own)
		if (HELPER.test(key)) said.push([key, value ?? ""]);
	for (const one of theirs)
		if (HELPER.test(one.key) && one.value !== "") name(one);
	const proxied = theirs.filter(({ key }) => key === "core.gitproxy");
	const packed = theirs.filter(({ key }) => PACK.test(key));
	for (const one of [...proxied, ...packed]) name(one);

	const before = Number(env["GIT_CONFIG_COUNT"] ?? "0") || 0;
	return {
		names: [...names],
		environment: {
			GIT_CONFIG_COUNT: String(before + said.length),
			...Object.fromEntries(
				said.flatMap(([key, value], at) => [
					[`GIT_CONFIG_KEY_${String(before + at)}`, key],
					[`GIT_CONFIG_VALUE_${String(before + at)}`, value],
				]),
			),
			// Of these two git takes the first value, the repository's, so a
			// later one does not put it aside.
			...(proxied.length > 0 && env["GIT_PROXY_COMMAND"] === undefined
				? { GIT_PROXY_COMMAND: "" }
				: {}),
			...(packed.length > 0
				? { GIT_ALLOW_PROTOCOL: withoutPrograms(env["GIT_ALLOW_PROTOCOL"]) }
				: {}),
		},
	};
}

const DIFFS = ["--no-ext-diff", "--no-textconv", "--ignore-submodules=dirty"];

/**
 * What a command is told so that it neither asks for a program of the
 * configuration nor goes into a submodule, whose own configuration was not
 * read.
 */
const NO_PROGRAMS: Readonly<Record<string, readonly string[]>> = {
	status: ["--ignore-submodules=dirty"],
	diff: DIFFS,
	show: DIFFS,
	log: DIFFS,
	fetch: ["--no-recurse-submodules"],
	switch: ["--no-recurse-submodules"],
};

/** `args`, with what `NO_PROGRAMS` says for its command. */
export function guardedArguments(args: readonly string[]): readonly string[] {
	const [verb, ...rest] = args;
	return verb === undefined || !Object.hasOwn(NO_PROGRAMS, verb)
		? args
		: [verb, ...NO_PROGRAMS[verb]!, ...rest];
}

/**
 * Whether git answers `args` from the names of things alone: it starts no
 * program whatever the configuration says, so nothing is read before it. One
 * that reads an object is not among them: in a partial clone it may fetch.
 */
export function startsNothing(args: readonly string[]): boolean {
	const [verb, ...rest] = args;
	switch (verb) {
		case "rev-parse":
			return rest.every((one) => one.startsWith("--") && one !== "--verify");
		case "remote":
			return rest.length === 0 || rest[0] === "get-url";
		case "worktree":
			return rest[0] === "list";
		case "branch":
			return rest.length === 1 && rest[0] === "--show-current";
		default:
			return false;
	}
}
