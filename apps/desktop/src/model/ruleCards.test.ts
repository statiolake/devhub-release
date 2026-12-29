import { describe, expect, it } from "vitest";
import { charterFor } from "../main/orchestrator/orchestratorCharter.js";
import {
  browserSkillText,
  devhubSkillText,
  memberSkillText,
  terminalSkillText,
} from "../main/agent/devhubSkill.js";
import {
  parseTellArguments,
  TELL_USAGE,
  type TellVerb,
} from "../main/cli/tell/command.js";
import { SCREEN_VERDICTS } from "./screening.js";
import {
  PINNED_LINES,
  shellWords,
} from "../main/cli/tell/pinnedLines.testKit.js";
import { textAt } from "./documents.testKit.js";
import { ASKED_KINDS } from "./escalationKinds.js";
import { INJECTED_TEXTS } from "./injectedTexts.js";
import { rowRulesTable } from "./row.js";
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
  RAISE_NEW,
  screenerTable,
  VERDICT_CARDS,
  verdictsTable,
} from "./ruleCards.js";
import {
  helpEntriesOf,
  VERB_CARDS,
  verbsTable,
  type CardedVerb,
  type VerbCaller,
  type VerbCard,
  type VerbReader,
} from "./verbCards.js";

// Every verb has a card, and every card is a verb (a decoy is chosen by
// its trigger, not a verb of its own): checked by the typecheck.
type Uncarded = Exclude<TellVerb, CardedVerb | "decoy">;
type NoVerb = Exclude<CardedVerb, TellVerb>;
const everyVerbCarded: [Uncarded, NoVerb] extends [never, never]
  ? true
  : false = true;

const CLI = "devhub";

/** The texts each reader is given. */
const SURFACES: Readonly<Record<Exclude<VerbReader, "help">, string>> = {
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
  // A word of its own: `browser_handover` (a kind) does not name `browser`,
  // nor does a string in a script's code (`getByRole("link")`) name `link`.
  return new RegExp(`(^|[^a-z_"-])${escape(spelled)}([^a-z_"-]|$)`, "u").test(
    text,
  );
}

const CARDS = Object.entries(VERB_CARDS) as [CardedVerb, VerbCard][];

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
    // Nor `agent a1b2`: an id. Nor what ssh prints of the ssh-agent
    // (`… from agent: agent refused operation`).
    `(?<![a-z-])(?<!gh )(?<!from agent: )(${NOUNS.join("|")}) ([a-z][a-z-]*)(?!\\d)(?: ([a-z][a-z-]*)(?!\\d))?(?: ([a-z][a-z-]*)(?!\\d))?`,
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

  it("are each told of in --help: by their own entries, or by the text their card names", () => {
    const told = (head: string) =>
      TELL_USAGE.includes(`\n  ${head}`) || TELL_USAGE.includes(`\n${head}`);
    expect(
      CARDS.filter(([verb, { help }]) =>
        "in" in help
          ? !told(help.in)
          : help.length === 0 ||
            !helpEntriesOf(verb).every((one) =>
              told(one.synopsis.split("\n")[0]!),
            ),
      ).map(([verb]) => verb),
    ).toEqual([]);
  });

  it("say in --help every flag they take, and take every flag it says", () => {
    // By the line they are typed as: an entry may tell of several verbs,
    // and one line may be several verbs'.
    const teller = (card: VerbCard): VerbCard | undefined => {
      const { help } = card;
      return "in" in help
        ? CARDS.find(([verb]) =>
            helpEntriesOf(verb).some(({ synopsis }) =>
              synopsis.split("\n").some((line) => line.startsWith(help.in)),
            ),
          )?.[1]
        : card;
    };
    const lines = new Map<string, { said: Set<string>; taken: Set<string> }>();
    for (const [verb, card] of CARDS) {
      const by = teller(card);
      // `pane` and `term` are told of by their own declarations.
      if (by === undefined) continue;
      const line =
        "lineOf" in by
          ? by.lineOf
          : by === card
            ? verb
            : CARDS.find(([, one]) => one === by)![0];
      const flags = lines.get(line) ?? { said: new Set(), taken: new Set() };
      lines.set(line, flags);
      if ("takes" in card)
        for (const flag of card.takes.flags ?? [])
          if (flag.unsaid === undefined) flags.taken.add(`--${flag.name}`);
      for (const { synopsis } of helpEntriesOf(verb))
        for (const [flag] of synopsis.matchAll(/--[a-z][a-z-]*/gu))
          flags.said.add(flag);
    }
    expect(lines.size).toBeGreaterThan(100);
    for (const [line, { said, taken }] of lines)
      expect({ line, flags: [...said].sort() }).toEqual({
        line,
        flags: [...taken].sort(),
      });
  });

  it("let every text be piped in (TEXT_RULE): what an agent is told, a prompt, a body, a reason, a note", () => {
    const texts = [
      "text",
      "prompt",
      "body",
      "reason",
      "note",
      "function",
      "fields",
    ];
    expect(
      CARDS.flatMap(([verb, card]) =>
        "takes" in card
          ? (card.takes.flags ?? [])
              .filter(
                (flag) =>
                  flag.unsaid === undefined &&
                  flag.schema !== undefined &&
                  texts.includes(flag.name) !== (flag.stdin === true),
              )
              .map((flag) => `${verb} --${flag.name}`)
          : [],
      ),
    ).toEqual([]);
  });

  it("each are read by a line that is some verb's", () => {
    for (const [verb, card] of CARDS)
      if ("lineOf" in card)
        expect({
          verb,
          read: "takes" in VERB_CARDS[card.lineOf as CardedVerb],
        }).toEqual({ verb, read: true });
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
      Object.entries(SURFACES) as [Exclude<VerbReader, "help">, string][]
    ).flatMap(([reader, text]) =>
      CARDS.filter(
        ([, card]) => names(text, card.spelled) !== card.for.includes(reader),
      ).map(([verb]) => `${verb} for ${reader}`),
    );
    expect(wrong).toEqual([]);
    // One a text tells of is not one that --help alone tells of.
    expect(
      CARDS.filter(
        ([, card]) => card.for.includes("help") && card.for.length > 1,
      ).map(([verb]) => verb),
    ).toEqual([]);
  });

  it("tell a role of no verb it may not run, but one whose card says what to do instead", () => {
    const WHO: Readonly<Partial<Record<VerbReader, VerbCaller>>> = {
      leader: "leader",
      gate: "leader",
      member: "member",
    };
    expect(
      CARDS.flatMap(([verb, card]) =>
        card.for
          .filter(
            (reader) =>
              WHO[reader] !== undefined && !card.by.includes(WHO[reader]),
          )
          .map((reader) => `${verb} for ${reader}`),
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

  it("are the only commands an injected text names", () => {
    const named = Object.values(INJECTED_TEXTS).flatMap((one) =>
      commandsIn(one.text, false),
    );
    expect(named.length).toBeGreaterThan(40);
    expect(named.filter((words) => !isVerb(words))).toEqual([]);
  });

  it("are the only commands a refused line is sent to", () => {
    const refusals = PINNED_LINES.map((line) =>
      parseTellArguments(shellWords(line)),
    ).flatMap((parsed) => (parsed.kind === "invalid" ? [parsed.message] : []));
    const named = refusals.flatMap((message) =>
      // The one that is gone is named to say so.
      commandsIn(message.replace(/[a-z][a-z -]*(?=はなくなり)/gu, ""), false),
    );
    expect(named.length).toBeGreaterThan(200);
    expect(named.filter((words) => !isVerb(words))).toEqual([]);
  });
});

describe("the kind cards", () => {
  it("are every kind: the three an agent asks (named by what it carries), task done's and DevHub's own (usage_limit, browser_handover, credential_question)", () => {
    expect(ASKED_KINDS).toEqual(["question", "approval", "suppress_event"]);
    expect(Object.keys(KIND_CARDS).sort()).toEqual(
      [
        ...ASKED_KINDS,
        "done",
        "usage_limit",
        "browser_handover",
        "credential_question",
      ].sort(),
    );
  });

  it("are what the charter, the member's skill, --help, the refusal and the nags say of the kinds", () => {
    expect(charterFor("fork", CLI)).toContain(charterKinds());
    // What the rendering must say, written out: an escalation is anything
    // asked of the master; the only difference is the one effect DevHub
    // adds to its first button, chosen by what it is about — never a kind
    // named.
    expect(charterKinds()).toMatch(
      /^\*\*エスカレーションは、マスターに問うことすべて。どれも同じ 1 つの問い \(言葉とボタン\) で、答えはリーダーに届く \(メンバーの問いへのただの承認や選択はそのままメンバーに届き、DevHub の規則がその先まで済ませるボタンを言葉なしで押しただけの答え — 「完了」・「上限回復まで待つ」・「閉じて開き直す」・「できない」・「断る」 — は届かない\)。違いは、何について問うかで決まる、DevHub が答えに規則で添える 1 つの働きだけ\*\*/u,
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

describe("raising anew (RAISE_NEW)", () => {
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
  const spec = textAt("docs/orchestrator.md");

  // A rendered table is not the formatter's: each stands in a region
  // prettier leaves as it is, so formatting the spec (the fmt stage checks
  // docs/) never rewrites one, and nobody aligns one by hand.
  const kept = (table: string) =>
    `<!-- prettier-ignore-start -->\n\n${table}\n\n<!-- prettier-ignore-end -->\n`;

  it("are rendered from the cards and the ledger's rules, each in a region the formatter leaves", () => {
    const tables = {
      rows: rowRulesTable(),
      kinds: kindsTable(),
      verdicts: verdictsTable(INJECTED_TEXTS.decoy_screen_incomplete.text),
      screener: screenerTable(),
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
