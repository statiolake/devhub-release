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
import { ASKED_KINDS } from "./escalations.js";
import { INJECTED_TEXTS } from "./injectedTexts.js";
import {
  charterKinds,
  charterVerdicts,
  DECOYS,
  decoysTable,
  KIND_CARDS,
  askHow,
  CONTACT_RULE,
  kindsTable,
  memberSkillKinds,
  LEADERS_OWN,
  RAISE_NEW,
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
  leader: charterFor("fork", CLI),
  gate: charterFor("gate", CLI),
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

  it("tell a verb only the leader and the master may run to the leader alone", () => {
    expect(
      [...LEADERS_OWN].filter(
        (verb) => VERB_CARDS[verb].for.join() !== "leader",
      ),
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
  it("are every kind: the three an agent asks (named by what it carries), task done's and DevHub's own (usage_limit, browser_handover)", () => {
    expect(ASKED_KINDS).toEqual(["question", "approval", "suppress_event"]);
    expect(Object.keys(KIND_CARDS).sort()).toEqual(
      [...ASKED_KINDS, "done", "usage_limit", "browser_handover"].sort(),
    );
  });

  it("are what the charter, the member's skill, --help, the refusal and the nags say of the kinds", () => {
    expect(charterFor("fork", CLI)).toContain(charterKinds());
    // What the rendering must say, written out: an escalation is anything
    // asked of the master; the only difference is the one effect DevHub
    // adds to its first button, chosen by what it is about — never a kind
    // named (statiolake/project-items#194).
    expect(charterKinds()).toMatch(
      /^\*\*エスカレーションは、マスターに問うことすべて。どれも同じ 1 つの問い \(言葉とボタン\) で、答えはリーダーに届く \(DevHub の規則がその先まで済ませるボタンを言葉なしで押しただけの答え — 「完了」・「上限回復まで待つ」・「閉じて開き直す」・「できない」 — は届かない\)。違いは、何について問うかで決まる、DevHub が答えに規則で添える 1 つの働きだけ\*\*/u,
    );
    expect(charterKinds()).toContain(askHow());
    expect(charterKinds()).toContain("種類を名前で選ぶことはない");
    expect(memberSkillText(CLI)).toContain(memberSkillKinds());
    expect(memberSkillText(CLI)).toContain(askHow());
    expect(memberSkillText(CLI)).not.toContain("--kind");
    // How to ask, in one line each: a plain question, a step's approval.
    expect(askHow()).toMatch(
      /^マスターに聞くことは escalation new --task N --title T --body - で上げる .*ワークフローの工程 S を通る許しなら --step S を足す/u,
    );
    // The help's column wraps between wide characters: read with no spaces.
    const flat = (text: string) => text.replace(/\s+/gu, "");
    const help = TELL_USAGE.replace(/\n {35}/gu, " ");
    expect(flat(help)).toContain(flat(askHow()));
    expect(help).not.toMatch(/escalation new --kind/u);
    expect(INJECTED_TEXTS.decoy_wait_background.text).toContain(
      "escalation new で上げてください",
    );
  });
});

describe("raising anew (RAISE_NEW, statiolake/project-items#387)", () => {
  it("says the rules escalation new refuses by, from the cards: the kinds with buttons by rule take no --option, and the leader names --agent", () => {
    expect(KIND_CARDS.approval.options).toBeDefined();
    expect(KIND_CARDS.suppress_event.options).toBeDefined();
    expect(RAISE_NEW).toContain(
      "--step・--event の問いはボタンが規則で決まるので --option は付けません",
    );
    expect(RAISE_NEW).toContain(CONTACT_RULE);
    expect(RAISE_NEW).toContain("リーダーが上げるときも要ります");
  });
});

describe("the verdict cards", () => {
  it("are the charter's verdicts, the decoy among them", () => {
    expect(charterFor("fork", CLI)).toContain(charterVerdicts());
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

  // A rendered table is not the formatter's: each stands in a region
  // prettier leaves as it is, so formatting the spec (the fmt stage checks
  // docs/) never rewrites one, and nobody aligns one by hand.
  const kept = (table: string) =>
    `<!-- prettier-ignore-start -->\n\n${table}\n\n<!-- prettier-ignore-end -->\n`;

  it("are rendered from the cards, each in a region the formatter leaves", () => {
    const tables = {
      kinds: kindsTable(),
      verdicts: verdictsTable(INJECTED_TEXTS.decoy_screen_incomplete.text),
      decoys: decoysTable(),
      verbs: verbsTable(),
    };
    expect(
      Object.entries(tables)
        .filter(([, table]) => !spec.includes(kept(table)))
        .map(([name]) => name),
    ).toEqual([]);
  });
});
