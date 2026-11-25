import { describe, expect, it } from "vitest";
import {
  CONFIG_SCHEMA_VERSION,
  configDocument,
  defaultConfig,
  interpretConfig as interpretDocument,
  retiredKeysIn,
} from "./config.js";

const interpretConfig = (document: Record<string, unknown>) =>
  interpretDocument({ version: CONFIG_SCHEMA_VERSION, ...document });
import {
  DEFAULT_ORCHESTRATOR,
  autoOffDue,
  blockingLaneOf,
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
  ORCHESTRATOR_LAUNCH_ID,
  deliveryTier,
  pickTierProfile,
  tierProfile,
  type Unusable,
} from "./orchestratorSettings.js";

describe("[orchestrator] settings", () => {
  it("reads [orchestrator.tiers] (one id or a list), writes it back, and refuses an unknown trait or profile, or a terminal one", () => {
    const gui = { default_presentation: "gui" };
    const read = interpretConfig({
      agents: gui,
      orchestrator: {
        tiers: { light: "claude", standard: ["codex", "claude"] },
      },
    });
    expect(read.orchestrator.tiers).toEqual({
      light: ["claude"],
      standard: ["codex", "claude"],
    });
    expect(read.orchestrator.tier_limit_percent).toBe(90);
    expect(configDocument(read)["orchestrator"]).toMatchObject({
      tiers: { light: "claude", standard: ["codex", "claude"] },
    });
    expect(interpretConfig(configDocument(read)).orchestrator.tiers).toEqual(
      read.orchestrator.tiers,
    );
    expect(() =>
      interpretConfig({
        agents: gui,
        orchestrator: { tiers: { fast: "claude" } },
      }),
    ).toThrow(/orchestrator\.tiers\.fast/u);
    expect(() =>
      interpretConfig({
        agents: gui,
        orchestrator: { tiers: { standard: ["claude", "nope-profile"] } },
      }),
    ).toThrow(/invalid_orchestrator_tier at orchestrator\.tiers\.standard/u);
    // The orchestrator's side starts GUI agents only.
    expect(() =>
      interpretConfig({
        agents: { default_presentation: "tui" },
        orchestrator: { tiers: { standard: "claude" } },
      }),
    ).toThrow(/invalid_orchestrator_tier/u);
    expect(() =>
      interpretConfig({
        agents: gui,
        orchestrator: { tiers: { deep: "cursor" } },
      }),
    ).toThrow(/invalid_orchestrator_tier/u);
    // The old keys are gone, not shimmed.
    expect(() =>
      interpretConfig({ orchestrator: { agent_profile: "claude" } }),
    ).toThrow(/orchestrator\.agent_profile/u);
    expect(() =>
      interpretConfig({ orchestrator: { delivery_models: { "*": "sonnet" } } }),
    ).toThrow(/orchestrator\.delivery_models/u);
    expect(() =>
      interpretConfig({ orchestrator: { presentation: "tui" } }),
    ).toThrow(/retired_orchestrator_presentation/u);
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

  it("picks the first usable profile of a trait, by the fixed fallbacks", () => {
    const tiers = {
      ultralight: ["luna", "haiku"],
      light: ["haiku"],
      standard: ["sonnet"],
      deep: ["opus"],
    };
    expect(pickTierProfile(tiers, "ultralight")).toEqual({
      kind: "profile",
      profile: "luna",
      tier: "ultralight",
    });
    const limits = new Map<string, Unusable>([
      ["luna", { provider: "codex", why: "primary 95%", until: 2_000 }],
      [
        "haiku",
        { provider: "claude", why: "a usage limit was hit", until: 1_000 },
      ],
    ]);
    expect(
      pickTierProfile(tiers, "ultralight", (id) => limits.get(id)),
    ).toEqual({ kind: "profile", profile: "sonnet", tier: "standard" });
    const none = pickTierProfile(tiers, "light", () => ({
      provider: "claude",
      why: "its CLI is not installed",
    }));
    expect(none.kind).toBe("exhausted");
    expect(
      pickTierProfile({ light: ["haiku"] }, "light", (id) => limits.get(id)),
    ).toEqual({
      kind: "exhausted",
      skipped: [{ profile: "haiku", unusable: limits.get("haiku") }],
      until: 1_000,
    });
    expect(pickTierProfile({}, "standard")).toEqual({ kind: "unset" });
    expect(tierProfile({ standard: ["sonnet"] }, "deep")).toBe("sonnet");
    expect(tierProfile({ standard: ["sonnet"] }, "ultralight")).toBe("sonnet");
  });

  it("fixes which trait a delivery runs on: a gate check alone light, anything else standard", () => {
    expect(deliveryTier(["gate.check"])).toBe("light");
    expect(deliveryTier(["gate.check", "gate.check"])).toBe("light");
    expect(deliveryTier(["gate.check", "task.needs_handling"])).toBe(
      "standard",
    );
    expect(deliveryTier(["human.answered"])).toBe("standard");
    expect(deliveryTier(["timer.review_plan"])).toBe("standard");
  });

  it("refuses [orchestrator] profile on load, naming the keys that replaced it", () => {
    expect(() =>
      interpretConfig({ orchestrator: { profile: "claude" } }),
    ).toThrow(/retired_orchestrator_profile at orchestrator\.profile/u);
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

  it("reads the blocking lanes, none by default, writes them back, and matches them by name ignoring case", () => {
    expect(defaultConfig().orchestrator.blocking_lanes).toEqual([]);
    const config = interpretConfig({
      orchestrator: { blocking_lanes: ["Waiting on review", "Blocked"] },
    });
    expect(config.orchestrator.blocking_lanes).toEqual([
      "Waiting on review",
      "Blocked",
    ]);
    expect(orchestratorProblem(config.orchestrator)).toBeUndefined();
    expect(configDocument(config)["orchestrator"]).toMatchObject({
      blocking_lanes: ["Waiting on review", "Blocked"],
    });
    expect(() =>
      interpretConfig({ orchestrator: { blocking_lanes: "Blocked" } }),
    ).toThrow();
    expect(() =>
      interpretConfig({ orchestrator: { blocking_lanes: [1] } }),
    ).toThrow();
    expect(
      orchestratorProblem({ ...DEFAULT_ORCHESTRATOR, blocking_lanes: [" "] }),
    ).toBe("blocking_lanes");
    expect(defaultConfig().orchestrator.in_progress_lane).toBeUndefined();
    const moving = interpretConfig({
      orchestrator: { in_progress_lane: "In Progress" },
    });
    expect(moving.orchestrator.in_progress_lane).toBe("In Progress");
    expect(configDocument(moving)["orchestrator"]).toMatchObject({
      in_progress_lane: "In Progress",
    });
    expect(() =>
      interpretConfig({ orchestrator: { in_progress_lane: 1 } }),
    ).toThrow();
    expect(
      orchestratorProblem({ ...DEFAULT_ORCHESTRATOR, in_progress_lane: " " }),
    ).toBe("in_progress_lane");
    expect(blockingLaneOf([" blocked "], ["Blocked"])).toBe(" blocked ");
    expect(blockingLaneOf(["In Progress"], ["Blocked"])).toBeUndefined();
    expect(blockingLaneOf(["Blocked"], [])).toBeUndefined();
  });

  it("reads the quiet lanes, by name or with the option's id, and writes them back as they were", () => {
    const lanes = [
      { project: "my-org/7", status: "ほぼ完了" },
      { project: "my-org/7", status: "Blocked", option: "f75ad846" },
    ];
    const config = interpretConfig({
      orchestrator: {
        github: { projects: ["my-org/7"], quiet_lanes: lanes },
      },
    });
    expect(config.orchestrator.github.quiet_lanes).toEqual(lanes);
    expect(orchestratorProblem(config.orchestrator)).toBeUndefined();
    expect(configDocument(config)["orchestrator"]).toMatchObject({
      github: { projects: ["my-org/7"], quiet_lanes: lanes },
    });
    // What does not read is refused, by the key it is about.
    expect(() =>
      interpretConfig({
        orchestrator: { github: { quiet_lanes: [{ project: "my-org/7" }] } },
      }),
    ).toThrow();
    expect(() =>
      interpretConfig({
        orchestrator: {
          github: { quiet_lanes: [{ project: "a/1", status: "x", lane: "y" }] },
        },
      }),
    ).toThrow();
    expect(
      orchestratorProblem({
        ...DEFAULT_ORCHESTRATOR,
        github: {
          ...DEFAULT_ORCHESTRATOR.github,
          quiet_lanes: [{ project: "no-number", status: "x" }],
        },
      }),
    ).toBe("github.quiet_lanes[0]");
  });

  it("reads events, [orchestrator.github] and [[orchestrator.timers]]", () => {
    const config = interpretConfig({
      orchestrator: {
        events: ["human.*", "!human.new_request", "task.needs_handling"],
        github: { projects: ["my-org/7"], interval: "2m" },
        timers: [{ name: "tick", interval: "5m" }],
      },
    });
    expect(config.orchestrator.events).toEqual([
      "human.*",
      "!human.new_request",
      "task.needs_handling",
    ]);
    expect(config.orchestrator.github).toEqual({
      projects: ["my-org/7"],
      interval: "2m",
      quiet_lanes: [],
    });
    expect(config.orchestrator.timers).toEqual([
      { name: "tick", interval: "5m" },
    ]);
    expect(orchestratorProblem(config.orchestrator)).toBeUndefined();
    // And writes them back as tables.
    expect(configDocument(config)["orchestrator"]).toMatchObject({
      events: ["human.*", "!human.new_request", "task.needs_handling"],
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
        github: { projects: ["my-org"], interval: "90s", quiet_lanes: [] },
      }),
    ).toBe("github.projects");
    expect(
      with_({ github: { projects: [], interval: "5s", quiet_lanes: [] } }),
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

  it("loads a retired usage_thresholds and the retired types of the events redesign, leaves them out, and says so", () => {
    const document = {
      orchestrator: {
        usage_thresholds: [80, 95],
        events: [
          "*",
          "!usage.threshold",
          "task.runnable",
          "!task.obsolete",
          "plan.unplaced",
          "plan.scope_conflict",
          "!escalation.stale",
          "task.needs_handling",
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
        ],
      },
    };
    const read = interpretConfig(document).orchestrator;
    expect(read).not.toHaveProperty("usage_thresholds");
    expect(read.events).toEqual(["*", "task.needs_handling"]);
    expect(retiredKeysIn(document).map((one) => one.key)).toEqual([
      "orchestrator.usage_thresholds",
      'orchestrator.events "!usage.threshold"',
      'orchestrator.events "task.runnable"',
      'orchestrator.events "!task.obsolete"',
      'orchestrator.events "plan.unplaced"',
      'orchestrator.events "plan.scope_conflict"',
      'orchestrator.events "!escalation.stale"',
      'orchestrator.events "escalation.withdrawn"',
      'orchestrator.events "!task.idle"',
      'orchestrator.events "init"',
      'orchestrator.events "plan.review"',
      'orchestrator.events "escalation_answered"',
      'orchestrator.events "request"',
      'orchestrator.events "agent_managed"',
      'orchestrator.events "agent_unmanaged"',
      'orchestrator.events "task.maybe_done"',
      'orchestrator.events "gate.stalled"',
      'orchestrator.events "task.human_direct"',
    ]);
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

  it("loads a retired delivery_interval, leaves it out, and says so: saving delivers as full", () => {
    const document = { orchestrator: { delivery_interval: "1m" } };
    expect(interpretConfig(document).orchestrator).not.toHaveProperty(
      "delivery_interval",
    );
    expect(retiredKeysIn(document).map((one) => one.key)).toContain(
      "orchestrator.delivery_interval",
    );
  });

  it("loads a retired state_resend, leaves it out, and says so: nothing is re-sent on a clock", () => {
    const document = { orchestrator: { state_resend: "1h" } };
    expect(() => interpretConfig(document)).not.toThrow();
    expect(retiredKeysIn(document).map((one) => one.key)).toContain(
      "orchestrator.state_resend",
    );
  });

  it("loads a retired review_interval, needs_action_reminder, triage, needs_action, escalation_withdrawn and task.integration, leaves them out, and says so", () => {
    const document = {
      orchestrator: {
        needs_action_reminder: "6h",
        review_interval: "30m",
        events: [
          "*",
          "!needs_action",
          "escalation_withdrawn",
          "!task.integration",
          "!triage",
          "task.needs_handling",
          "agent.*",
          "gate.check",
        ],
      },
    };
    const read = interpretConfig(document).orchestrator;
    // The family agent.* has a member again (agent.untasked): kept.
    expect(read.events).toEqual([
      "*",
      "task.needs_handling",
      "agent.*",
      "gate.check",
    ]);
    expect(read).not.toHaveProperty("needs_action_reminder");
    expect(read).not.toHaveProperty("review_interval");
    expect(retiredKeysIn(document).map((one) => one.key)).toEqual([
      "orchestrator.needs_action_reminder",
      "orchestrator.review_interval",
      'orchestrator.events "!needs_action"',
      'orchestrator.events "escalation_withdrawn"',
      'orchestrator.events "!task.integration"',
      'orchestrator.events "!triage"',
    ]);
  });

  it("loads a retired wait_reminder_interval, reminder_interval and retired event patterns, leaves them out, and says so", () => {
    const document = {
      orchestrator: {
        wait_reminder_interval: "30m",
        reminder_interval: "1h",
        events: [
          "*",
          "!agent.turn_ended",
          "github.lane_changed",
          "!github.reply",
          "timer.*",
        ],
      },
    };
    expect(interpretConfig(document).orchestrator.events).toEqual([
      "*",
      "timer.*",
    ]);
    expect(interpretConfig(document).orchestrator).not.toHaveProperty(
      "reminder_interval",
    );
    expect(retiredKeysIn(document).map((one) => one.key)).toEqual([
      "orchestrator.wait_reminder_interval",
      "orchestrator.reminder_interval",
      'orchestrator.events "!agent.turn_ended"',
      'orchestrator.events "github.lane_changed"',
      'orchestrator.events "!github.reply"',
    ]);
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
    expect(eventAllowed("human.answered", patterns)).toBe(false);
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
    expect(githubHealth({ state: "idle" })).toEqual({ health: "idle" });
    expect(githubHealth({ state: "suspended", problem: "x" })).toEqual({
      health: "suspended",
    });
    expect(
      githubHealth({
        state: "active",
        rateLimit: { remaining: 4000, limit: 5000 },
      }),
    ).toEqual({ health: "active" });
    expect(githubHealth({ state: "active", problem: "HTTP 502" })).toEqual({
      health: "backing_off",
      why: "HTTP 502",
    });
    expect(
      githubHealth({
        state: "active",
        rateLimit: { remaining: 50, limit: 5000 },
      }),
    ).toEqual({ health: "backing_off", why: "rate limit low (50 left)" });
    expect(
      githubHealth({
        state: "active",
        rateLimit: { remaining: 1000, limit: 5000 },
      }).why,
    ).toBe("rate limit at 20%: polling slower");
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
    expect(retiredKeysIn({ orchestrator: { saving_threshold: 90 } })).toEqual(
      [],
    );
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

  it("is nothing when disabled, and on by default", () => {
    expect(DEFAULT_ORCHESTRATOR.auto_off).toEqual(NIGHT);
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
    ).toEqual({ from: "21:00" });
  });
});
