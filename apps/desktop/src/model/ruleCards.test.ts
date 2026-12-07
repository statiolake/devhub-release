import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { charterFor } from "../main/orchestrator/orchestratorCharter.js";
import {
  browserSkillText,
  devhubSkillText,
  memberSkillText,
  terminalSkillText,
} from "../main/agent/devhubSkill.js";
import {
  SCREEN_VERDICTS,
  TELL_USAGE,
  type TellVerb,
} from "../main/cli/tell/command.js";
import { MEMBER_KINDS } from "./escalations.js";
import { INJECTED_TEXTS } from "./injectedTexts.js";
import {
  charterKinds,
  charterVerdicts,
  DECOYS,
  decoysTable,
  KIND_CARDS,
  kindList,
  kindsTable,
  MEMBER_KIND_CHOICES,
  memberSkillKinds,
  VERB_CARDS,
  VERDICT_CARDS,
  verbsTable,
  verdictsTable,
  type CardedVerb,
  type VerbReader,
} from "./ruleCards.js";

// Every verb has a card, and every card is a verb (a decoy is chosen by
// its trigger, not a verb of its own): checked by the typecheck.
type Uncarded = Exclude<TellVerb, CardedVerb | "decoy">;
type NoVerb = Exclude<CardedVerb, TellVerb>;
const everyVerbCarded: [Uncarded, NoVerb] extends [never, never]
  ? true
  : false = true;

const CLI = "devhub";

/** The texts each reader is given. */
const SURFACES: Readonly<Record<Exclude<VerbReader, "person">, string>> = {
  leader: charterFor("fork"),
  gate: charterFor("gate"),
  member: memberSkillText(CLI),
  anyone: [
    devhubSkillText(CLI),
    terminalSkillText(CLI),
    browserSkillText(CLI),
  ].join("\n"),
};

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

/** Whether `text` names the verb spelled `spelled`, as words of its own. */
function names(text: string, spelled: string): boolean {
  // A word of its own: `browser_handover` (a kind) does not name `browser`.
  return new RegExp(`(^|[^a-z_-])${escape(spelled)}([^a-z_-]|$)`, "u").test(
    text,
  );
}

const CARDS = Object.entries(VERB_CARDS) as [
  CardedVerb,
  (typeof VERB_CARDS)[CardedVerb],
][];

/** The first words of every verb that takes more than one. */
const NOUNS = [
  ...new Set(
    CARDS.map(([, card]) => card.spelled.split(" "))
      .filter((words) => words.length > 1 && !words[1]!.startsWith("-"))
      .map((words) => words[0]!),
  ),
];

/**
 * The commands `text` names, as their words: a noun of a verb, then the
 * words after it. In the Japanese charter every such run of English words
 * is a command; in an English skill only what is in backticks or on an
 * indented line is (a comment on it is not). `task priority` names
 * `task priority set`: a command named by its first words is the verb.
 */
function commandsIn(text: string, code: boolean): readonly string[] {
  const spans = code
    ? [
        ...text.matchAll(/`([^`\n]+)`/gu),
        // An indented line is code; what follows its `#` is a comment.
        ...text.matchAll(/^ {4}([^#\n]+)/gmu),
      ].map((match) => match[1]!)
    : [text];
  const pattern = new RegExp(
    // Not `gh issue view`: another CLI's.
    `(?<![a-z-])(?<!gh )(${NOUNS.join("|")}) ([a-z][a-z-]*)(?: ([a-z][a-z-]*))?(?: ([a-z][a-z-]*))?`,
    "gu",
  );
  return spans.flatMap((span) =>
    [...span.matchAll(pattern)].map((match) =>
      match.slice(1).filter(Boolean).join(" "),
    ),
  );
}

/** Whether `words` (a command as written) is a verb of the CLI, or a decoy's trigger. */
function isVerb(words: string): boolean {
  const known = [
    ...CARDS.map(([, card]) => card.spelled),
    ...Object.values(DECOYS).map((decoy) => decoy.trigger.split(" T")[0]!),
  ];
  return known.some(
    (spelled) =>
      words === spelled ||
      words.startsWith(`${spelled} `) ||
      spelled.startsWith(`${words} `),
  );
}

describe("the verb cards", () => {
  it("cover every verb of the CLI", () => {
    expect(everyVerbCarded).toBe(true);
  });

  it("each name an entry of --help, which describes every verb", () => {
    expect(
      CARDS.filter(
        ([, card]) =>
          !(
            TELL_USAGE.includes(`\n  ${card.help}`) ||
            TELL_USAGE.includes(`\n${card.help}`)
          ),
      ).map(([verb]) => verb),
    ).toEqual([]);
  });

  it("each name someone who is told of the verb", () => {
    for (const [verb, card] of CARDS)
      expect({ verb, readers: card.for.length > 0 }).toEqual({
        verb,
        readers: true,
      });
  });

  it("say exactly which texts tell of each verb", () => {
    const wrong = (
      Object.entries(SURFACES) as [Exclude<VerbReader, "person">, string][]
    ).flatMap(([reader, text]) =>
      CARDS.filter(
        ([, card]) =>
          names(text, card.spelled) !==
          (card.for as readonly VerbReader[]).includes(reader),
      ).map(([verb]) => `${verb} for ${reader}`),
    );
    expect(wrong).toEqual([]);
    // A verb no role's text tells of is the person's, from --help alone.
    expect(
      CARDS.filter(
        ([, card]) =>
          (card.for as readonly VerbReader[]).includes("person") &&
          card.for.length > 1,
      ).map(([verb]) => verb),
    ).toEqual([]);
  });

  it("are the only commands the charter and the skills name", () => {
    const named = [
      ...commandsIn(SURFACES.leader, false),
      ...commandsIn(SURFACES.gate, false),
      ...commandsIn(SURFACES.member, true),
      ...commandsIn(SURFACES.anyone, true),
    ];
    expect(named.length).toBeGreaterThan(50);
    expect(named.filter((words) => !isVerb(words))).toEqual([]);
  });
});

describe("the kind cards", () => {
  it("are every kind, the member's, task done's and DevHub's own (observed, usage_limit, browser_handover)", () => {
    expect(Object.keys(KIND_CARDS).sort()).toEqual(
      [
        ...MEMBER_KINDS,
        "done",
        "observed",
        "usage_limit",
        "browser_handover",
      ].sort(),
    );
  });

  it("are what the charter, the member's skill, --help, the refusal and the nags say of the kinds", () => {
    expect(charterFor("fork")).toContain(charterKinds());
    // What the rendering must say, written out: proceed's question.
    expect(charterKinds()).toContain(
      "proceed (取り返しのつかない工程に進んでよいか",
    );
    expect(memberSkillText(CLI)).toContain(memberSkillKinds());
    expect(memberSkillText(CLI)).toContain(
      "one of the 4 kinds you choose - proceed, blocked_by_mechanism, devhub_bug or suppress_event; done is task done's",
    );
    const help = TELL_USAGE.replace(/\n {35}/gu, " ");
    expect(help).toContain(kindList("en"));
    expect(help).toContain(`escalation new --kind ${MEMBER_KIND_CHOICES} `);
    for (const name of [
      "nag",
      "decoy_kind_question",
      "decoy_wait_background",
    ] as const)
      expect({
        name,
        has: INJECTED_TEXTS[name].text.includes(kindList("ja")),
      }).toEqual({ name, has: true });
  });
});

describe("the verdict cards", () => {
  it("are the charter's verdicts, the decoy among them", () => {
    expect(charterFor("fork")).toContain(charterVerdicts());
    // What the rendering must say, written out: the decoy named as wrong.
    expect(charterVerdicts()).toContain("release --incomplete: (誤り。");
  });

  it("are exactly the verdicts the CLI's parser takes", () => {
    expect(VERDICT_CARDS.map((card) => card.verdict).sort()).toEqual(
      [...SCREEN_VERDICTS].sort(),
    );
  });
});

describe("the spec's tables", () => {
  const spec = readFileSync(
    join(__dirname, "../../../../docs/orchestrator.md"),
    "utf8",
  );

  it("are rendered from the cards", () => {
    const tables = {
      kinds: kindsTable(),
      verdicts: verdictsTable(INJECTED_TEXTS.decoy_screen_incomplete.text),
      decoys: decoysTable(),
      verbs: verbsTable(),
    };
    expect(
      Object.entries(tables)
        .filter(([, table]) => !spec.includes(`${table}\n`))
        .map(([name]) => name),
    ).toEqual([]);
  });
});
