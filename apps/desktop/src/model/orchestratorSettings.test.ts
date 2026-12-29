import { bothRead } from "./refusal.js";
import { describe, expect, it } from "vitest";
import { CONFIG_SCHEMA_VERSION } from "./configTables/index.js";
import {
  configDocument,
  defaultConfig,
  interpretConfig as interpretDocument,
} from "./config.js";
import { ConfigError } from "./configError.js";
import { settingValueRefusal as valueRefusal } from "./configTables/declare.js";
import { wrongIn } from "./configTables/fileValues.js";
import { ORCHESTRATOR } from "./configTables/orchestrator.js";

const interpretConfig = (document: Record<string, unknown>) =>
  interpretDocument({ version: CONFIG_SCHEMA_VERSION, ...document });

/** What refusing `document` says: its code, the key, and why. */
function refusalOf(
  document: Record<string, unknown>,
): ConfigError["diagnostic"] | undefined {
  try {
    interpretConfig(document);
  } catch (error) {
    return error instanceof ConfigError ? error.diagnostic : undefined;
  }
  return undefined;
}

/** Where `orchestrator`, everything else at its default, is not what the table takes. */
function wrongAt(orchestrator: Partial<typeof DEFAULT_ORCHESTRATOR>) {
  const wrong = wrongIn(
    ORCHESTRATOR,
    { ...DEFAULT_ORCHESTRATOR, ...orchestrator },
    [],
  );
  return wrong && [...wrong.path, ...(wrong.refusal.at ?? [])];
}

/** Each key `orchestrator` names is refused by name, saying why it went. */
function expectRefusedKeys(orchestrator: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(orchestrator))
    expect(refusalOf({ orchestrator: { [key]: value } })).toMatchObject({
      code: "retired_key",
      path: ["orchestrator", key],
      hint: expect.stringMatching(
        new RegExp(
          `^orchestrator\\.${key} は使われなくなりました。.+このキーは削除してください。$`,
          "u",
        ),
      ),
    });
}

/** Each `events` pattern is refused, saying what became of its type. */
function expectRefusedPatterns(patterns: readonly string[]): void {
  for (const pattern of patterns)
    expect(
      refusalOf({ orchestrator: { events: ["*", pattern] } }),
    ).toMatchObject({
      code: "invalid_orchestrator",
      path: ["orchestrator", "events"],
      hint: expect.stringContaining(JSON.stringify(pattern)),
    });
}
import {
  PURPOSES,
  PURPOSE_FALLBACK,
  deliveryPurpose,
  pickPurposeProfile,
  workingPurposes,
  type Unusable,
} from "./orchestratorPurposes.js";
import { autoOffDue, nextAutoOffAt } from "./autoOff.js";
import {
  eventAllowed,
  eventPatternProblem,
  renderEventPrompt,
} from "./orchestratorEvents.js";
import { formatInterval, parseInterval } from "./interval.js";
import { parseProjectRef } from "./projectRef.js";
import { orchestratorLaunchProfile } from "./orchestratorLaunch.js";
import { DEFAULT_ORCHESTRATOR } from "./config.testKit.js";
import { ORCHESTRATOR_LAUNCH_ID, presentationOf } from "./agentProfile.js";

describe("[orchestrator] settings", () => {
  it("refuses the removed plan_first, saying the skill decides it now", () => {
    expect(() =>
      interpretConfig({ orchestrator: { plan_first: ["claude"] } }),
    ).toThrow(
      /^orchestrator\.plan_first .*方針を先にリーダーと相談するかどうかはスキルで決める.*retired_key/u,
    );
  });

  it("reads [orchestrator.purposes] (one id or a list), writes it back, and refuses an unknown purpose or profile, or a terminal one", () => {
    const read = interpretConfig({
      orchestrator: {
        purposes: { quick_text: "claude", gate_checker: ["codex", "claude"] },
      },
    });
    expect(read.orchestrator.purposes).toEqual({
      quick_text: ["claude"],
      gate_checker: ["codex", "claude"],
    });
    expect(read.orchestrator.usage_limit_percent).toBe(90);
    expect(configDocument(read)["orchestrator"]).toMatchObject({
      purposes: { quick_text: "claude", gate_checker: ["codex", "claude"] },
    });
    expect(interpretConfig(configDocument(read)).orchestrator.purposes).toEqual(
      read.orchestrator.purposes,
    );
    expect(() =>
      interpretConfig({
        orchestrator: { purposes: { fast: "claude" } },
      }),
    ).toThrow(/orchestrator\.purposes\.fast/u);
    expect(() =>
      interpretConfig({
        orchestrator: {
          purposes: { gate_checker: ["claude", "nope-profile"] },
        },
      }),
    ).toThrow(
      /^orchestrator\.purposes\.gate_checker: .*invalid_orchestrator_purpose/u,
    );
    // The orchestrator's side starts GUI agents only: a custom profile is
    // a terminal.
    const terminal = [
      {
        id: "mine",
        display_name: "Mine",
        kind: "custom",
        command: "my-agent",
      },
    ];
    for (const purposes of [{ gate_checker: "mine" }, { quick_text: ["mine"] }])
      expect(() =>
        interpretConfig({
          agent_profiles: terminal,
          orchestrator: { purposes },
        }),
      ).toThrow(/invalid_orchestrator_purpose/u);
    // The old keys are gone, not shimmed.
    expect(() =>
      interpretConfig({ orchestrator: { agent_profile: "claude" } }),
    ).toThrow(/orchestrator\.agent_profile/u);
    expect(() =>
      interpretConfig({ orchestrator: { delivery_models: { "*": "sonnet" } } }),
    ).toThrow(/orchestrator\.delivery_models/u);
    expect(() =>
      interpretConfig({ orchestrator: { presentation: "tui" } }),
    ).toThrow(
      /^orchestrator\.presentation .*いつも GUI エージェント.*retired_key/u,
    );
    // `[orchestrator.tiers]` became purposes: refused, no shim.
    expect(() =>
      interpretConfig({
        orchestrator: { tiers: { standard: "claude" } },
      }),
    ).toThrow(
      /^\[orchestrator\.tiers\] .*の内容は別の場所に移りました。DevHub 自身の起動は用途ごとのプロファイル.*起動のたびにリーダーが.*retired_key/u,
    );
    expect(() =>
      interpretConfig({ orchestrator: { tier_limit_percent: 80 } }),
    ).toThrow(
      /^orchestrator\.tier_limit_percent .*`\[orchestrator\.purposes\]`.*retired_key/u,
    );
  });

  it("refuses [orchestrator] delivery: every delivery is a fork of the leader", () => {
    for (const delivery of ["fork", "scratch"])
      expect(() => interpretConfig({ orchestrator: { delivery } })).toThrow(
        /^orchestrator\.delivery .*リーダーのフォーク.*fork_deliveries.*retired_key/u,
      );
    expect(
      configDocument(interpretConfig({}))["orchestrator"],
    ).not.toHaveProperty("delivery");
  });

  it("refuses [orchestrator] review: every fork returns its summary to the main leader", () => {
    for (const review of ["on", "off"])
      expect(() => interpretConfig({ orchestrator: { review } })).toThrow(
        /^orchestrator\.review .*要約をメインリーダーに返し.*retired_key/u,
      );
  });

  it("refuses the handler purpose: leaders are forks on the leader's model", () => {
    expect(() =>
      interpretConfig({
        orchestrator: { purposes: { handler: "claude" } },
      }),
    ).toThrow(
      /^orchestrator\.purposes\.handler .*リーダーのフォーク.*retired_key/u,
    );
  });

  it("refuses the members' purposes: the leader chooses a member's profile at each start", () => {
    for (const purpose of [
      "chore",
      "research",
      "solver",
      "review_light",
      "review_deep",
    ])
      expect(
        refusalOf({
          orchestrator: { purposes: { [purpose]: "claude" } },
        }),
      ).toMatchObject({
        code: "retired_key",
        path: ["orchestrator", "purposes", purpose],
        hint: expect.stringMatching(
          /は使われなくなりました。メンバーのプロファイルは、起動のたびにリーダーが.*`description`.*このキーは削除してください。$/u,
        ),
      });
  });

  it("takes a profile of any kind for gate_checker: it is not a fork", () => {
    expect(
      interpretConfig({
        orchestrator: { purposes: { gate_checker: ["codex", "claude"] } },
      }).orchestrator.purposes,
    ).toEqual({ gate_checker: ["codex", "claude"] });
  });

  it("names DevHub's own launches as its only purposes: a member's profile is no purpose's", () => {
    expect([...PURPOSES]).toEqual(["quick_text", "screener", "gate_checker"]);
    for (const purpose of PURPOSES)
      expect(PURPOSE_FALLBACK[purpose][0]).toBe(purpose);
    // Only the screener falls anywhere: to quick_text's list.
    expect(PURPOSE_FALLBACK).toEqual({
      quick_text: ["quick_text"],
      screener: ["screener", "quick_text"],
      gate_checker: ["gate_checker"],
    });
  });

  it("never picks a bare profile for the gate checker: a list of bare ones is as unset", () => {
    const bare = (profile: string) => profile.endsWith("-bare");
    const purposes = {
      quick_text: ["luna-bare"],
      gate_checker: ["haiku-bare", "haiku"],
    };
    const working = workingPurposes(purposes, bare);
    expect(pickPurposeProfile(working, "gate_checker")).toEqual({
      kind: "profile",
      profile: "haiku",
      purpose: "gate_checker",
    });
    expect(
      pickPurposeProfile(
        workingPurposes({ gate_checker: ["haiku-bare"] }, bare),
        "gate_checker",
      ),
    ).toEqual({ kind: "unset" });
    // A quick question is one answer in text: its bare profiles are picked.
    expect(pickPurposeProfile(working, "quick_text")).toMatchObject({
      profile: "luna-bare",
    });
  });

  it("resolves each purpose to its own list first; the screener then to quick_text's", () => {
    const own = Object.fromEntries(
      PURPOSES.map((purpose) => [purpose, [`p-${purpose}`]]),
    );
    for (const purpose of PURPOSES)
      expect(pickPurposeProfile(own, purpose)).toEqual({
        kind: "profile",
        profile: `p-${purpose}`,
        purpose,
      });
    expect(pickPurposeProfile({ quick_text: ["q"] }, "screener")).toMatchObject(
      { profile: "q", purpose: "quick_text" },
    );
    // Nothing falls to another purpose's list but the screener.
    expect(pickPurposeProfile({ quick_text: ["q"] }, "gate_checker")).toEqual({
      kind: "unset",
    });
    expect(pickPurposeProfile({ gate_checker: ["g"] }, "quick_text")).toEqual({
      kind: "unset",
    });
    // A fallback's plan comes before the purpose's own paid route.
    expect(
      pickPurposeProfile(
        { screener: ["claude-api"], quick_text: ["codex"] },
        "screener",
        (id, pass) =>
          id === "claude-api"
            ? pass === "paid"
              ? { route: "api" }
              : { provider: "claude", reason: bothRead("weekly 100%") }
            : undefined,
      ),
    ).toMatchObject({ profile: "codex", purpose: "quick_text" });
  });

  it("reads hidden and description on a profile, and writes them back", () => {
    const read = interpretConfig({
      agent_profiles: [
        {
          id: "luna",
          kind: "codex",
          display_name: "Luna",
          hidden: true,
          description: "cheap text work",
        },
      ],
    });
    expect(read.agent_profiles[0]).toMatchObject({
      hidden: true,
      description: "cheap text work",
    });
    expect(
      interpretConfig(configDocument(read)).agent_profiles[0],
    ).toMatchObject({ hidden: true, description: "cheap text work" });
  });

  it("reads bare on a Claude or Codex profile, writes it back, and makes it a GUI profile; refuses it elsewhere", () => {
    const read = interpretConfig({
      agent_profiles: [
        { id: "quick", kind: "claude", display_name: "Quick", bare: true },
        { id: "plain", kind: "codex", display_name: "Plain" },
      ],
    });
    expect(read.agent_profiles[0]).toMatchObject({ bare: true });
    expect(read.agent_profiles[1]).not.toHaveProperty("bare");
    expect(
      interpretConfig(configDocument(read)).agent_profiles[0],
    ).toMatchObject({ bare: true });
    expect(presentationOf(read.agent_profiles[0]!.kind)).toBe("gui");
    expect(
      refusalOf({
        agent_profiles: [
          { id: "o", kind: "opencode", display_name: "O", bare: true },
        ],
      }),
    ).toMatchObject({
      code: "invalid_profile",
      hint: expect.stringContaining("claude か codex") as string,
    });
    // No profile chooses a terminal any more: the key itself goes.
    expect(
      refusalOf({
        agent_profiles: [
          {
            id: "t",
            kind: "claude",
            display_name: "T",
            bare: true,
            presentation: "tui",
          },
        ],
      }),
    ).toMatchObject({ code: "retired_key" });
  });

  it("picks the first usable profile of a purpose, by its chain", () => {
    const purposes = {
      quick_text: ["haiku"],
      screener: ["luna"],
      gate_checker: ["haiku", "sonnet"],
    };
    expect(pickPurposeProfile(purposes, "screener")).toEqual({
      kind: "profile",
      profile: "luna",
      purpose: "screener",
    });
    const limits = new Map<string, Unusable>([
      [
        "luna",
        { provider: "codex", reason: bothRead("primary 95%"), until: 2_000 },
      ],
      [
        "haiku",
        {
          provider: "claude",
          reason: bothRead("a usage limit was hit"),
          until: 1_000,
        },
      ],
    ]);
    expect(
      pickPurposeProfile(purposes, "gate_checker", (id) => limits.get(id)),
    ).toEqual({ kind: "profile", profile: "sonnet", purpose: "gate_checker" });
    expect(
      pickPurposeProfile(purposes, "screener", (id) => limits.get(id)),
    ).toEqual({
      kind: "exhausted",
      skipped: [
        { profile: "luna", unusable: limits.get("luna") },
        { profile: "haiku", unusable: limits.get("haiku") },
      ],
      until: 1_000,
    });
    expect(pickPurposeProfile({}, "gate_checker")).toEqual({ kind: "unset" });
  });

  it("fixes which purpose a delivery runs on: a gate check alone gate_checker, anything else the leader's own model", () => {
    expect(deliveryPurpose(["gate.check"])).toBe("gate_checker");
    expect(deliveryPurpose(["gate.check", "gate.check"])).toBe("gate_checker");
    expect(
      deliveryPurpose(["gate.check", "task.needs_handling"]),
    ).toBeUndefined();
    expect(deliveryPurpose(["person.answered"])).toBeUndefined();
    expect(deliveryPurpose(["timer.review_plan"])).toBeUndefined();
    // Screening is a leader turn: the leader's own model.
    expect(deliveryPurpose(["devhub.screening"])).toBeUndefined();
  });

  it("refuses [orchestrator] profile on load, naming the keys that replaced it", () => {
    expect(() =>
      interpretConfig({ orchestrator: { profile: "claude" } }),
    ).toThrow(
      /^orchestrator\.profile .*`orchestrator\.model` と `orchestrator\.effort`.*retired_key/u,
    );
  });

  it("reads model, effort and env for the orchestrator's own sessions, writes them back, and refuses a bad effort or env key", () => {
    const read = interpretConfig({
      orchestrator: {
        model: "opus",
        effort: "high",
        env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "256000" },
      },
    });
    expect(read.orchestrator).toMatchObject({
      model: "opus",
      effort: "high",
      env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "256000" },
    });
    expect(configDocument(read)["orchestrator"]).toMatchObject({
      model: "opus",
      effort: "high",
      env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "256000" },
    });
    expect(() => interpretConfig({ orchestrator: { effort: "huge" } })).toThrow(
      /orchestrator\.effort/u,
    );
    expect(() =>
      interpretConfig({ orchestrator: { env: { "1BAD": "x" } } }),
    ).toThrow(/orchestrator\.env/u);
    // What a fork is started on is a model's name in every record of it.
    expect(() =>
      interpretConfig({ orchestrator: { model: "claude opus" } }),
    ).toThrow(/orchestrator\.model/u);
    // It always runs Claude Code, from the person's Claude command, in the GUI.
    expect(
      orchestratorLaunchProfile(read.orchestrator, [
        { kind: "codex", command: "codex" },
        { kind: "claude", command: "/opt/bin/claude" },
      ]),
    ).toEqual({
      id: ORCHESTRATOR_LAUNCH_ID,
      display_name: "Orchestrator",
      kind: "claude",
      command: "/opt/bin/claude",
      args: ["--model", "opus", "--effort", "high"],
      env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: "256000" },
      secret_env: {},
    });
    expect(orchestratorLaunchProfile(DEFAULT_ORCHESTRATOR, []).args).toEqual(
      [],
    );
  });

  it("defaults root to ~/orchestrator, and states it", () => {
    expect(DEFAULT_ORCHESTRATOR.root).toBe("~/orchestrator");
    expect(interpretConfig({}).orchestrator.root).toBe("~/orchestrator");
    expect(
      interpretConfig({ orchestrator: { root: "~/workspace/work/x" } })
        .orchestrator.root,
    ).toBe("~/workspace/work/x");
    expect(configDocument(defaultConfig())["orchestrator"]).toMatchObject({
      root: "~/orchestrator",
      event_prompt: DEFAULT_ORCHESTRATOR.event_prompt,
    });
  });

  it("refuses blocked_lanes and quiet_lanes (and the older blocking_lanes) as unknown, naming the workflow state that replaces each", () => {
    const lane = [{ project: "my-org/7", status: "Blocked" }];
    for (const [key, at, work] of [
      ["blocked_lanes", { github: { blocked_lanes: lane } }, "waiting"],
      ["quiet_lanes", { github: { quiet_lanes: lane } }, "paused"],
      ["blocking_lanes", { github: { blocking_lanes: lane } }, "waiting"],
      ["blocked_lanes", { blocked_lanes: ["Blocked"] }, "waiting"],
      ["blocking_lanes", { blocking_lanes: ["Blocked"] }, "waiting"],
    ] as const)
      expect(() => interpretConfig({ orchestrator: at })).toThrow(
        new RegExp(
          `^orchestrator\\.(github\\.)?${key} .*Project のワークフローに置き換わりました。.*work = "${work}".*Workflows.*retired_key`,
          "u",
        ),
      );
    expect(() =>
      interpretConfig({ orchestrator: { in_progress_lane: "In Progress" } }),
    ).toThrow(
      /^orchestrator\.in_progress_lane .*`entry` の `lane` に.*retired_key/u,
    );
  });

  it("refuses the removed in_progress_lanes as unknown, saying where the lane a card is moved to is written", () => {
    expect(() =>
      interpretConfig({
        orchestrator: {
          github: {
            in_progress_lanes: [{ project: "my-org/7", status: "In Progress" }],
          },
        },
      }),
    ).toThrow(
      /^orchestrator\.github\.in_progress_lanes .*`entry` の `lane` に.*retired_key/u,
    );
  });

  it("refuses the removed saving_interval as unknown, saying it was removed", () => {
    expect(() =>
      interpretConfig({ orchestrator: { saving_interval: "5m" } }),
    ).toThrow(
      /^orchestrator\.saving_interval .*Saving はもう配信を溜めたり.*retired_key/u,
    );
  });

  it("reads events, [orchestrator.github] and [[orchestrator.timers]]", () => {
    const config = interpretConfig({
      orchestrator: {
        events: ["person.*", "!person.new_request", "gate.check"],
        github: { projects: ["my-org/7"], interval: "2m" },
        timers: [{ name: "tick", interval: "5m" }],
      },
    });
    expect(config.orchestrator.events).toEqual([
      "person.*",
      "!person.new_request",
      "gate.check",
    ]);
    expect(config.orchestrator.github).toEqual({
      projects: ["my-org/7"],
      interval: "2m",
    });
    expect(config.orchestrator.timers).toEqual([
      { name: "tick", interval: "5m" },
    ]);
    // And writes them back as tables.
    expect(configDocument(config)["orchestrator"]).toMatchObject({
      events: ["person.*", "!person.new_request", "gate.check"],
      github: { projects: ["my-org/7"], interval: "2m" },
      timers: [{ name: "tick", interval: "5m" }],
    });
    expect(interpretConfig({}).orchestrator.events).toEqual(
      DEFAULT_ORCHESTRATOR.events,
    );
  });

  it("refuses what does not read, by the key it is about", () => {
    expect(wrongAt({ events: ["GitHub!"] })).toEqual(["events"]);
    expect(
      wrongAt({
        github: {
          ...DEFAULT_ORCHESTRATOR.github,
          projects: ["my-org"],
        },
      }),
    ).toEqual(["github", "projects"]);
    expect(
      wrongAt({ github: { ...DEFAULT_ORCHESTRATOR.github, interval: "5s" } }),
    ).toEqual(["github", "interval"]);
    expect(
      wrongAt({
        timers: [
          { name: "tick", interval: "5m" },
          { name: "tick", interval: "1h" },
        ],
      }),
    ).toEqual(["timers", 1, "name"]);
    expect(wrongAt({ timers: [{ name: "t", interval: "5" }] })).toEqual([
      "timers",
      0,
      "interval",
    ]);
  });

  it("refuses a retired usage_thresholds and the retired types of the events redesign, saying why", () => {
    expectRefusedKeys({ usage_thresholds: [80, 95] });
    expectRefusedPatterns([
      "!usage.threshold",
      "task.runnable",
      "!task.obsolete",
      "plan.unplaced",
      "plan.scope_conflict",
      "!escalation.stale",
      "escalation.withdrawn",
      "!task.idle",
      "init",
      "plan.review",
      "escalation_answered",
      "request",
      "agent_managed",
      "agent_unmanaged",
      "task.maybe_done",
      "gate.stalled",
      "task.human_direct",
    ]);
    expect(
      interpretConfig({ orchestrator: { events: ["*", "gate.check"] } })
        .orchestrator.events,
    ).toEqual(["*", "gate.check"]);
    expect(eventAllowed("timer.review_plan", DEFAULT_ORCHESTRATOR.events)).toBe(
      true,
    );
  });

  it("reads max_running, defaults it to 5, and refuses what is not 1 to 20", () => {
    expect(interpretConfig({}).orchestrator.max_running).toBe(5);
    expect(
      interpretConfig({ orchestrator: { max_running: 3 } }).orchestrator
        .max_running,
    ).toBe(3);
    for (const bad of [0, 21, 2.5])
      expect(valueRefusal(ORCHESTRATOR.keys.max_running, bad)).toMatchObject({
        code: "invalid_orchestrator",
      });
    expect(
      configDocument({
        ...defaultConfig(),
        orchestrator: { ...DEFAULT_ORCHESTRATOR, max_running: 4 },
      })["orchestrator"],
    ).toMatchObject({ max_running: 4 });
  });

  it("refuses a retired delivery_interval (saving delivers as full) and state_resend (nothing is re-sent on a clock)", () => {
    expectRefusedKeys({ delivery_interval: "1m", state_resend: "1h" });
  });

  it("refuses a retired review_interval, needs_action_reminder, triage, needs_action, escalation_withdrawn and task.integration", () => {
    expectRefusedKeys({ needs_action_reminder: "6h", review_interval: "30m" });
    expectRefusedPatterns([
      "!needs_action",
      "escalation_withdrawn",
      "!task.integration",
      "!triage",
      "task.needs_handling",
    ]);
    // The family agent.* has a member again (agent.untasked): kept.
    expect(
      interpretConfig({ orchestrator: { events: ["*", "agent.*"] } })
        .orchestrator.events,
    ).toEqual(["*", "agent.*"]);
  });

  it("refuses a retired wait_reminder_interval, reminder_interval and retired event patterns", () => {
    expectRefusedKeys({
      wait_reminder_interval: "30m",
      reminder_interval: "1h",
    });
    expectRefusedPatterns([
      "!agent.turn_ended",
      "github.lane_changed",
      "!github.reply",
    ]);
  });

  it("refuses the person's event types by their old name, naming the new", () => {
    for (const [old, now] of [
      ["human.answered", "person.answered"],
      ["!human.new_request", "person.new_request"],
      ["human.manage_agent", "person.manage_agent"],
      ["human.*", "person.*"],
    ] as const)
      expect(refusalOf({ orchestrator: { events: ["*", old] } })).toMatchObject(
        {
          code: "invalid_orchestrator",
          path: ["orchestrator", "events"],
          hint: expect.stringContaining(`\`${now}\` に改名されました`),
        },
      );
  });

  it("defaults the events to the 待機中 and 停滞 ones, without 不明; an old unaccounted pattern is valid and matches nothing", () => {
    for (const type of ["escalation.stalled", "waiting.changed"])
      expect(eventAllowed(type, DEFAULT_ORCHESTRATOR.events)).toBe(true);
    expect(DEFAULT_ORCHESTRATOR.events).not.toContain("unaccounted");
    expect(DEFAULT_ORCHESTRATOR.events).not.toContain("escalation.taken");
    expect(eventPatternProblem("unaccounted")).toBe(false);
    expect(
      interpretConfig({
        orchestrator: { events: ["devhub.init", "unaccounted"] },
      }).orchestrator.events,
    ).toEqual(["devhub.init", "unaccounted"]);
  });

  it("filters by the last matching pattern", () => {
    const patterns = ["task.*", "!task.human_direct", "task.needs_handling"];
    expect(eventAllowed("person.answered", patterns)).toBe(false);
    expect(eventAllowed("task.changed", patterns)).toBe(true);
    expect(eventAllowed("task.human_direct", patterns)).toBe(false);
    expect(eventAllowed("task.needs_handling", patterns)).toBe(true);
    expect(eventAllowed("task.needs_handling", patterns)).toBe(true);
    expect(eventAllowed("plan.behind", patterns)).toBe(false);
    expect(eventAllowed("triage", patterns)).toBe(false);
    expect(eventAllowed("custom.deploy", ["*"])).toBe(true);
    expect(eventPatternProblem("timer.*")).toBe(false);
    expect(eventPatternProblem("!agent.started")).toBe(false);
    expect(eventPatternProblem("a b")).toBe(true);
    // The default is everything: there is no chatter left to filter.
    expect(eventAllowed("usage.threshold", DEFAULT_ORCHESTRATOR.events)).toBe(
      true,
    );
  });

  it("reads intervals and project references", () => {
    expect(parseInterval("90s")).toBe(90_000);
    expect(parseInterval("1h30m")).toBe(5_400_000);
    expect(parseInterval("1.5h")).toBe(5_400_000);
    expect(parseInterval("0.5d12h")).toBe(86_400_000);
    expect(parseInterval("0.0015s")).toBe(2);
    for (const bad of [
      "5",
      "1.5",
      "1.h",
      ".5h",
      "1.5.2h",
      "-1h",
      "1h 30m",
      "1w",
      "1H",
      "",
    ])
      expect(parseInterval(bad)).toBeUndefined();
    expect(formatInterval(5_400_000)).toBe("1h30m");
    expect(parseProjectRef("my-org/7")).toEqual({ owner: "my-org", number: 7 });
    expect(parseProjectRef("my-org/0")).toBeUndefined();
  });

  it("renders {EVENT} and {EVENT_JSON}, and appends the event when neither is there", () => {
    expect(renderEventPrompt("/go {EVENT}", "E", "[1]")).toBe("/go E");
    expect(renderEventPrompt("{EVENT}\n{EVENT_JSON}", "E", "[1]")).toBe(
      "E\n[1]",
    );
    expect(renderEventPrompt("/go {EVENT_JSON}", "E", '[{"type":"x"}]')).toBe(
      '/go [{"type":"x"}]',
    );
    expect(renderEventPrompt("handle it", "E")).toBe("handle it\n\nE");
  });
});

describe("saving_threshold", () => {
  it("defaults to 80, and is stated", () => {
    const config = interpretConfig({});
    expect(config.orchestrator.saving_threshold).toBe(80);
    expect(configDocument(config)).toMatchObject({
      orchestrator: { saving_threshold: 80 },
    });
  });

  it("is read and written back when set", () => {
    const config = interpretConfig({ orchestrator: { saving_threshold: 90 } });
    expect(config.orchestrator.saving_threshold).toBe(90);
    expect(
      (configDocument(config)["orchestrator"] as Record<string, unknown>)[
        "saving_threshold"
      ],
    ).toBe(90);
  });

  it("is a whole percent from 1 to 100", () => {
    const { saving_threshold } = ORCHESTRATOR.keys;
    for (const bad of [0, 101, 80.5])
      expect(valueRefusal(saving_threshold, bad)).toMatchObject({
        code: "invalid_orchestrator",
      });
    expect(valueRefusal(saving_threshold, 100)).toBeUndefined();
  });
});

describe("usage_limit_percent", () => {
  it("is a percent from 1 to 100", () => {
    const { usage_limit_percent } = ORCHESTRATOR.keys;
    for (const bad of [0.5, 101])
      expect(valueRefusal(usage_limit_percent, bad)).toMatchObject({
        code: "invalid_orchestrator",
      });
    for (const good of [1, 97.5, 100])
      expect(valueRefusal(usage_limit_percent, good)).toBeUndefined();
  });
});

describe("auto_off: the nightly switch's window", () => {
  const at = (hour: number, minute = 0, day = 17) =>
    new Date(2026, 10, day, hour, minute).getTime();
  const NIGHT = { enabled: true, from: "20:00", until: "05:00" };

  it("is due at every hour on the hour from `from`, `until` not included, wrapping midnight", () => {
    expect(autoOffDue(NIGHT, at(19, 59))).toBeUndefined();
    expect(autoOffDue(NIGHT, at(20))).toBe(at(20));
    expect(autoOffDue(NIGHT, at(20, 59))).toBe(at(20));
    expect(autoOffDue(NIGHT, at(0, 10, 18))).toBe(at(0, 0, 18));
    expect(autoOffDue(NIGHT, at(4, 59, 18))).toBe(at(4, 0, 18));
    expect(autoOffDue(NIGHT, at(5, 0, 18))).toBeUndefined();
    expect(nextAutoOffAt(NIGHT, at(12))).toBe(at(20));
    expect(nextAutoOffAt(NIGHT, at(20, 30))).toBe(at(21));
    expect(nextAutoOffAt(NIGHT, at(4, 30, 18))).toBe(at(20, 0, 18));
  });

  it("starts at the first hour on the hour inside a window that starts mid-hour, and holds one that does not wrap", () => {
    const half = { enabled: true, from: "20:30", until: "23:00" };
    expect(autoOffDue(half, at(20, 40))).toBeUndefined();
    expect(nextAutoOffAt(half, at(20, 40))).toBe(at(21));
    expect(autoOffDue(half, at(22, 59))).toBe(at(22));
    expect(autoOffDue(half, at(23, 0))).toBeUndefined();
    const early = { enabled: true, from: "01:00", until: "06:00" };
    expect(autoOffDue(early, at(23))).toBeUndefined();
    expect(autoOffDue(early, at(5, 30))).toBe(at(5));
  });

  it("is nothing when disabled, and off by default", () => {
    expect(DEFAULT_ORCHESTRATOR.auto_off).toEqual({ ...NIGHT, enabled: false });
    const off = { ...NIGHT, enabled: false };
    expect(autoOffDue(off, at(22))).toBeUndefined();
    expect(nextAutoOffAt(off, at(12))).toBeUndefined();
  });

  it("reads [orchestrator.auto_off], writes only what differs, and refuses a malformed window", () => {
    expect(
      interpretConfig({
        orchestrator: { auto_off: { enabled: false, until: "06:00" } },
      }).orchestrator.auto_off,
    ).toEqual({ enabled: false, from: "20:00", until: "06:00" });
    expect(
      wrongAt({
        auto_off: { ...NIGHT, from: "8pm" },
      }),
    ).toEqual(["auto_off", "from"]);
    expect(
      wrongAt({
        auto_off: { ...NIGHT, until: "20:00" },
      }),
    ).toEqual(["auto_off", "until"]);
    const document = configDocument({
      ...defaultConfig(),
      orchestrator: {
        ...DEFAULT_ORCHESTRATOR,
        auto_off: { ...NIGHT, from: "21:00" },
      },
    });
    expect(
      (document["orchestrator"] as Record<string, unknown>)["auto_off"],
    ).toEqual({ ...NIGHT, enabled: true, from: "21:00" });
  });
});
