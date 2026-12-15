import { describe, expect, it } from "vitest";
import {
  CONFIG_SCHEMA_VERSION,
  configDocument,
  defaultConfig,
  ConfigError,
  interpretConfig as interpretDocument,
  profilePresentation,
} from "./config.js";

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

/** Each key `orchestrator` names is refused by name, saying why it went. */
function expectRefusedKeys(orchestrator: Record<string, unknown>): void {
  for (const [key, value] of Object.entries(orchestrator))
    expect(refusalOf({ orchestrator: { [key]: value } })).toMatchObject({
      code: "retired_key",
      path: `orchestrator.${key}`,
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
      path: "orchestrator.events",
      hint: expect.stringContaining(JSON.stringify(pattern)),
    });
}
import {
  DEFAULT_ORCHESTRATOR,
  DEFAULT_PURPOSE,
  PURPOSES,
  PURPOSE_FALLBACK,
  AGENT_PURPOSES,
  autoOffDue,
  nextAutoOffAt,
  DEFAULT_ORCHESTRATOR_EVENTS,
  eventAllowed,
  eventPatternProblem,
  formatInterval,
  orchestratorProblem,
  parseInterval,
  githubHealth,
  parseProjectRef,
  projectUrl,
  renderEventPrompt,
  orchestratorLaunchProfile,
  deliveryPurpose,
  pickPurposeProfile,
  purposeProfile,
  planFirstProfile,
  workingPurposes,
  type Unusable,
} from "./orchestratorSettings.js";
import { ORCHESTRATOR_LAUNCH_ID } from "./domain.js";

describe("[orchestrator] settings", () => {
  it("reads plan_first (the profiles whose members settle their plan first), writes it back, and refuses an id that is no profile", () => {
    expect(defaultConfig().orchestrator.plan_first).toEqual([]);
    expect(
      configDocument(defaultConfig())["orchestrator"] ?? {},
    ).not.toHaveProperty("plan_first");
    const read = interpretConfig({ orchestrator: { plan_first: ["claude"] } });
    expect(read.orchestrator.plan_first).toEqual(["claude"]);
    expect(planFirstProfile(read.orchestrator, "claude")).toBe(true);
    expect(planFirstProfile(read.orchestrator, "codex")).toBe(false);
    expect(configDocument(read)["orchestrator"]).toMatchObject({
      plan_first: ["claude"],
    });
    expect(
      interpretConfig(configDocument(read)).orchestrator.plan_first,
    ).toEqual(["claude"]);
    expect(
      refusalOf({ orchestrator: { plan_first: ["nope-profile"] } }),
    ).toMatchObject({
      code: "invalid_orchestrator",
      path: "orchestrator.plan_first",
    });
    expect(refusalOf({ orchestrator: { plan_first: "claude" } })).toMatchObject(
      { code: "invalid_type", path: "orchestrator.plan_first" },
    );
  });

  it("reads [orchestrator.purposes] (one id or a list), writes it back, and refuses an unknown purpose or profile, or a terminal one", () => {
    const gui = { default_presentation: "gui" };
    const read = interpretConfig({
      agents: gui,
      orchestrator: {
        purposes: { chore: "claude", solver: ["codex", "claude"] },
      },
    });
    expect(read.orchestrator.purposes).toEqual({
      chore: ["claude"],
      solver: ["codex", "claude"],
    });
    expect(read.orchestrator.usage_limit_percent).toBe(90);
    expect(configDocument(read)["orchestrator"]).toMatchObject({
      purposes: { chore: "claude", solver: ["codex", "claude"] },
    });
    expect(interpretConfig(configDocument(read)).orchestrator.purposes).toEqual(
      read.orchestrator.purposes,
    );
    expect(() =>
      interpretConfig({
        agents: gui,
        orchestrator: { purposes: { fast: "claude" } },
      }),
    ).toThrow(/orchestrator\.purposes\.fast/u);
    expect(() =>
      interpretConfig({
        agents: gui,
        orchestrator: { purposes: { solver: ["claude", "nope-profile"] } },
      }),
    ).toThrow(
      /invalid_orchestrator_purpose at orchestrator\.purposes\.solver/u,
    );
    // The orchestrator's side starts GUI agents only.
    expect(() =>
      interpretConfig({
        agents: { default_presentation: "tui" },
        orchestrator: { purposes: { solver: "claude" } },
      }),
    ).toThrow(/invalid_orchestrator_purpose/u);
    expect(() =>
      interpretConfig({
        agents: { default_presentation: "tui" },
        orchestrator: { purposes: { research: "cursor" } },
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
      /retired_key at orchestrator\.presentation: .*常に GUI エージェント/u,
    );
    // `[orchestrator.tiers]` became purposes: refused, no shim.
    expect(() =>
      interpretConfig({
        agents: gui,
        orchestrator: { tiers: { standard: "claude" } },
      }),
    ).toThrow(
      /retired_key at orchestrator\.tiers: .*の内容は別の場所に移りました。用途ごとのプロファイル/u,
    );
    expect(() =>
      interpretConfig({ orchestrator: { tier_limit_percent: 80 } }),
    ).toThrow(
      /retired_key at orchestrator\.tier_limit_percent: .*`\[orchestrator\.purposes\]`/u,
    );
  });

  it("refuses [orchestrator] delivery: every delivery is a fork of the leader", () => {
    for (const delivery of ["fork", "scratch"])
      expect(() => interpretConfig({ orchestrator: { delivery } })).toThrow(
        /retired_key at orchestrator\.delivery: .*リーダーのセッションのフォーク/u,
      );
    expect(
      configDocument(interpretConfig({}))["orchestrator"],
    ).not.toHaveProperty("delivery");
  });

  it("refuses [orchestrator] review: every fork returns its summary to the main leader", () => {
    for (const review of ["on", "off"])
      expect(() => interpretConfig({ orchestrator: { review } })).toThrow(
        /retired_key at orchestrator\.review: .*要約をメインリーダーに返し/u,
      );
  });

  it("refuses the handler purpose: leaders are forks on the leader's model", () => {
    expect(() =>
      interpretConfig({
        agents: { default_presentation: "gui" },
        orchestrator: { purposes: { handler: "claude" } },
      }),
    ).toThrow(
      /retired_key at orchestrator\.purposes\.handler: .*リーダーのフォーク/u,
    );
  });

  it("takes a profile of any kind for gate_checker: it is not a fork", () => {
    expect(
      interpretConfig({
        agents: { default_presentation: "gui" },
        orchestrator: { purposes: { gate_checker: ["codex", "claude"] } },
      }).orchestrator.purposes,
    ).toEqual({ gate_checker: ["codex", "claude"] });
  });

  it("names every purpose with a fixed fallback chain that starts at itself; every chain ends at solver", () => {
    expect([...PURPOSES]).toEqual([
      "quick_text",
      "gate_checker",
      "chore",
      "research",
      "solver",
      "review_light",
      "review_deep",
    ]);
    for (const purpose of PURPOSES) {
      const chain = PURPOSE_FALLBACK[purpose];
      expect(chain[0]).toBe(purpose);
    }
    for (const purpose of PURPOSES)
      expect(PURPOSE_FALLBACK[purpose].at(-1)).toBe("solver");
    expect(PURPOSE_FALLBACK).toEqual({
      quick_text: ["quick_text", "chore", "solver"],
      gate_checker: ["gate_checker", "chore", "solver"],
      chore: ["chore", "solver"],
      research: ["research", "solver"],
      solver: ["solver"],
      review_light: ["review_light", "review_deep", "solver"],
      review_deep: ["review_deep", "solver"],
    });
    expect(DEFAULT_PURPOSE).toBe("solver");
    expect(AGENT_PURPOSES).toEqual(
      expect.arrayContaining(["solver", "review_light", "review_deep"]),
    );
  });

  it("never picks a bare profile for an agent that works: it falls to the next one, then the fallbacks", () => {
    const bare = (profile: string) => profile.endsWith("-bare");
    const purposes = {
      quick_text: ["luna-bare", "haiku"],
      gate_checker: ["haiku-bare"],
      chore: ["sonnet"],
      solver: ["opus"],
    };
    const working = workingPurposes(purposes, bare);
    // A text-only member: the purpose's second, non-bare profile.
    expect(pickPurposeProfile(working, "quick_text")).toEqual({
      kind: "profile",
      profile: "haiku",
      purpose: "quick_text",
    });
    // Every profile of the purpose bare: its fallback's, as if unset.
    expect(pickPurposeProfile(working, "gate_checker")).toMatchObject({
      profile: "sonnet",
      purpose: "chore",
    });
    expect(
      pickPurposeProfile(
        workingPurposes({ quick_text: ["luna-bare"] }, bare),
        "quick_text",
      ),
    ).toEqual({ kind: "unset" });
    expect(purposeProfile(working, "gate_checker")).toBe("sonnet");
    // The quick questions themselves read the purpose as configured.
    expect(
      pickPurposeProfile(purposes, "quick_text", undefined, ["quick_text"]),
    ).toMatchObject({ profile: "luna-bare" });
  });

  it("resolves each purpose to its own list first, then down its fallbacks", () => {
    const own = Object.fromEntries(
      PURPOSES.map((purpose) => [purpose, [`p-${purpose}`]]),
    );
    for (const purpose of PURPOSES)
      expect(pickPurposeProfile(own, purpose)).toEqual({
        kind: "profile",
        profile: `p-${purpose}`,
        purpose,
      });
    // Unset review_light goes to review_deep, then solver.
    expect(
      pickPurposeProfile(
        { review_deep: ["deep"], solver: ["s"] },
        "review_light",
      ),
    ).toMatchObject({ profile: "deep", purpose: "review_deep" });
    expect(pickPurposeProfile({ solver: ["s"] }, "review_light")).toMatchObject(
      { profile: "s", purpose: "solver" },
    );
    expect(pickPurposeProfile({ solver: ["s"] }, "research")).toMatchObject({
      profile: "s",
      purpose: "solver",
    });
    expect(pickPurposeProfile({ solver: ["s"] }, "quick_text")).toMatchObject({
      profile: "s",
      purpose: "solver",
    });
    expect(pickPurposeProfile({ solver: ["s"] }, "gate_checker")).toMatchObject(
      {
        profile: "s",
        purpose: "solver",
      },
    );
    expect(pickPurposeProfile({}, "gate_checker")).toEqual({ kind: "unset" });
    // A fallback's plan comes before the purpose's own paid route.
    expect(
      pickPurposeProfile(
        { review_light: ["claude-api"], review_deep: ["codex"] },
        "review_light",
        (id, pass) =>
          id === "claude-api"
            ? pass === "paid"
              ? { route: "api" }
              : { provider: "claude", why: "weekly 100%" }
            : undefined,
      ),
    ).toMatchObject({ profile: "codex", purpose: "review_deep" });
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
    expect(read.agentProfiles[0]).toMatchObject({
      hidden: true,
      description: "cheap text work",
    });
    expect(
      interpretConfig(configDocument(read)).agentProfiles[0],
    ).toMatchObject({ hidden: true, description: "cheap text work" });
  });

  it("reads bare on a Claude or Codex profile, writes it back, and makes it a GUI profile; refuses it elsewhere", () => {
    const read = interpretConfig({
      agent_profiles: [
        { id: "quick", kind: "claude", display_name: "Quick", bare: true },
        { id: "plain", kind: "codex", display_name: "Plain" },
      ],
    });
    expect(read.agentProfiles[0]).toMatchObject({ bare: true });
    expect(read.agentProfiles[1]).not.toHaveProperty("bare");
    expect(
      interpretConfig(configDocument(read)).agentProfiles[0],
    ).toMatchObject({ bare: true });
    expect(
      profilePresentation(read.agentProfiles[0]!, {
        ...read.agents,
        default_presentation: "tui",
      }),
    ).toBe("gui");
    expect(
      refusalOf({
        agent_profiles: [
          { id: "o", kind: "opencode", display_name: "O", bare: true },
        ],
      }),
    ).toMatchObject({ code: "invalid_profile" });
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
    ).toMatchObject({ code: "invalid_profile" });
  });

  it("picks the first usable profile of a purpose, by the fixed fallbacks", () => {
    const purposes = {
      quick_text: ["luna", "haiku"],
      chore: ["haiku"],
      solver: ["sonnet"],
      research: ["opus"],
    };
    expect(pickPurposeProfile(purposes, "quick_text")).toEqual({
      kind: "profile",
      profile: "luna",
      purpose: "quick_text",
    });
    const limits = new Map<string, Unusable>([
      ["luna", { provider: "codex", why: "primary 95%", until: 2_000 }],
      [
        "haiku",
        { provider: "claude", why: "a usage limit was hit", until: 1_000 },
      ],
    ]);
    expect(
      pickPurposeProfile(purposes, "quick_text", (id) => limits.get(id)),
    ).toEqual({ kind: "profile", profile: "sonnet", purpose: "solver" });
    const none = pickPurposeProfile(purposes, "chore", () => ({
      provider: "claude",
      why: "its CLI is not installed",
    }));
    expect(none.kind).toBe("exhausted");
    expect(
      pickPurposeProfile({ chore: ["haiku"] }, "chore", (id) => limits.get(id)),
    ).toEqual({
      kind: "exhausted",
      skipped: [{ profile: "haiku", unusable: limits.get("haiku") }],
      until: 1_000,
    });
    expect(pickPurposeProfile({}, "solver")).toEqual({ kind: "unset" });
    expect(purposeProfile({ solver: ["sonnet"] }, "research")).toBe("sonnet");
    expect(purposeProfile({ solver: ["sonnet"] }, "quick_text")).toBe("sonnet");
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
      /retired_key at orchestrator\.profile: .*`orchestrator\.model` と `orchestrator\.effort`/u,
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
      presentation: "gui",
    });
    expect(orchestratorLaunchProfile(DEFAULT_ORCHESTRATOR, []).args).toEqual(
      [],
    );
  });

  it("defaults root to ~/orchestrator, and does not write the default back", () => {
    expect(DEFAULT_ORCHESTRATOR.root).toBe("~/orchestrator");
    expect(interpretConfig({}).orchestrator.root).toBe("~/orchestrator");
    expect(
      interpretConfig({ orchestrator: { root: "~/workspace/work/x" } })
        .orchestrator.root,
    ).toBe("~/workspace/work/x");
    expect(configDocument(defaultConfig())["orchestrator"]).toEqual({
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
          `retired_key at orchestrator\\.(github\\.)?${key}: .*Project のワークフローに置き換わりました。.*work = "${work}".*Workflows`,
          "u",
        ),
      );
    expect(() =>
      interpretConfig({ orchestrator: { in_progress_lane: "In Progress" } }),
    ).toThrow(
      /retired_key at orchestrator\.in_progress_lane: .*DevHub はもうカードを動かしません/u,
    );
  });

  it("refuses the removed in_progress_lanes as unknown, saying DevHub no longer moves cards", () => {
    expect(() =>
      interpretConfig({
        orchestrator: {
          github: {
            in_progress_lanes: [{ project: "my-org/7", status: "In Progress" }],
          },
        },
      }),
    ).toThrow(
      /retired_key at orchestrator\.github\.in_progress_lanes: .*DevHub はもうカードを動かさない/u,
    );
  });

  it("refuses the removed saving_interval as unknown, saying it was removed", () => {
    expect(() =>
      interpretConfig({ orchestrator: { saving_interval: "5m" } }),
    ).toThrow(
      /retired_key at orchestrator\.saving_interval: .*保存モードはもう配信を溜めたり/u,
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
    expect(orchestratorProblem(config.orchestrator)).toBeUndefined();
    // And writes them back as tables.
    expect(configDocument(config)["orchestrator"]).toMatchObject({
      events: ["person.*", "!person.new_request", "gate.check"],
      github: { projects: ["my-org/7"], interval: "2m" },
      timers: [{ name: "tick", interval: "5m" }],
    });
    expect(interpretConfig({}).orchestrator.events).toEqual(
      DEFAULT_ORCHESTRATOR_EVENTS,
    );
  });

  it("refuses what does not read, by the key it is about", () => {
    const with_ = (patch: Partial<typeof DEFAULT_ORCHESTRATOR>) =>
      orchestratorProblem({ ...DEFAULT_ORCHESTRATOR, ...patch });
    expect(with_({ events: ["GitHub!"] })).toBe("events");
    expect(
      with_({
        github: {
          ...DEFAULT_ORCHESTRATOR.github,
          projects: ["my-org"],
        },
      }),
    ).toBe("github.projects");
    expect(
      with_({ github: { ...DEFAULT_ORCHESTRATOR.github, interval: "5s" } }),
    ).toBe("github.interval");
    expect(
      with_({
        timers: [
          { name: "tick", interval: "5m" },
          { name: "tick", interval: "1h" },
        ],
      }),
    ).toBe("timers[1].name");
    expect(with_({ timers: [{ name: "t", interval: "5" }] })).toBe(
      "timers[0].interval",
    );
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
    expect(eventAllowed("timer.review_plan", DEFAULT_ORCHESTRATOR_EVENTS)).toBe(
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
      expect(
        orchestratorProblem({ ...DEFAULT_ORCHESTRATOR, max_running: bad }),
      ).toBe("max_running");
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
          path: "orchestrator.events",
          hint: expect.stringContaining(`renamed \`${now}\``),
        },
      );
  });

  it("defaults the events to the 待機中 and 停滞 ones, without 不明; an old unaccounted pattern is valid and matches nothing", () => {
    for (const type of ["escalation.stalled", "waiting.changed"])
      expect(eventAllowed(type, DEFAULT_ORCHESTRATOR_EVENTS)).toBe(true);
    expect(DEFAULT_ORCHESTRATOR_EVENTS).not.toContain("unaccounted");
    expect(DEFAULT_ORCHESTRATOR_EVENTS).not.toContain("escalation.taken");
    expect(eventPatternProblem("unaccounted")).toBe(false);
    expect(
      interpretConfig({
        orchestrator: { events: ["devhub.init", "unaccounted"] },
      }).orchestrator.events,
    ).toEqual(["devhub.init", "unaccounted"]);
  });

  it("filters by the last matching pattern, and always lets init through", () => {
    const patterns = ["task.*", "!task.human_direct", "task.needs_handling"];
    expect(eventAllowed("person.answered", patterns)).toBe(false);
    expect(eventAllowed("task.changed", patterns)).toBe(true);
    expect(eventAllowed("task.human_direct", patterns)).toBe(false);
    expect(eventAllowed("task.needs_handling", patterns)).toBe(true);
    expect(eventAllowed("task.needs_handling", patterns)).toBe(true);
    expect(eventAllowed("plan.behind", patterns)).toBe(false);
    expect(eventAllowed("triage", patterns)).toBe(false);
    expect(eventAllowed("devhub.init", [])).toBe(true);
    expect(eventAllowed("custom.deploy", ["*"])).toBe(true);
    expect(eventPatternProblem("timer.*")).toBe(false);
    expect(eventPatternProblem("!agent.started")).toBe(false);
    expect(eventPatternProblem("a b")).toBe(true);
    // The default is everything: there is no chatter left to filter.
    expect(eventAllowed("usage.threshold", DEFAULT_ORCHESTRATOR_EVENTS)).toBe(
      true,
    );
  });

  it("reads intervals and project references", () => {
    expect(parseInterval("90s")).toBe(90_000);
    expect(parseInterval("1h30m")).toBe(5_400_000);
    expect(parseInterval("5")).toBeUndefined();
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

describe("GitHub polling's health", () => {
  it("is the mode, unless an active one failed or is short of rate limit", () => {
    const now = Date.parse("2026-12-01T10:00:00Z");
    const apis = (remaining: number) => ({
      rest: { rates: [] },
      graphql: {
        lastOkAt: now,
        rates: [
          {
            resource: "graphql",
            limit: 5000,
            remaining,
            used: 5000 - remaining,
            resetAt: now + 3_600_000,
            readAt: now,
          },
        ],
      },
    });
    expect(githubHealth({ state: "idle" })).toEqual({ health: "idle" });
    expect(githubHealth({ state: "active", apis: apis(4000) }, now)).toEqual({
      health: "active",
    });
    expect(githubHealth({ state: "active", problem: "HTTP 502" })).toEqual({
      health: "backing_off",
      why: "HTTP 502",
    });
    expect(githubHealth({ state: "active", apis: apis(50) }, now)).toEqual({
      health: "backing_off",
      why: "rate limit low (50 left)",
    });
    expect(githubHealth({ state: "active", apis: apis(1000) }, now).why).toBe(
      "rate limit at 20%: polling slower",
    );
    // A low reading whose window is over is not believed.
    expect(
      githubHealth({ state: "active", apis: apis(50) }, now + 3_600_000),
    ).toEqual({ health: "active" });
  });

  it("backs off while an API's last requests failed for a rate limit, whatever the headers said", () => {
    const now = Date.parse("2026-12-01T10:00:00Z");
    expect(
      githubHealth(
        {
          state: "active",
          apis: {
            graphql: { rates: [] },
            rest: {
              lastOkAt: now - 10_000,
              lastFailure: {
                at: now - 1_000,
                reason: "GitHub answered 429: Too Many Requests.",
                rateLimited: true,
              },
              rates: [
                {
                  resource: "core",
                  limit: 5000,
                  remaining: 4999,
                  used: 1,
                  resetAt: now + 60_000,
                  readAt: now - 10_000,
                },
              ],
            },
          },
        },
        now,
      ),
    ).toEqual({
      health: "backing_off",
      why: "REST rate limit: GitHub answered 429: Too Many Requests.",
    });
  });

  it("links a board to its page", () => {
    expect(projectUrl("acme/7")).toBe(
      "https://github.com/orgs/acme/projects/7",
    );
    expect(projectUrl("nope")).toBeUndefined();
  });
});

describe("saving_threshold", () => {
  it("defaults to 80 and is not written while it is the default", () => {
    const config = interpretConfig({});
    expect(config.orchestrator.saving_threshold).toBe(80);
    expect(
      (
        configDocument(config)["orchestrator"] as
          | Record<string, unknown>
          | undefined
      )?.["saving_threshold"],
    ).toBeUndefined();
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
    for (const bad of [0, 101, 80.5])
      expect(
        orchestratorProblem({ ...DEFAULT_ORCHESTRATOR, saving_threshold: bad }),
      ).toBe("saving_threshold");
    expect(
      orchestratorProblem({ ...DEFAULT_ORCHESTRATOR, saving_threshold: 100 }),
    ).toBeUndefined();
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
      orchestratorProblem({
        ...DEFAULT_ORCHESTRATOR,
        auto_off: { ...NIGHT, from: "8pm" },
      }),
    ).toBe("auto_off.from");
    expect(
      orchestratorProblem({
        ...DEFAULT_ORCHESTRATOR,
        auto_off: { ...NIGHT, until: "20:00" },
      }),
    ).toBe("auto_off.until");
    const document = configDocument({
      ...defaultConfig(),
      orchestrator: {
        ...DEFAULT_ORCHESTRATOR,
        auto_off: { ...NIGHT, from: "21:00" },
      },
    });
    expect(
      (document["orchestrator"] as Record<string, unknown>)["auto_off"],
    ).toEqual({ enabled: true, from: "21:00" });
  });
});
