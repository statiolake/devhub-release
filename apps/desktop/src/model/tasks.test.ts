import { describe, expect, it } from "vitest";
import {
  migrateTasksV3,
  migrateTasksV4,
  migrateTasksV5,
} from "./taskMigration.js";
import { createEscalation } from "./escalations.js";
import {
  bindAgent,
  completeTask,
  createTask,
  editTask,
  holderOf,
  presenceOf,
  type PresenceAgent,
  checkIssueUrl,
  linkPull,
  syncPulls,
  markWorked,
  observedAgent,
  withSessionGone,
  withFolderGone,
  primaryOf,
  choosePrimary,
  succeedAgent,
  withoutSuperseded,
  TASK_AGENTS_MAX,
  checkEstimate,
  checkScopes,
  parseTaskId,
  tasksFromJson,
  unbindAgent,
  TASKS_FILE_VERSION,
  type Task,
} from "./tasks.js";

const ISSUE = "https://github.com/acme/app/issues/128";

function made(patch: Partial<Parameters<typeof createTask>[1]> = {}): Task {
  return createTask(1, { title: "ログイン修正", ...patch }, 100);
}

describe("a task's loop fields", () => {
  it("are kept through the file, dropped when it is done, and the retired run queue's fields are dropped on load; the nag is not read back (a restart resets it)", () => {
    const task = {
      ...made(),
      instruction: [{ from: "person", text: "先に README", at: 101 }],
      escalationAnswers: [
        {
          escalation: 3,
          at: 102,
          title: "どちらで",
          contact: "w1",
          answers: [{ text: "A で", option: "A", pictures: ["/p/1.png"] }],
          others: [{ id: 5, taskId: 2, title: "別の" }],
          othersFollow: true,
        },
        {
          escalation: 4,
          at: 103,
          title: "進めてよいか",
          answers: [],
          accepted: { recommendation: "マージする" },
          premiseMoved: ["%1 moved"],
        },
      ],
      nag: { count: 1, fingerprint: "f", at: 105 },
      cleanupHold: {
        what: "完了",
        why: "マスターの「完了」",
        leftovers: ["/w/x: ?? notes.md"],
        at: 106,
        keepWorktrees: true,
      },
      // Retired: a start held for a slot, and the old reminder's record.
      queuedStart: { at: 1, verb: "agent-new", command: { verb: "agent-new" } },
      lastNeedsHandling: { fingerprint: "x", workedAt: 1 },
    };
    const [read] = tasksFromJson({
      version: TASKS_FILE_VERSION,
      tasks: [task],
      escalations: [],
    }).tasks;
    expect(read).toMatchObject({
      instruction: task.instruction,
      escalationAnswers: task.escalationAnswers,
      cleanupHold: task.cleanupHold,
    });
    expect(read).not.toHaveProperty("nag");
    expect(read).not.toHaveProperty("queuedStart");
    expect(read).not.toHaveProperty("lastNeedsHandling");
    const done = completeTask(read!, "済み", 130);
    for (const key of ["instruction", "escalationAnswers", "cleanupHold"])
      expect(done).not.toHaveProperty(key);
  });
});

describe("the person's answers waiting for the leader (version 3 to 4 to 6)", () => {
  it("makes a task's one answer the first of its list, once, kept as facts", () => {
    // As version 3 kept it: the event made at the answer, of the type the
    // person's answers had before they were `person.*`.
    const answer = {
      escalation: 3,
      at: 102,
      event: {
        type: "human.answered",
        task: { id: 1, title: "ログイン修正" },
        escalationId: 3,
        title: "どちらで",
        agents: [{ id: "w1", name: "W" }],
        contact: "w1",
        answers: [{ text: "A で" }],
        accepted: { recommendation: "A", executed: "merged" },
      },
    };
    const migrated = migrateTasksV3({
      version: 3,
      tasks: [
        { ...made(), escalationAnswer: answer },
        createTask(2, { title: "別" }, 100),
      ],
      escalations: [],
    });
    const [one, two] = migrateTasksV5(migrateTasksV4(migrated, 0), 0).file
      .tasks;
    expect(one!.escalationAnswers).toEqual([
      {
        escalation: 3,
        at: 102,
        title: "どちらで",
        contact: "w1",
        answers: [{ text: "A で" }],
        accepted: { recommendation: "A" },
      },
    ]);
    expect(one).not.toHaveProperty("escalationAnswer");
    expect(two).not.toHaveProperty("escalationAnswers");
    // Version 4 reads only the list: a single answer there is not one.
    expect(
      tasksFromJson({
        version: TASKS_FILE_VERSION,
        tasks: [{ ...made(), escalationAnswer: answer }],
        escalations: [],
      }).tasks[0],
    ).not.toHaveProperty("escalationAnswers");
  });
});

describe("the person's direct talk, on the agent", () => {
  const raw = (rule: string, closed = false) => ({
    id: 4,
    taskId: 1,
    title: "マスターが手動で対応中",
    question: { markdown: "直接会話", at: 50 },
    links: [],
    createdAt: 50,
    byDevhub: true,
    rule,
    ...(closed ? { withdrawn: { at: 60 } } : {}),
  });
  const file = (escalation: unknown) => ({
    version: TASKS_FILE_VERSION,
    tasks: [bindAgent(made(), { agentId: "w1", name: "W" }, 10, "primary")],
    escalations: [escalation],
  });

  /** `stored` as version 5 kept it, converted to version 6 (`migrateTasksV5`). */
  const v6 = (stored: Record<string, unknown>) =>
    migrateTasksV5(
      JSON.parse(JSON.stringify({ ...stored, version: 5 })) as Record<
        string,
        unknown
      >,
      0,
    ).file;

  it("migrates an open direct-mode escalation once (version 5 to 6): the agent's directTalk, no escalation", () => {
    const read = v6(file(raw("direct-mode agent=w1")));
    expect(read.escalations).toEqual([]);
    expect(read.tasks[0]!.agents[0]!.directTalk).toBe(50);
    // Version 7 reads no such escalation: refused, never taken for one.
    expect(() => tasksFromJson(file(raw("direct-mode agent=w1")))).toThrow(
      /has `rule`, which no escalation of this version has/u,
    );
    // A closed one leaves nothing behind.
    const closed = v6(file(raw("direct-mode agent=w1", true)));
    expect(closed.escalations).toEqual([]);
    expect(closed.tasks[0]!.agents[0]).not.toHaveProperty("directTalk");
    // And it is kept on the agent through the file.
    expect(tasksFromJson(JSON.parse(JSON.stringify(read)))).toEqual(read);
  });

  it("makes byDevhub and its rule its row of the ledger, once (version 3 to 4): DevHub raises no escalation", () => {
    const migrated = (escalation: unknown) =>
      migrateTasksV3({ ...file(escalation), version: 3 });
    const rows = (rule: string) => migrated(raw(rule))["standings"];
    expect(rows("permission agent=w1 request=r9")).toEqual([
      expect.objectContaining({
        subject: "task 1",
        kind: "permission",
        marks: "agent=w1 request=r9",
        board: 4,
      }),
    ]);
    expect(rows("question agent=w1 request=q1")).toEqual([
      expect.objectContaining({
        subject: "task 1",
        kind: "question",
        marks: "member_question agent=w1 request=q1",
        board: 4,
      }),
    ]);
    expect(rows("devhub-bug card-read x %1")).toEqual([
      expect.objectContaining({
        kind: "devhub_bug",
        marks: "card-read x %1",
        board: 4,
      }),
    ]);
    // No usable profile is the fork pool's to say, a row of the ledger
    // while it holds: an old one is dropped. The leader's rule kinds are
    // notices now (a leader turn, never an escalation): dropped too.
    for (const rule of [
      "purposes-exhausted",
      "stalled %1",
      "task-needs-handling %1",
      "unmanage agent=w1",
      "",
    ]) {
      expect(migrated(raw(rule))["escalations"]).toEqual([]);
      expect(rows(rule)).toBeUndefined();
    }
    expect(rows("mystery %1")).toEqual([
      expect.objectContaining({
        kind: "devhub_bug",
        marks: "unknown-rule mystery %1",
      }),
    ]);
    // A closed one of DevHub's leaves nothing.
    expect(migrated(raw("devhub-bug card-read x %1", true))).not.toHaveProperty(
      "standings",
    );
    // The person's direct talk is version 5 to 6's (`directTalk`), untouched.
    expect(
      migrateTasksV5(
        migrateTasksV4(migrated(raw("direct-mode agent=w1")), 0),
        0,
      ).file.tasks[0]!.agents[0]!.directTalk,
    ).toBe(50);
    // A member's report, and the leader's DevHub request.
    const { byDevhub: _b, rule: _r, ...report } = raw("x");
    void _b;
    void _r;
    expect(v6(file(report)).escalations[0]!.origin).toBe("member");
    // The leader's DevHub request was a devhub_bug escalation: version 8 to
    // 9 makes it a trouble the leader raised, holding its task.
    const request = v6(file({ ...report, class: "devhub_request" }));
    expect(request.escalations).toEqual([]);
    expect(request.troubles).toEqual([
      expect.objectContaining({ origin: "agent", blocking: true }),
    ]);
    // One from before its class: its title says it.
    expect(
      v6(file({ ...report, title: "DevHub への要望: 何か" })).troubles,
    ).toEqual([
      expect.objectContaining({
        origin: "agent",
        title: "DevHub への要望: 何か",
      }),
    ]);
  });
});

describe("a task's record", () => {
  it("counts what a decision rests on (rev): title, scope, estimate, pull requests, completion", () => {
    const task = made();
    expect(task.rev).toBe(1);
    expect(editTask(task, { title: "ログイン修正" }, 2).rev).toBe(1);
    expect(editTask(task, { title: "別" }, 2).rev).toBe(2);
    expect(editTask(task, { scope: ["docs/"] }, 2)).toMatchObject({
      rev: 2,
      scope: ["docs"],
    });
    expect(editTask(task, { estimate: "L" }, 2).rev).toBe(2);
    expect(
      syncPulls(
        made({ issue: ISSUE }),
        ["https://github.com/acme/app/pull/1"],
        2,
      ).rev,
    ).toBe(2);
    expect(completeTask(task, undefined, 2).rev).toBe(2);
    expect(() => checkEstimate("XL")).toThrow(
      /--estimate には S、M、L を渡してください/u,
    );
    expect(checkScopes(["./a//b/", "a/b", "c"])).toEqual(["a/b", "c"]);
  });
});

describe("what a task holds", () => {
  it("its Issue, given when it is made, only a GitHub Issue's URL", () => {
    expect(made({ issue: `${ISSUE}#issuecomment-1` })).toMatchObject({
      issue: ISSUE,
      pulls: [],
    });
    expect(made()).not.toHaveProperty("issue");
    expect(() => made({ issue: "https://github.com/acme/app/pull/1" })).toThrow(
      /は pull request で、Issue ではありません。タスクは Issue のために作り/u,
    );
    expect(() => made({ issue: "https://example.com/x" })).toThrow(
      /は GitHub の Issue の URL ではありません/u,
    );
    expect(checkIssueUrl(`${ISSUE}/`)).toBe(ISSUE);
  });

  it("its pull requests only under its Issue, any number of them", () => {
    const PR1 = "https://github.com/acme/app/pull/1";
    const PR2 = "https://github.com/acme/app/pull/2";
    expect(() => linkPull(made(), PR1, 110)).toThrow(/には Issue がない/u);
    const linked = linkPull(made({ issue: ISSUE }), PR1, 110);
    expect(linkPull(linked, PR2, 120).pulls).toEqual([PR1, PR2]);
    // The same one again changes nothing.
    expect(linkPull(linked, `${PR1}/files`, 130)).toBe(linked);
  });

  it("a title: edited", () => {
    const edited = editTask(made(), { title: "新題" }, 110);
    expect(edited).toMatchObject({ title: "新題" });
    expect(() => editTask(made(), {}, 1)).toThrow(
      /task edit には --title、--estimate、--scope のどれか/u,
    );
  });

  it("binds agents, keeps a stopped one's sessions, and lets a resumed one take its place", () => {
    const bound = bindAgent(
      made(),
      { agentId: "a1", name: "fix" },
      110,
      "primary",
    );
    const live = {
      agentId: "a1",
      name: "fix",
      named: false,
      profileId: "claude",
      kind: "claude",
      presentation: "gui" as const,
      machine: "local",
      folder: "/w",
      session: "s1",
    };
    const seen = observedAgent(bound.agents[0]!, live, 120);
    expect(seen).toMatchObject({ sessions: ["s1"], seenAt: 120 });
    // Nothing moved within the hour: the same entry.
    expect(observedAgent(seen, live, 130)).toBe(seen);
    const stopped = observedAgent(seen, undefined, 140);
    expect(stopped.stoppedAt).toBe(140);
    // Its CLI no longer keeps the session: on the record, for that session.
    const task = { ...bound, agents: [stopped] };
    expect(withSessionGone(task, "a1", "s0")).toBe(task);
    const gone = withSessionGone(task, "a1", "s1");
    expect(gone.agents[0]!.sessionGone).toBe("s1");
    expect(withSessionGone(gone, "a1", "s1")).toBe(gone);
    // Its folder found a file: on the record, for that folder only; a
    // folder found to serve drops it.
    const file = { kind: "folder_file", folder: "/w" } as const;
    expect(withFolderGone(task, "a1", "/elsewhere", file)).toBe(task);
    const found = withFolderGone(task, "a1", "/w/", file);
    expect(found.agents[0]!.folderGone).toEqual(file);
    expect(withFolderGone(found, "a1", "/w", file)).toBe(found);
    expect(
      withFolderGone(found, "a1", "/w", undefined).agents[0]!.folderGone,
    ).toBeUndefined();
    expect(withFolderGone(task, "a1", "/w", undefined)).toBe(task);
    const resumed = observedAgent(stopped, { ...live, agentId: "a2" }, 150);
    expect(resumed).toMatchObject({ agentId: "a2", sessions: ["s1"] });
    expect(resumed.stoppedAt).toBeUndefined();
    expect(
      observedAgent(gone.agents[0]!, { ...live, agentId: "a2" }, 150)
        .sessionGone,
    ).toBeUndefined();
    expect(
      observedAgent(found.agents[0]!, { ...live, agentId: "a2" }, 150)
        .folderGone,
    ).toBeUndefined();
    // What its session says it runs on follows the session, and is kept
    // when it stops and while a resumed session has not said yet (#258).
    const runs = { model: "Opus 4.5", effort: "high" };
    const running = observedAgent(seen, { ...live, runs }, 131);
    expect(running.runs).toEqual(runs);
    expect(observedAgent(running, undefined, 141).runs).toEqual(runs);
    expect(observedAgent(running, live, 142).runs).toEqual(runs);
    expect(
      observedAgent(running, { ...live, runs: { model: "Sonnet 4.5" } }, 143)
        .runs,
    ).toEqual({ model: "Sonnet 4.5" });
    expect(unbindAgent(bound, "a1", 160).agents).toEqual([]);
    expect(() => unbindAgent(bound, "zz", 160)).toThrow(
      /エージェント zz は %1 に付いていません/u,
    );
  });

  it("round-trips through the file, an escalation about a task gone included (it is beside the tasks)", () => {
    const task = editTask(
      syncPulls(
        bindAgent(
          made({ issue: ISSUE }),
          { agentId: "a1", name: "x" },
          1,
          "primary",
        ),
        ["https://github.com/acme/app/pull/3"],
        2,
      ),
      { title: "m" },
      3,
    );
    const question = createEscalation(
      2,
      {
        taskId: 1,
        title: "q",
        markdown: "b",
        recommendation: { text: "r", reversible: true },
        agentId: "a1",
        origin: "member",
        kind: "question",
      },
      4,
    );
    const file = {
      version: TASKS_FILE_VERSION,
      nextTask: 2,
      nextEscalation: 3,
      tasks: [
        {
          ...task,
          // What its folder was found to be is kept on its record.
          agents: task.agents.map((agent) => ({
            ...agent,
            folder: "/w_1",
            folderGone: {
              kind: "clone_unknown" as const,
              folder: "/w_1",
              clones: ["/a/w", "/b/w"],
            },
          })),
          deadline: { at: 900, setAt: 5, weight0: 7_200_000 },
          priority: 2.5,
        },
      ],
      escalations: [question],
      gates: [
        {
          id: 1,
          conditions: [{ kind: "time" as const, at: 500 }],
          by: { kind: "clock" as const },
          createdAt: 5,
        },
      ],
      nextGate: 2,
      edges: [{ from: "g1" as const, to: "t1" as const }],
    };
    expect(tasksFromJson(JSON.parse(JSON.stringify(file)))).toEqual(file);
    // A question kept from before the contact agent: the task's latest,
    // once (version 5 to 6). Version 6 reads one with none as it is.
    const { agentId: _agentId, ...older } = question;
    expect(
      migrateTasksV5(
        JSON.parse(
          JSON.stringify({ ...file, version: 5, escalations: [older] }),
        ) as Record<string, unknown>,
        0,
      ).file.escalations[0]?.agentId,
    ).toBe("a1");
    expect(
      tasksFromJson({ ...file, escalations: [older] }).escalations[0],
    ).not.toHaveProperty("agentId");
    // The last review's time is kept; one that is not a time is left out.
    expect(tasksFromJson({ ...file, reviewedAt: 42 })).toEqual({
      ...file,
      reviewedAt: 42,
    });
    expect(tasksFromJson({ ...file, reviewedAt: "soon" })).toEqual(file);
    // The obsolete notices told are gone: an old file's are left out.
    expect(
      tasksFromJson({ ...file, obsoleteTold: { "1": ["https://x/1 closed"] } }),
    ).toEqual(file);
    // A task stored with the word priority it once had gets a number,
    // once (version 5 to 6); version 6 reads none from a word.
    const worded = {
      ...file,
      tasks: [{ ...file.tasks[0], priority: "high", priorityNote: "本番" }],
    };
    expect(
      migrateTasksV5(
        JSON.parse(JSON.stringify({ ...worded, version: 5 })) as Record<
          string,
          unknown
        >,
        0,
      ).file,
    ).toEqual({ ...file, tasks: [{ ...file.tasks[0], priority: 1 }] });
    expect(tasksFromJson(worded).tasks[0]).not.toHaveProperty("priority");
    expect(
      tasksFromJson({ ...file, escalations: [{ ...question, taskId: 9 }] })
        .escalations,
    ).toMatchObject([{ taskId: 9 }]);
    expect(() =>
      tasksFromJson({ ...file, version: TASKS_FILE_VERSION + 1 }),
    ).toThrow(
      `version ${String(TASKS_FILE_VERSION + 1)}, and this DevHub reads ${String(TASKS_FILE_VERSION)}`,
    );
    // A trouble whose handling does not read is refused, never read as
    // open (it would hold its task again) nor its words for the leader
    // kept (that way is gone: `readTasksFile` drops them, said).
    const report = {
      id: 1,
      taskId: 1,
      blocking: true,
      origin: "agent",
      title: "t",
      markdown: "m",
      at: 1,
    };
    expect(
      tasksFromJson({
        ...file,
        troubles: [{ ...report, handled: { at: 2, how: "retry" } }],
      }).troubles,
    ).toMatchObject([{ handled: { how: "retry" } }]);
    for (const bad of [
      { ...report, handled: { at: 2, how: "words" } },
      { ...report, answer: { markdown: "x", at: 2 } },
    ])
      expect(() => tasksFromJson({ ...file, troubles: [bad] })).toThrow(
        /trouble 1 of the tasks file does not read/u,
      );
  });

  it("reads #12, 12, T12 and %12 as ids", () => {
    for (const text of ["#12", "12", "T12", "%12"])
      expect(parseTaskId(text)).toBe(12);
    expect(parseTaskId("!12")).toBeUndefined();
  });
});

describe("the task's primary member (primaryOf)", () => {
  /** Task 1 with agents a (primary), b and c (secondary) bound in that order. */
  function withAgents(worked: Record<string, number> = {}): Task {
    let task = made();
    for (const [index, id] of ["a", "b", "c"].entries())
      task = bindAgent(
        task,
        { agentId: id, name: `agent ${id}` },
        110 + index,
        index === 0 ? "primary" : "secondary",
      );
    for (const [id, at] of Object.entries(worked))
      task = markWorked(task, id, at);
    return task;
  }

  it("is the agent bound --primary, whoever worked last or was bound last", () => {
    const task = withAgents({ a: 100, b: 900, c: 300 });
    expect(task.primary).toBe("a");
    const pick = primaryOf(task)!;
    expect(pick.agent.agentId).toBe("a");
    expect(pick.others.map((one) => one.agentId)).toEqual(["c", "b"]);
    // Bound again as secondary: the primary is unchanged.
    const again = bindAgent(
      task,
      { agentId: "b", name: "agent b" },
      200,
      "secondary",
    );
    expect(primaryOf(again)!.agent.agentId).toBe("a");
  });

  it("is none when none is recorded, and none when `among` does not allow it", () => {
    const task = bindAgent(
      made(),
      { agentId: "a", name: "agent a" },
      110,
      "secondary",
    );
    expect(task.primary).toBeUndefined();
    expect(primaryOf(task)).toBeUndefined();
    const primary = withAgents();
    expect(primaryOf(primary, (one) => one.agentId !== "a")).toBeUndefined();
    expect(primaryOf(made())).toBeUndefined();
  });

  it("moves with --primary: the one before stays, secondary", () => {
    const task = bindAgent(
      withAgents(),
      { agentId: "d", name: "agent d" },
      200,
      "primary",
    );
    expect(task.primary).toBe("d");
    expect(task.agents.map((one) => one.agentId)).toEqual(["a", "b", "c", "d"]);
  });

  it("is chosen among the task's agents (task primary), refused for another", () => {
    const task = withAgents();
    expect(choosePrimary(task, "c", 300).primary).toBe("c");
    expect(choosePrimary(task, "a", 300)).toBe(task);
    expect(() => choosePrimary(task, "zz", 300)).toThrow(
      /エージェント zz は %1 に付いていません/u,
    );
  });

  it("goes with its agent when it is unbound: the task has none, never another", () => {
    const task = unbindAgent(withAgents(), "a", 300);
    expect(task.primary).toBeUndefined();
    expect(unbindAgent(withAgents(), "b", 300).primary).toBe("a");
  });

  it("is never the one dropped past TASK_AGENTS_MAX", () => {
    let task = bindAgent(made(), { agentId: "p", name: "p" }, 100, "primary");
    for (let at = 0; at < TASK_AGENTS_MAX + 2; at += 1)
      task = bindAgent(
        task,
        { agentId: `s${String(at)}`, name: "s" },
        101 + at,
        "secondary",
      );
    expect(task.agents).toHaveLength(TASK_AGENTS_MAX);
    expect(task.agents.some((one) => one.agentId === "p")).toBe(true);
    expect(primaryOf(task)!.agent.agentId).toBe("p");
  });

  it("follows its conversation: a resume under a new id takes the entry's place (succeedAgent)", () => {
    const task = withAgents();
    const stopped = {
      ...task,
      agents: task.agents.map((one) =>
        one.agentId === "a"
          ? { ...one, sessions: ["s1"], stoppedAt: 150 }
          : one,
      ),
    };
    const next = succeedAgent(
      stopped,
      "a",
      { agentId: "a2", name: "agent a" },
      200,
    );
    expect(next.primary).toBe("a2");
    expect(next.agents.map((one) => one.agentId)).toEqual(["b", "c", "a2"]);
    const entry = next.agents.at(-1)!;
    expect(entry.sessions).toEqual(["s1"]);
    expect(entry.stoppedAt).toBeUndefined();
    // A secondary keeps its role too.
    expect(
      succeedAgent(stopped, "b", { agentId: "b2", name: "b" }, 200).primary,
    ).toBe("a");
  });

  it("drops an entry provably superseded — stopped, its conversation gone on with by a later one — its role going along", () => {
    const task = {
      ...withAgents(),
      agents: [
        {
          agentId: "a",
          name: "a",
          sessions: ["s1"],
          boundAt: 100,
          stoppedAt: 150,
        },
        {
          agentId: "b",
          name: "b",
          sessions: ["s9"],
          boundAt: 110,
          stoppedAt: 150,
        },
        { agentId: "a2", name: "a", sessions: ["s1"], boundAt: 160 },
      ],
      primary: "a",
    } as Task;
    const next = withoutSuperseded(task);
    expect(next.agents.map((one) => one.agentId)).toEqual(["b", "a2"]);
    expect(next.primary).toBe("a2");
    // Nothing provable: the same task.
    const kept = { ...task, agents: task.agents.slice(0, 2) } as Task;
    expect(withoutSuperseded(kept)).toBe(kept);
  });

  it("keeps workedAt through an observation, and reads it back", () => {
    const task = markWorked(withAgents(), "b", 700);
    expect(markWorked(task, "zz", 800)).toBe(task);
    const entry = task.agents.find((one) => one.agentId === "b")!;
    const seen = observedAgent(
      entry,
      {
        agentId: "b",
        name: "agent b",
        named: false,
        profileId: "p",
        kind: "claude",
        presentation: "gui",
        machine: "local",
        folder: "/w",
      },
      900,
    );
    expect(seen.workedAt).toBe(700);
    const file = tasksFromJson(
      JSON.parse(
        JSON.stringify({
          version: TASKS_FILE_VERSION,
          nextTask: 2,
          nextEscalation: 1,
          tasks: [task],
          escalations: [],
          gates: [],
          nextGate: 1,
          edges: [],
        }),
      ),
    );
    expect(
      file.tasks[0]!.agents.find((one) => one.agentId === "b")!.workedAt,
    ).toBe(700);
  });
});

describe("a met gate (withGateMet)", () => {
  it("is deleted once (version 5 to 6) when a file kept it met, its record moved to the tasks after it", () => {
    const task = (id: number) => ({
      ...createTask(id, { title: `t${String(id)}` }, 100),
    });
    const { file } = migrateTasksV5(
      JSON.parse(
        JSON.stringify({
          version: 5,
          nextTask: 3,
          nextEscalation: 1,
          tasks: [task(1), task(2)],
          escalations: [],
          gates: [
            {
              id: 5,
              conditions: [{ kind: "external", what: "Bob の承認" }],
              by: { kind: "party", name: "human: Bob" },
              createdAt: 100,
              satisfied: { at: 300, how: "passed by the orchestrator" },
            },
            {
              id: 6,
              conditions: [{ kind: "external", what: "まだ" }],
              by: { kind: "party", name: "human: Bob" },
              createdAt: 100,
            },
          ],
          nextGate: 7,
          edges: [
            { from: "t1", to: "g5" },
            { from: "g5", to: "t2" },
            { from: "g6", to: "t2" },
          ],
        }),
      ) as Record<string, unknown>,
      0,
    );
    expect(file.gates.map((one) => one.id)).toEqual([6]);
    expect(file.edges).toEqual([{ from: "g6", to: "t2" }]);
    expect(file.emptiedGates).toEqual([
      {
        gate: 5,
        words: "「Bob の承認」",
        how: "passed by the orchestrator",
        at: 300,
      },
    ]);
    // A record moved: nothing counted as changed on load.
    expect(file.tasks[1]!.rev).toBe(1);
    expect(file.tasks[1]!.updatedAt).toBe(100);
  });
});

describe("presence: where a task's agent record stands now, off the roster alone", () => {
  const record = { agentId: "a", sessions: ["s1", "s2"] };
  const gui = (id: string, more: object = {}) => ({
    id,
    presentation: "gui" as const,
    managed: true,
    kind: "claude",
    ...more,
  });
  it.each([
    ["no agent open", [], "closed"],
    [
      "the agent it names, managed, followed kind",
      [gui("a")],
      "open a followed",
    ],
    [
      "the agent it names, not managed",
      [gui("a", { managed: false })],
      "open a unfollowed",
    ],
    [
      "the agent it names, a kind not followed",
      [gui("a", { kind: "cursor" })],
      "open a unfollowed",
    ],
    [
      "the agent it names, a terminal",
      [{ id: "a", presentation: "tui" as const }],
      "open a terminal",
    ],
    ["the orchestrator itself", [gui("a")], "open a unfollowed", "a"],
    [
      "another going on with its last session",
      [gui("b", { session: "s2" })],
      "open b followed",
    ],
    [
      "another on an earlier session of it",
      [gui("b", { session: "s1" })],
      "closed",
    ],
    [
      "one going on with its session while it is open: the one it names",
      [gui("a"), gui("b", { session: "s2" })],
      "open a followed",
    ],
    [
      "a terminal going on with its session",
      [{ id: "b", presentation: "tui" as const, session: "s2" }],
      "open b terminal",
    ],
  ] as const)("%s", (_, roster, expected, orchestrator?: string) => {
    const presence = presenceOf(
      record,
      roster as readonly PresenceAgent[],
      orchestrator,
    );
    expect(
      presence.kind === "closed"
        ? "closed"
        : `open ${presence.agent.id} ${presence.follow}`,
    ).toBe(expected);
  });

  it("is read off the roster only: the record's stop (`stoppedAt`) does not change it", () => {
    expect(
      presenceOf(
        { ...record, stoppedAt: 5 } as typeof record,
        [gui("a")],
        undefined,
      ).kind,
    ).toBe("open");
  });
});

describe("the holder of a task (holderOf)", () => {
  const bound = (
    agents: { agentId: string; kind?: string; sessions?: string[] }[],
  ) =>
    ({
      ...made(),
      agents: agents.map((one) => ({
        agentId: one.agentId,
        name: one.agentId,
        boundAt: 100,
        sessions: one.sessions ?? [],
        ...(one.kind === undefined ? {} : { kind: one.kind }),
      })),
      // The first is the primary (`Task.primary`).
      ...(agents[0] === undefined ? {} : { primary: agents[0].agentId }),
    }) as Task;
  const gui = (id: string, more: object = {}) => ({
    id,
    presentation: "gui" as const,
    managed: true,
    kind: "claude",
    stopping: false,
    ...more,
  });
  const kindOf = (
    task: Task,
    roster: readonly ReturnType<typeof gui>[],
    sessionsRead = true,
  ) => holderOf(task, roster, undefined, sessionsRead).kind;

  it("is its member when open and followed, and none while it stops", () => {
    const task = bound([{ agentId: "a" }]);
    expect(kindOf(task, [gui("a")])).toBe("live");
    expect(kindOf(task, [gui("a", { stopping: true })])).toBe("none");
  });

  it("is unfollowed when its member is open and not followed", () => {
    expect(
      kindOf(bound([{ agentId: "a" }]), [gui("a", { managed: false })]),
    ).toBe("unfollowed");
  });

  it("is a terminal when any record of it takes one, before its member", () => {
    const task = bound([{ agentId: "a" }, { agentId: "t" }]);
    expect(kindOf(task, [gui("a"), gui("t", { presentation: "tui" })])).toBe(
      "terminal",
    );
  });

  it("closed: resumable with a session of a kind that resumes, else none — and unread until the sessions are read", () => {
    expect(
      kindOf(bound([{ agentId: "a", kind: "claude", sessions: ["s"] }]), []),
    ).toBe("resumable");
    expect(kindOf(bound([{ agentId: "a", kind: "claude" }]), [])).toBe("none");
    expect(
      kindOf(
        bound([{ agentId: "a", kind: "claude", sessions: ["s"] }]),
        [],
        false,
      ),
    ).toBe("sessionsNotRead");
  });

  it("takes the agent going on with its member's session, under that agent's id", () => {
    const holder = holderOf(
      bound([{ agentId: "a", kind: "claude", sessions: ["s"] }]),
      [gui("b", { session: "s" })],
      undefined,
      true,
    );
    expect(holder.kind === "live" ? holder.record.agentId : holder.kind).toBe(
      "b",
    );
  });
});
