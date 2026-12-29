import { describe, expect, it } from "vitest";
import { CONDITION_KINDS } from "../../model/condition.js";
import { declaredAt, settingsOf } from "../../model/configTables/declare.js";
import { SETTINGS_FILE } from "../../model/configTables/index.js";
import { REFUSED_KEYS, retiredKeySentences } from "../../model/retiredKeys.js";
import { RETIRED_WORDS } from "../../model/retiredWords.js";
import { VERB_CARDS } from "../../model/verbCards.js";
import { EVENT_TYPES } from "./events.js";

/** What the sentence of a retired word tells the reader to use is something they can use. */

const RETIRED_EVENTS = RETIRED_WORDS["orchestrator.events"];
const FORMS = Object.entries(VERB_CARDS).map(([verb, card]) =>
	"spelled" in card ? card.spelled : verb.replaceAll("-", " "),
);
/** The last word of every settings key: what a sentence calls a key by. */
const KEY_NAMES = new Set(
	settingsOf(SETTINGS_FILE).map(([path]) => String(path.at(-1))),
);

const family = (type: string): string => type.split(".")[0]!;
const FAMILIES = new Set(
	[...EVENT_TYPES, ...Object.keys(RETIRED_EVENTS)]
		.filter((type) => type.includes("."))
		.map(family),
);

/** Whether `name` is one of the event types there are, or a family with one in it. */
const isLiveEvent = (name: string): boolean =>
	family(name) === "custom" ||
	(EVENT_TYPES as readonly string[]).includes(name) ||
	(name.endsWith(".*") &&
		EVENT_TYPES.some((type) => family(type) === family(name)));

const quoted = (said: string): readonly string[] =>
	[...said.matchAll(/`([^`]+)`/gu)].map(([, name]) => name!);

/** Those of the names quoted in `said` that nothing answers to. */
function dead(said: string): readonly string[] {
	return quoted(said).filter((name) => {
		if (/^[a-z_]+\.[a-z_*]+$/u.test(name) && FAMILIES.has(family(name)))
			return !isLiveEvent(name);
		if (/^[a-z]+ [a-z]/u.test(name))
			return !FORMS.some((form) => ` ${name} `.startsWith(` ${form} `));
		return false;
	});
}

describe("what a retired word is replaced by", () => {
	it("is alive: every event type and verb each sentence names", () => {
		const sentences = [
			...Object.values(RETIRED_WORDS).flatMap((words) =>
				Object.entries<string>(words),
			),
			...Object.keys(REFUSED_KEYS).map(
				(key) => [key, retiredKeySentences(key)] as const,
			),
		];
		for (const [word, said] of sentences)
			expect({ word, dead: dead(said) }).toEqual({ word, dead: [] });
		// The check itself: a retired type, or a verb there is not, is seen.
		expect(dead("`task.runnable`、`task frob`、`gate.check`")).toEqual([
			"task.runnable",
			"task frob",
		]);
	});

	it("ends as a sentence: who prints one puts its full stop", () => {
		const cut = Object.values(RETIRED_WORDS)
			.flatMap((words) => Object.values<string>(words))
			.filter((said) => /(?:[りしてで、]|とき)$/u.test(said));
		expect(cut).toEqual([]);
	});

	it("is a rule's kind or a key, where a retired event names one alone", () => {
		for (const [word, said] of Object.entries(RETIRED_EVENTS))
			for (const name of quoted(said))
				if (/^[a-z_]+$/u.test(name) && name !== "events")
					expect({
						word,
						name,
						live:
							(CONDITION_KINDS as readonly string[]).includes(name) ||
							KEY_NAMES.has(name),
					}).toEqual({ word, name, live: true });
	});

	it("is never a retired key, and is a key there is", () => {
		const tables = new Set(Object.keys(SETTINGS_FILE.keys));
		for (const pattern of Object.keys(REFUSED_KEYS)) {
			const [, ...named] = quoted(retiredKeySentences(pattern));
			for (const name of named) {
				const path =
					/^([a-z_]+(?:\.(?:[a-z_]+|<name>))+)(?: =.*)?$/u.exec(name)?.[1] ??
					/^\[([a-z_]+)\] [a-z_]+/u
						.exec(name)?.[0]
						.replace(/^\[|\]/gu, "")
						.replace(" ", ".");
				if (path === undefined || !tables.has(family(path))) continue;
				expect({
					pattern,
					path,
					live: declaredAt(SETTINGS_FILE, path.split(".")) !== undefined,
				}).toEqual({ pattern, path, live: true });
			}
		}
	});

	it("is not a word still taken: no retired event is one of the types there are", () => {
		for (const word of Object.keys(RETIRED_EVENTS))
			expect({
				word,
				live: isLiveEvent(word) && family(word) !== "custom",
			}).toEqual({ word, live: false });
	});
});
