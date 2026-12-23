import { describe, expect, it } from "vitest";
import { ConfigError } from "./configError.js";
import { configDocument, interpretConfig } from "./config.js";
import {
  parseProjectWorkflows,
  primaryEntryPoint,
  readWorkflow,
  workflowBreach,
  workflowEntries,
  workflowSteps,
} from "./projectWorkflow.js";
import { spelled } from "./tomlPath.js";

const definition = {
  "acme/7": [
    {
      name: "closed",
      done: "auto",
      when: [{ fact: "issue.state", equals: "closed" }],
    },
    {
      name: "author",
      work: "active",
      when: [
        { fact: "issue.state", equals: "open" },
        { fact: "issue.lane", equals: "Consideration" },
        { fact: "issue.assigned_to_me", equals: true },
        { fact: "pull.authored_by_me", equals: true },
      ],
    },
    {
      name: "reader",
      work: "active",
      primary_entry_point: true,
      entry: { lane: "Consideration", assign_to_me: true },
      when: [
        { fact: "issue.state", equals: "open" },
        { fact: "issue.lane", equals: "Consideration" },
        { fact: "issue.assigned_to_me", equals: true },
        { fact: "pull.authored_by_me", equals: false },
      ],
    },
  ],
};
const workflows = parseProjectWorkflows(definition, (path) => {
  throw new Error(spelled(path));
});
const states = workflows["acme/7"]!;

describe("Project workflow snapshots", () => {
  it("can be completed from one reading, regardless of previous work", () => {
    expect(readWorkflow(states, { "issue.state": "closed" })).toMatchObject({
      kind: "matched",
      state: { name: "closed" },
    });
  });

  it("distinguishes two roles in one lane and does not guess when the role is unread", () => {
    const facts = {
      "issue.state": "open",
      "issue.lane": "Consideration",
      "issue.assigned_to_me": true,
    } as const;
    expect(readWorkflow(states, facts)).toEqual({ kind: "notRead" });
    expect(
      readWorkflow(states, { ...facts, "pull.authored_by_me": true }),
    ).toMatchObject({
      kind: "matched",
      state: { name: "author" },
    });
    expect(
      readWorkflow(states, { ...facts, "pull.authored_by_me": false }),
    ).toMatchObject({
      kind: "matched",
      state: { name: "reader" },
    });
  });

  it("only offers declared entries whose adjustments make the entire state true", () => {
    const facts = {
      "issue.state": "open",
      "issue.lane": "Inbox",
      "issue.assigned": false,
      "issue.assigned_to_me": false,
      "pull.authored_by_me": false,
    } as const;
    expect(workflowEntries(states, facts).map((one) => one.name)).toEqual([
      "reader",
    ]);
    expect(
      workflowEntries(states, { ...facts, "pull.authored_by_me": true }),
    ).toEqual([]);
    // Someone else's assignment is no rule of the engine: the entry is
    // offered whenever its changes make the state true. A workflow that
    // leaves such an Issue alone has a state for it (below).
    expect(
      workflowEntries(states, { ...facts, "issue.assigned": true }).map(
        (one) => one.name,
      ),
    ).toEqual(["reader"]);
  });

  it("keeps ambiguity explicit and round-trips a named entry in settings", () => {
    const config = interpretConfig({
      version: 4,
      orchestrator: { github: { projects: ["acme/7"], workflows: definition } },
    });
    expect(
      interpretConfig(configDocument(config)).orchestrator.github.workflows,
    ).toEqual(workflows);
    const closed = states[0]!;
    expect(
      readWorkflow([closed, { ...closed, name: "another" }], {
        "issue.state": "closed",
      }),
    ).toMatchObject({
      kind: "ambiguous",
      candidates: [{ name: "closed" }, { name: "another" }],
    });
  });
});

describe("an Issue's assignment, as a workflow's conditions say it", () => {
  const parse = (value: unknown) =>
    parseProjectWorkflows(value, (path) => {
      throw new Error(spelled(path));
    });
  const open = { fact: "issue.state", equals: "open" };
  const theirs = {
    name: "担当が他の人",
    work: "paused",
    when: [
      open,
      { fact: "issue.assigned", equals: true },
      { fact: "issue.assigned_to_me", equals: false },
    ],
  };
  const unassigned = {
    name: "未アサイン",
    work: "waiting",
    when: [open, { fact: "issue.assigned", equals: false }],
  };
  const mine = {
    name: "作業",
    work: "active",
    primary_entry_point: true,
    entry: { assign_to_me: true },
    when: [open, { fact: "issue.assigned_to_me", equals: true }],
  };
  const facts = (assignees: readonly string[], me: boolean) => ({
    "issue.state": "open",
    "issue.assigned": assignees.length > 0,
    "issue.assigned_to_me": me,
    "issue.assignees": assignees,
  });

  it("reads each fact: assigned to the viewer, to someone else, to nobody", () => {
    const states = parse({ "acme/7": [theirs, unassigned, mine] })["acme/7"]!;
    expect(readWorkflow(states, facts(["alice"], true))).toMatchObject({
      kind: "matched",
      state: { name: "作業", work: "active" },
    });
    expect(readWorkflow(states, facts(["alice", "bob"], true))).toMatchObject({
      kind: "matched",
      state: { name: "作業" },
    });
    expect(readWorkflow(states, facts(["bob"], false))).toMatchObject({
      kind: "matched",
      state: { name: "担当が他の人", work: "paused" },
    });
    expect(readWorkflow(states, facts([], false))).toMatchObject({
      kind: "matched",
      state: { name: "未アサイン", work: "waiting" },
    });
    // Not read: no state is guessed.
    expect(readWorkflow(states, { "issue.state": "open" })).toEqual({
      kind: "notRead",
    });
  });

  it("holds nothing by assignment in a workflow that does not ask", () => {
    const states = parse({
      "acme/7": [
        {
          name: "作業",
          work: "active",
          primary_entry_point: true,
          entry: { lane: "Todo" },
          when: [open],
        },
      ],
    })["acme/7"]!;
    for (const one of [facts(["bob"], false), facts([], false)])
      expect(readWorkflow(states, one)).toMatchObject({
        kind: "matched",
        state: { name: "作業", work: "active" },
      });
  });

  it("names a login with issue.assignees (contains), negated or combined", () => {
    const states = parse({
      "acme/7": [
        {
          name: "レビュー担当待ち",
          work: "paused",
          when: [
            open,
            { fact: "issue.assignees", contains: "bob" },
            { fact: "issue.assigned_to_me", equals: false },
          ],
        },
        {
          name: "作業",
          work: "active",
          primary_entry_point: true,
          entry: { lane: "Todo" },
          when: [open, { fact: "issue.assignees", contains: "bob", not: true }],
        },
      ],
    })["acme/7"]!;
    expect(readWorkflow(states, facts(["bob"], false))).toMatchObject({
      kind: "matched",
      state: { name: "レビュー担当待ち" },
    });
    expect(readWorkflow(states, facts(["carol"], false))).toMatchObject({
      kind: "matched",
      state: { name: "作業" },
    });
    // With the viewer beside bob neither holds: unmatched, said as such.
    expect(readWorkflow(states, facts(["alice", "bob"], true))).toEqual({
      kind: "unmatched",
    });
    expect(() =>
      parse({
        "acme/7": [
          {
            ...mine,
            when: [{ fact: "issue.assignees", equals: "bob" }],
          },
        ],
      }),
    ).toThrow(/when\[0\]/u);
  });

  it("offers an entry by assign_to_me for a state said with issue.assigned_to_me, not one that names a login", () => {
    const states = parse({ "acme/7": [theirs, mine] })["acme/7"]!;
    expect(
      workflowEntries(states, facts([], false)).map((one) => one.name),
    ).toEqual(["作業"]);
    const named = parse({
      "acme/7": [
        {
          ...mine,
          when: [open, { fact: "issue.assignees", contains: "alice" }],
        },
      ],
    })["acme/7"]!;
    expect(workflowEntries(named, facts([], false))).toEqual([]);
  });
});

describe("a state's mute: the observed events not said while the task is in it", () => {
  const parse = (value: unknown) =>
    parseProjectWorkflows(value, (path, hint) => {
      throw new Error(
        `${spelled(path)}${hint === undefined ? "" : `: ${hint}`}`,
      );
    });
  const theirs = (mute: unknown) => ({
    "acme/7": [
      {
        name: "担当が他の人",
        work: "paused",
        mute,
        when: [
          { fact: "issue.state", equals: "open" },
          { fact: "issue.assigned_to_me", equals: false },
        ],
      },
      {
        name: "work",
        work: "active",
        primary_entry_point: true,
        entry: { assign_to_me: true },
        when: [
          { fact: "issue.state", equals: "open" },
          { fact: "issue.assigned_to_me", equals: true },
        ],
      },
    ],
  });

  it("is read on the state its conditions match, and kept through the settings", () => {
    const states = parse(theirs(["ci_failing", "review_comments"]))["acme/7"]!;
    const read = readWorkflow(states, {
      "issue.state": "open",
      "issue.assigned_to_me": false,
    });
    expect(read).toMatchObject({
      kind: "matched",
      state: { mute: ["ci_failing", "review_comments"] },
    });
    expect(
      readWorkflow(states, {
        "issue.state": "open",
        "issue.assigned_to_me": true,
      }),
    ).toMatchObject({ kind: "matched", state: { name: "work" } });
    expect(states[1]!.mute).toBeUndefined();
    const config = interpretConfig({
      version: 4,
      orchestrator: {
        github: {
          projects: ["acme/7"],
          workflows: theirs(["ci_failing", "review_comments"]),
        },
      },
    });
    expect(
      interpretConfig(configDocument(config)).orchestrator.github.workflows,
    ).toEqual({ "acme/7": states });
  });

  it("takes only events observed on the cards, each once, and at least one: anything else is refused naming them", () => {
    for (const bad of [[], "ci_failing", ["ci"], ["no_progress"], [1]])
      expect(() => parse(theirs(bad))).toThrow(
        /"acme\/7"\[0\]\.mute: mute には、タスクのカードで見るイベントを.*ci_failing, review_comments/u,
      );
    expect(() => parse(theirs(["ci_failing", "ci_failing"]))).toThrow(/mute/u);
  });
});

describe("the primary entry point", () => {
  const parse = (value: unknown) =>
    parseProjectWorkflows(value, (path) => {
      throw new Error(spelled(path));
    });
  const [closed, author, reader] = definition["acme/7"];
  const { primary_entry_point: _primary, ...plainReader } = reader!;

  it("is the one state marked primary_entry_point, kept through the settings", () => {
    expect(primaryEntryPoint(states)?.name).toBe("reader");
    const config = interpretConfig({
      version: 4,
      orchestrator: { github: { projects: ["acme/7"], workflows: definition } },
    });
    expect(configDocument(config)).toMatchObject({
      orchestrator: {
        github: {
          workflows: {
            "acme/7": [{}, {}, { name: "reader", primary_entry_point: true }],
          },
        },
      },
    });
  });

  it("is refused when a workflow has none, or more than one", () => {
    expect(() => parse({ "acme/7": [closed, author, plainReader] })).toThrow(
      '"acme/7".primary_entry_point',
    );
    expect(() =>
      parse({
        "acme/7": [
          closed,
          {
            ...author,
            entry: { assign_to_me: true },
            primary_entry_point: true,
          },
          reader,
        ],
      }),
    ).toThrow('"acme/7".primary_entry_point');
  });

  it("is refused on a state without an entry, or when it is not true", () => {
    expect(() =>
      parse({
        "acme/7": [
          closed,
          { ...author, primary_entry_point: true },
          plainReader,
        ],
      }),
    ).toThrow('"acme/7"[1].primary_entry_point');
    expect(() =>
      parse({
        "acme/7": [closed, author, { ...reader, primary_entry_point: false }],
      }),
    ).toThrow('"acme/7"[2].primary_entry_point');
  });

  it("is refused on load with the rule said", () => {
    expect(() =>
      interpretConfig({
        version: 4,
        orchestrator: {
          github: {
            projects: ["acme/7"],
            workflows: { "acme/7": [closed, author, plainReader] },
          },
        },
      }),
    ).toThrow(
      /orchestrator\.github\.workflows\."acme\/7"\.primary_entry_point: Project のワークフローごとに、ちょうど 1 つの状態に primary_entry_point = true を付け/u,
    );
  });
});

describe('approval = "<step>" on a state', () => {
  const parse = (value: unknown) =>
    parseProjectWorkflows(value, (path, hint) => {
      throw new Error(
        hint === undefined ? spelled(path) : `${spelled(path)}: ${hint}`,
      );
    });
  const [closed, author, reader] = definition["acme/7"];
  const merge = {
    name: "merge",
    work: "active",
    approval: "deliverable",
    entry: { lane: "Merge" },
    when: [
      { fact: "issue.state", equals: "open" },
      { fact: "issue.lane", equals: "Merge" },
    ],
  };
  const open = { "issue.state": "open", "issue.lane": "Merge" } as const;

  it("matches, and is entered, only once its step is approved; unread while that is not known", () => {
    const states = parse({ "acme/7": [closed, author, reader, merge] })[
      "acme/7"
    ]!;
    expect(states[3]).toMatchObject({ approval: "deliverable" });
    expect(readWorkflow(states, open)).toEqual({ kind: "unmatched" });
    expect(
      readWorkflow(states, open, (step) => step === "deliverable"),
    ).toMatchObject({ kind: "matched", state: { name: "merge" } });
    expect(readWorkflow(states, open, () => undefined)).toEqual({
      kind: "notRead",
    });
    const facts = { ...open, "issue.lane": "Elsewhere" };
    expect(workflowEntries(states, facts).map((one) => one.name)).not.toContain(
      "merge",
    );
    expect(
      workflowEntries(states, facts, () => true).map((one) => one.name),
    ).toContain("merge");
  });

  it('is kept through the settings, also on a done = "auto" state; refused on the primary entry point, a drop state, or when not a step name', () => {
    const config = interpretConfig({
      version: 4,
      orchestrator: {
        github: {
          projects: ["acme/7"],
          workflows: { "acme/7": [closed, author, reader, merge] },
        },
      },
    });
    expect(configDocument(config)).toMatchObject({
      orchestrator: {
        github: {
          workflows: { "acme/7": [{}, {}, {}, { approval: "deliverable" }] },
        },
      },
    });
    // A done = "auto" state may need the approval: the task closes only then.
    const done = parse({
      "acme/7": [{ ...closed, approval: "deliverable" }, author, reader],
    })["acme/7"]!;
    expect(readWorkflow(done, { "issue.state": "closed" })).toEqual({
      kind: "unmatched",
    });
    expect(
      readWorkflow(done, { "issue.state": "closed" }, () => true),
    ).toMatchObject({ kind: "matched", state: { name: "closed" } });
    for (const states of [
      [{ ...merge, approval: "" }, author, reader],
      [{ ...merge, approval: true }, author, reader],
      [closed, author, { ...reader, approval: "deliverable" }],
      [
        closed,
        author,
        reader,
        {
          name: "dropped",
          work: "paused",
          drop: true,
          approval: "deliverable",
          when: [{ fact: "issue.lane", equals: "Gone" }],
        },
      ],
    ])
      expect(() => parse({ "acme/7": states })).toThrow(/approval/u);
  });

  it("refuses requires_review and the fact report.accepted by name, showing approval instead", () => {
    expect(() =>
      parse({
        "acme/7": [{ ...closed, requires_review: true }, author, reader],
      }),
    ).toThrow(
      /"acme\/7"\[0\]\.requires_review: requires_review はなくなりました.*approval = "<step>"/u,
    );
    expect(() =>
      parse({
        "acme/7": [
          closed,
          author,
          {
            ...reader,
            when: [...reader.when, { fact: "report.accepted", equals: true }],
          },
        ],
      }),
    ).toThrow(
      /"acme\/7"\[2\]\.when\[4\]\.fact: report\.accepted はなくなりました.*approval = "<step>"/u,
    );
    // The settings say it too, as the key's hint.
    expect(() =>
      interpretConfig({
        version: 4,
        orchestrator: {
          github: {
            projects: ["acme/7"],
            workflows: {
              "acme/7": [{ ...closed, requires_review: true }, author, reader],
            },
          },
        },
      }),
    ).toThrow(ConfigError);
    try {
      interpretConfig({
        version: 4,
        orchestrator: {
          github: {
            projects: ["acme/7"],
            workflows: {
              "acme/7": [{ ...closed, requires_review: true }, author, reader],
            },
          },
        },
      });
    } catch (error: unknown) {
      expect((error as ConfigError).diagnostic.hint).toContain(
        'approval = "<step>"',
      );
    }
  });
});

describe('the fact approved: { fact = "approved", contains = "<step>" }', () => {
  const parse = (value: unknown) =>
    parseProjectWorkflows(value, (path, hint) => {
      throw new Error(
        hint === undefined ? spelled(path) : `${spelled(path)}: ${hint}`,
      );
    });
  const [closed, , reader] = definition["acme/7"];
  // Two states in one lane: the team's lanes cannot be changed.
  const confirm = {
    name: "実装・レビュー公開の確認",
    work: "active",
    when: [
      { fact: "issue.state", equals: "open" },
      { fact: "issue.lane", equals: "In Progress" },
      { fact: "approved", contains: "publish", not: true },
    ],
  };
  const publish = {
    name: "レビュー公開可",
    work: "active",
    approval: "publish",
    when: [
      { fact: "issue.state", equals: "open" },
      { fact: "issue.lane", equals: "In Progress" },
    ],
  };
  const states = parse({ "acme/7": [closed, reader, confirm, publish] })[
    "acme/7"
  ]!;
  const facts = { "issue.state": "open", "issue.lane": "In Progress" } as const;
  const name = (approved: (step: string) => boolean | undefined) => {
    const reading = readWorkflow(states, facts, approved);
    return reading.kind === "matched" ? reading.state.name : reading.kind;
  };

  it("tells two states in one lane apart: not proceeded, then proceeded; a consumed proceed flips it back", () => {
    expect(states[2]!.when[2]).toEqual({
      fact: "approved",
      contains: "publish",
      not: true,
    });
    // Before the proceed only the "not proceeded" state matches.
    expect(name(() => false)).toBe("実装・レビュー公開の確認");
    // After it only the gated state.
    let proceeded = true;
    const approved = (step: string) => step === "publish" && proceeded;
    expect(name(approved)).toBe("レビュー公開可");
    // Consumed (the task left the step): back to the first.
    proceeded = false;
    expect(name(approved)).toBe("実装・レビュー公開の確認");
    // The head unread: the fact is unread, and so the state.
    expect(name(() => undefined)).toBe("notRead");
    // Without the condition both states would match once approved.
    const both = parse({
      "acme/7": [
        closed,
        reader,
        { ...confirm, when: confirm.when.slice(0, 2) },
        publish,
      ],
    })["acme/7"]!;
    expect(readWorkflow(both, facts, () => true).kind).toBe("ambiguous");
  });

  it("is kept through the settings; refused for a step no state approves, or without contains", () => {
    const config = interpretConfig({
      version: 4,
      orchestrator: {
        github: {
          projects: ["acme/7"],
          workflows: { "acme/7": [closed, reader, confirm, publish] },
        },
      },
    });
    expect(configDocument(config)).toMatchObject({
      orchestrator: {
        github: {
          workflows: {
            "acme/7": [
              {},
              {},
              {
                when: [
                  {},
                  {},
                  { fact: "approved", contains: "publish", not: true },
                ],
              },
              {},
            ],
          },
        },
      },
    });
    const unknown = {
      ...confirm,
      when: [
        ...confirm.when.slice(0, 2),
        { fact: "approved", contains: "deliverable", not: true },
      ],
    };
    expect(() =>
      parse({ "acme/7": [closed, reader, unknown, publish] }),
    ).toThrow(
      /"acme\/7"\[2\]\.when\[2\]\.contains: "deliverable" はこのワークフローの工程ではありません/u,
    );
    for (const condition of [
      { fact: "approved", equals: "publish" },
      { fact: "approved", contains: "" },
      { fact: "approved", starts_with: "pub" },
    ])
      expect(() =>
        parse({
          "acme/7": [
            closed,
            reader,
            { ...confirm, when: [...confirm.when.slice(0, 2), condition] },
            publish,
          ],
        }),
      ).toThrow(/"acme\/7"\[2\]\.when\[2\]/u);
  });
});

describe('done on a state: "confirm", "self" or "auto"', () => {
  const [closed, author, reader] = definition["acme/7"];
  const settings = (states: readonly unknown[]) => ({
    version: 4,
    orchestrator: {
      github: { projects: ["acme/7"], workflows: { "acme/7": states } },
    },
  });
  const refusal = (states: readonly unknown[]) => {
    try {
      interpretConfig(settings(states));
    } catch (error: unknown) {
      if (error instanceof ConfigError) return error.message;
      throw error;
    }
    throw new Error("not refused");
  };

  it("is read, and kept through the settings; absent, task done is refused there", () => {
    for (const done of ["confirm", "self"] as const) {
      const config = interpretConfig(
        settings([closed, { ...author, done }, reader]),
      );
      const states = config.orchestrator.github.workflows!["acme/7"]!;
      expect(states[1]).toMatchObject({ done, work: "active" });
      expect(states[2]).not.toHaveProperty("done");
      expect(configDocument(config)).toMatchObject({
        orchestrator: {
          github: { workflows: { "acme/7": [{}, { done }, {}] } },
        },
      });
    }
    const auto = interpretConfig(settings([closed, author, reader]));
    expect(auto.orchestrator.github.workflows!["acme/7"]![0]).toEqual({
      name: "closed",
      done: "auto",
      when: [{ fact: "issue.state", equals: "closed" }],
    });
    expect(configDocument(auto)).toMatchObject({
      orchestrator: {
        github: { workflows: { "acme/7": [{ done: "auto" }, {}, {}] } },
      },
    });
    expect(configDocument(auto)).not.toHaveProperty(
      "orchestrator.github.workflows.acme/7.0.work",
    );
  });

  it("is refused, naming the state, for any other value", () => {
    for (const done of ["yes", true, ""])
      expect(refusal([closed, { ...author, done }, reader])).toMatch(
        /"acme\/7"\[1\]\.done[\s\S]*"confirm"[\s\S]*「author」/u,
      );
  });

  it('on a done = "auto" state, refuses a work, an entry, a drop and a catch-all when, each naming the state', () => {
    expect(refusal([{ ...closed, work: "paused" }, author, reader])).toMatch(
      /"acme\/7"\[0\]\.work[\s\S]*「closed」[\s\S]*work を消してください/u,
    );
    expect(
      refusal([{ ...closed, entry: { lane: "Done" } }, author, reader]),
    ).toMatch(/"acme\/7"\[0\]\.entry[\s\S]*「closed」[\s\S]*閉じてしまいます/u);
    expect(refusal([{ ...closed, drop: true }, author, reader])).toMatch(
      /"acme\/7"\[0\]\.done[\s\S]*「closed」[\s\S]*drop = true/u,
    );
    expect(refusal([author, reader, { ...closed, when: [] }])).toMatch(
      /"acme\/7"\[2\]\.done[\s\S]*「closed」[\s\S]*条件がありません/u,
    );
    // Every other state still needs its work.
    const { work: _work, ...idle } = author;
    void _work;
    expect(refusal([closed, idle, reader])).toMatch(/"acme\/7"\[1\]\.work/u);
  });

  it('refuses work = "complete", done_allowed and done_confirm by name, saying what to write', () => {
    expect(
      refusal([
        { ...closed, done: undefined, work: "complete" },
        author,
        reader,
      ]),
    ).toMatch(
      /"acme\/7"\[0\]\.work[\s\S]*work = "complete" はなくなりました[\s\S]*done = "auto"[\s\S]*cards\.all_closed/u,
    );
    expect(
      refusal([closed, { ...author, done_allowed: true }, reader]),
    ).toMatch(
      /"acme\/7"\[1\]\.done_allowed[\s\S]*done_allowed はなくなりました[\s\S]*done = "confirm"[\s\S]*done = "self"/u,
    );
    expect(
      refusal([
        closed,
        { ...author, done_allowed: true, done_confirm: false },
        reader,
      ]),
    ).toMatch(/done_allowed はなくなりました|done_confirm はなくなりました/u);
    expect(
      refusal([closed, { ...author, done_confirm: false }, reader]),
    ).toMatch(
      /"acme\/7"\[1\]\.done_confirm[\s\S]*done_confirm はなくなりました[\s\S]*done = "self"/u,
    );
  });
});

describe("the fact cards.all_closed", () => {
  const states = parseProjectWorkflows(
    {
      "acme/7": [
        {
          name: "over",
          done: "auto",
          when: [
            { fact: "issue.state", equals: "closed" },
            { fact: "cards.all_closed", equals: true },
          ],
        },
        {
          name: "closed, pull request open",
          work: "paused",
          when: [
            { fact: "issue.state", equals: "closed" },
            { fact: "cards.all_closed", equals: false },
          ],
        },
        definition["acme/7"][2],
      ],
    },
    (path) => {
      throw new Error(spelled(path));
    },
  )["acme/7"]!;

  it("is a boolean fact: true matches the closing state, false the other, unread leaves the reading unread", () => {
    const closed = { "issue.state": "closed" } as const;
    expect(
      readWorkflow(states, { ...closed, "cards.all_closed": true }),
    ).toMatchObject({ kind: "matched", state: { name: "over" } });
    expect(
      readWorkflow(states, { ...closed, "cards.all_closed": false }),
    ).toMatchObject({
      kind: "matched",
      state: { name: "closed, pull request open" },
    });
    expect(readWorkflow(states, closed)).toEqual({ kind: "notRead" });
  });

  it("takes only a boolean", () => {
    expect(() =>
      parseProjectWorkflows(
        {
          "acme/7": [
            {
              name: "over",
              done: "auto",
              when: [{ fact: "cards.all_closed", equals: "yes" }],
            },
            definition["acme/7"][2],
          ],
        },
        (path) => {
          throw new Error(spelled(path));
        },
      ),
    ).toThrow('"acme/7"[0].when[0]');
  });
});

describe("default_workflow: the workflow of a task on no Project with one", () => {
  const github = (extra: Record<string, unknown>) => ({
    version: 4,
    orchestrator: {
      github: {
        projects: ["acme/7"],
        workflows: definition,
        ...extra,
      },
    },
  });

  it("names one of the workflows, and is kept through the settings; absent, there is none", () => {
    const config = interpretConfig(github({ default_workflow: "acme/7" }));
    expect(configDocument(config)).toMatchObject({
      orchestrator: { github: { default_workflow: "acme/7" } },
    });
    expect(configDocument(interpretConfig(github({})))).not.toMatchObject({
      orchestrator: { github: { default_workflow: expect.anything() } },
    });
  });

  it("is refused when it names no workflow", () => {
    expect(() =>
      interpretConfig(github({ default_workflow: "acme/8" })),
    ).toThrow(ConfigError);
    expect(() => interpretConfig(github({ default_workflow: 7 }))).toThrow(
      ConfigError,
    );
  });
});

describe("a state marked drop", () => {
  const parse = (value: unknown) =>
    parseProjectWorkflows(value, (path) => {
      throw new Error(spelled(path));
    });
  const [closed, author, reader] = definition["acme/7"];
  const dropping = {
    name: "着手前・担当外",
    work: "paused",
    drop: true,
    when: [
      { fact: "issue.state", equals: "open" },
      { fact: "issue.assigned_to_me", equals: false },
    ],
  };

  it("is read, and kept through the settings", () => {
    const read = parse({ "acme/7": [closed, author, reader, dropping] });
    expect(read["acme/7"]![3]).toMatchObject({
      name: "着手前・担当外",
      drop: true,
    });
    const config = interpretConfig({
      version: 4,
      orchestrator: {
        github: {
          projects: ["acme/7"],
          workflows: { "acme/7": [closed, author, reader, dropping] },
        },
      },
    });
    expect(configDocument(config)).toMatchObject({
      orchestrator: {
        github: {
          workflows: { "acme/7": [{}, {}, {}, { drop: true }] },
        },
      },
    });
  });

  it("is refused with an entry or as the primary entry point, or when it is not true", () => {
    expect(() =>
      parse({
        "acme/7": [
          closed,
          author,
          reader,
          { ...dropping, entry: { lane: "Todo" } },
        ],
      }),
    ).toThrow('"acme/7"[3].drop');
    expect(() =>
      parse({ "acme/7": [closed, author, { ...reader, drop: true }] }),
    ).toThrow('"acme/7"[2].drop');
    expect(() =>
      parse({
        "acme/7": [closed, author, reader, { ...dropping, drop: false }],
      }),
    ).toThrow('"acme/7"[3].drop');
  });
});

describe("guarded moves: workflowBreach", () => {
  const parse = (value: unknown) =>
    parseProjectWorkflows(value, (path, hint) => {
      throw new Error(
        hint === undefined ? spelled(path) : `${spelled(path)}: ${hint}`,
      );
    });
  const [closed, , reader] = definition["acme/7"];
  const lane = (name: string) => [
    { fact: "issue.state", equals: "open" },
    { fact: "issue.lane", equals: name },
  ];
  const review = {
    name: "review",
    work: "waiting",
    exit_approval: "leave-review",
    when: lane("Review"),
  };
  const merge = {
    name: "merge",
    work: "active",
    approval: "merge",
    when: lane("Merge"),
  };
  const blocked = { name: "blocked", work: "waiting", when: lane("Blocked") };
  const states = parse({
    "acme/7": [closed, reader, review, merge, blocked],
  })["acme/7"]!;
  const at = (name: string) =>
    ({ "issue.state": "open", "issue.lane": name }) as const;
  const none = () => false;

  it("is a move into a gated state whose step is not proceeded, and none once it is", () => {
    expect(workflowBreach(states, at("Merge"), none, "blocked")).toMatchObject({
      kind: "enter",
      state: { name: "merge" },
      step: "merge",
    });
    expect(
      workflowBreach(
        states,
        at("Merge"),
        (step) => step === "merge",
        "blocked",
      ),
    ).toBeUndefined();
    // Nothing recorded before: still a move into the gated state.
    expect(workflowBreach(states, at("Merge"), none, undefined)).toMatchObject({
      kind: "enter",
    });
    // Unmatched for another reason (a lane no state names): not a guard's.
    expect(
      workflowBreach(states, at("Elsewhere"), none, "blocked"),
    ).toBeUndefined();
  });

  it("is a move out of a state with exit_approval whose step is not proceeded, wherever it went", () => {
    for (const facts of [at("Blocked"), at("Elsewhere"), at("Merge")])
      expect(workflowBreach(states, facts, none, "review")).toMatchObject({
        kind: "leave",
        state: { name: "review" },
        step: "leave-review",
      });
    // Staying is never a breach; leaving with the step proceeded is none.
    expect(
      workflowBreach(states, at("Review"), none, "review"),
    ).toBeUndefined();
    expect(
      workflowBreach(
        states,
        at("Blocked"),
        (step) => step === "leave-review",
        "review",
      ),
    ).toBeUndefined();
    // Entering it is free.
    expect(
      workflowBreach(states, at("Review"), none, "blocked"),
    ).toBeUndefined();
  });

  it("decides nothing on facts not read or an approval not known", () => {
    expect(
      workflowBreach(states, { "issue.state": "open" }, none, "review"),
    ).toBeUndefined();
    expect(
      workflowBreach(states, at("Blocked"), () => undefined, "review"),
    ).toBeUndefined();
  });

  it('is kept through the settings and named by approved and the steps; refused when empty, on a done = "auto" or a drop state', () => {
    expect(states[2]).toMatchObject({ exit_approval: "leave-review" });
    expect(workflowSteps(states)).toEqual(["leave-review", "merge"]);
    const config = interpretConfig({
      version: 4,
      orchestrator: {
        github: {
          projects: ["acme/7"],
          workflows: { "acme/7": [closed, reader, review] },
        },
      },
    });
    expect(configDocument(config)).toMatchObject({
      orchestrator: {
        github: {
          workflows: { "acme/7": [{}, {}, { exit_approval: "leave-review" }] },
        },
      },
    });
    // The fact approved may name it.
    expect(() =>
      parse({
        "acme/7": [
          closed,
          reader,
          review,
          {
            ...blocked,
            when: [
              ...blocked.when,
              { fact: "approved", contains: "leave-review", not: true },
            ],
          },
        ],
      }),
    ).not.toThrow();
    for (const bad of [
      [closed, reader, { ...review, exit_approval: "" }],
      [closed, reader, { ...review, exit_approval: 1 }],
      [{ ...closed, exit_approval: "x" }, reader],
      [
        closed,
        reader,
        { ...blocked, work: "paused", drop: true, exit_approval: "x" },
      ],
    ])
      expect(() => parse({ "acme/7": bad })).toThrow(/exit_approval/u);
    expect(() =>
      interpretConfig({
        version: 4,
        orchestrator: {
          github: {
            projects: ["acme/7"],
            workflows: {
              "acme/7": [closed, reader, { ...review, exit_approval: "" }],
            },
          },
        },
      }),
    ).toThrow(/exit_approval/u);
  });
});
