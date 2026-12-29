import { itemAt } from "./github.testKit.js";
import {
  gateId,
  taskId,
  escalationId,
  parseTaskId,
} from "./orchestrationIds.js";
import { EMPTY_TASKS, type TasksFile } from "./tasksFile.js";
import { sessionId } from "./ids.js";
import { anAgentId, aNode } from "./ids.testKit.js";
import { THIS_MACHINE } from "./machineId.js";
import { agentAs } from "./agents.testKit.js";
import { describe, expect, it } from "vitest";
import { createEscalation } from "./escalations.js";
import {
  bindAgent,
  observedAgent,
  withSessionGone,
  withFolderGone,
  unbindAgent,
} from "./taskAgents.js";
import {
  editTask,
  checkIssueUrl,
  linkPull,
  syncPulls,
  checkEstimate,
  checkScopes,
} from "./tasks.js";
import {
  tasksFromJson,
  tasksJson,
  TASKS_FILE_VERSION,
} from "./tasksStorage/current/file.js";
import { made, ISSUE } from "./tasks.testKit.js";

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
        made({ issue: itemAt(ISSUE) }),
        [itemAt("https://github.com/acme/app/pull/1")],
        2,
      ).rev,
    ).toBe(2);
    expect(() => checkEstimate("XL")).toThrow(
      /--estimate には S、M、L を渡してください/u,
    );
    expect(checkScopes(["./a//b/", "a/b", "c"])).toEqual(["a/b", "c"]);
  });
});

describe("what a task holds", () => {
  it("its Issue, given when it is made, only a GitHub Issue's URL", () => {
    expect(checkIssueUrl(`${ISSUE}#issuecomment-1`)).toEqual(itemAt(ISSUE));
    expect(made({ issue: itemAt(ISSUE) })).toMatchObject({
      issue: itemAt(ISSUE),
      pulls: [],
    });
    expect(made()).not.toHaveProperty("issue");
    expect(() => checkIssueUrl("https://github.com/acme/app/pull/1")).toThrow(
      /は pull request で、Issue ではありません。タスクは Issue のために作り/u,
    );
    expect(() => checkIssueUrl("https://example.com/x")).toThrow(
      /は GitHub の Issue の URL ではありません/u,
    );
    expect(checkIssueUrl(`${ISSUE}/`)).toEqual(itemAt(ISSUE));
  });

  it("its pull requests only under its Issue, any number of them", () => {
    const PR1 = "https://github.com/acme/app/pull/1";
    const PR2 = "https://github.com/acme/app/pull/2";
    expect(() => linkPull(made(), itemAt(PR1), 110)).toThrow(
      /には Issue がない/u,
    );
    const linked = linkPull(made({ issue: itemAt(ISSUE) }), itemAt(PR1), 110);
    expect(linkPull(linked, itemAt(PR2), 120).pulls).toEqual(
      [PR1, PR2].map(itemAt),
    );
    // The same one again changes nothing.
    expect(linkPull(linked, itemAt(`${PR1}/files`), 130)).toBe(linked);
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
      { agentId: anAgentId("a1"), name: "fix" },
      110,
    );
    const said = {
      id: anAgentId("a1"),
      name: "fix",
      named: false,
      session: sessionId("s1"),
    };
    const live = agentAs(said);
    const at = () => ({ machine: THIS_MACHINE, folder: "/w" });
    const next = agentAs({ ...said, id: anAgentId("a2") });
    const seen = observedAgent(bound.agents[0]!, live, at, 120);
    expect(seen).toMatchObject({ sessions: ["s1"], seenAt: 120 });
    // Nothing moved within the hour: the same entry.
    expect(observedAgent(seen, live, at, 130)).toBe(seen);
    const stopped = observedAgent(seen, undefined, at, 140);
    expect(stopped.stoppedAt).toBe(140);
    // Its CLI no longer keeps the session: on the record, for that session.
    const task = { ...bound, agents: [stopped] };
    expect(withSessionGone(task, anAgentId("a1"), sessionId("s0"))).toBe(task);
    const gone = withSessionGone(task, anAgentId("a1"), sessionId("s1"));
    expect(gone.agents[0]!.sessionGone).toBe("s1");
    expect(withSessionGone(gone, anAgentId("a1"), sessionId("s1"))).toBe(gone);
    // Its folder found a file: on the record, for that folder only; a
    // folder found to serve drops it.
    const file = { kind: "folder_file", folder: "/w" } as const;
    expect(withFolderGone(task, anAgentId("a1"), "/elsewhere", file)).toBe(
      task,
    );
    const found = withFolderGone(task, anAgentId("a1"), "/w/", file);
    expect(found.agents[0]!.folderGone).toEqual(file);
    expect(withFolderGone(found, anAgentId("a1"), "/w", file)).toBe(found);
    expect(
      withFolderGone(found, anAgentId("a1"), "/w", undefined).agents[0]!
        .folderGone,
    ).toBeUndefined();
    expect(withFolderGone(task, anAgentId("a1"), "/w", undefined)).toBe(task);
    const resumed = observedAgent(stopped, next, at, 150);
    expect(resumed).toMatchObject({
      agentId: "a2",
      sessions: ["s1"],
      ranAs: ["a1"],
    });
    expect(resumed.stoppedAt).toBeUndefined();
    // The same agent seen again: nothing more to its ids.
    expect(seen.ranAs).toBeUndefined();
    expect(observedAgent(resumed, next, at, 151)).toBe(resumed);
    expect(
      observedAgent(gone.agents[0]!, next, at, 150).sessionGone,
    ).toBeUndefined();
    expect(
      observedAgent(found.agents[0]!, next, at, 150).folderGone,
    ).toBeUndefined();
    // What its session says it runs on follows the session, and is kept
    // when it stops and while a resumed session has not said yet.
    const runs = { model: "Opus 4.5", effort: "high" };
    const running = observedAgent(seen, agentAs({ ...said, runs }), at, 131);
    expect(running.runs).toEqual(runs);
    expect(observedAgent(running, undefined, at, 141).runs).toEqual(runs);
    expect(observedAgent(running, live, at, 142).runs).toEqual(runs);
    expect(
      observedAgent(
        running,
        agentAs({ ...said, runs: { model: "Sonnet 4.5" } }),
        at,
        143,
      ).runs,
    ).toEqual({ model: "Sonnet 4.5" });
    expect(unbindAgent(bound, anAgentId("a1"), 160).agents).toEqual([]);
    expect(() => unbindAgent(bound, anAgentId("zz"), 160)).toThrow(
      /エージェント zz は %1 に付いていません/u,
    );
  });

  it("round-trips through the file, an escalation about a task gone included (it is beside the tasks)", () => {
    const task = editTask(
      syncPulls(
        bindAgent(
          made({ issue: itemAt(ISSUE) }),
          { agentId: anAgentId("a1"), name: "x" },
          1,
        ),
        [itemAt("https://github.com/acme/app/pull/3")],
        2,
      ),
      { title: "m" },
      3,
    );
    const question = createEscalation(
      escalationId(2),
      {
        taskId: taskId(1),
        title: "q",
        markdown: "b",
        recommendation: { text: "r", reversible: true },
        agentId: anAgentId("a1"),
        origin: "member",
        kind: "question",
      },
      4,
    );
    const kept: TasksFile = {
      ...EMPTY_TASKS,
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
          id: gateId(1),
          conditions: [{ kind: "time" as const, at: 500 }],
          by: { kind: "clock" as const },
          createdAt: 5,
        },
      ],
      nextGate: 2,
      edges: [{ from: aNode("g1"), to: aNode("t1") }],
    };
    const file = tasksJson(kept);
    expect(tasksFromJson(JSON.parse(JSON.stringify(file)))).toEqual(kept);
    // A question with no contact agent is read as it is.
    const { agentId: _agentId, ...older } = question;
    expect(
      tasksFromJson({ ...file, escalations: [older] }).escalations[0],
    ).not.toHaveProperty("agentId");
    // The last review's time is kept; one that is not a time is left out.
    expect(tasksFromJson({ ...file, reviewedAt: 42 })).toEqual({
      ...kept,
      reviewedAt: 42,
    });
    expect(tasksFromJson({ ...file, reviewedAt: "soon" })).toEqual(kept);
    // The obsolete notices told are gone: an old file's are left out.
    expect(
      tasksFromJson({ ...file, obsoleteTold: { "1": ["https://x/1 closed"] } }),
    ).toEqual(kept);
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
    // open (it would hold its task again).
    const report = {
      id: 1,
      taskId: 1,
      blocking: true,
      origin: "member",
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
    expect(() =>
      tasksFromJson({
        ...file,
        troubles: [{ ...report, handled: { at: 2, how: "words" } }],
      }),
    ).toThrow(/trouble 1 of the tasks file does not read/u);
  });

  it("reads #12, 12, T12 and %12 as ids", () => {
    for (const text of ["#12", "12", "T12", "%12"])
      expect(parseTaskId(text)).toBe(12);
    expect(parseTaskId("!12")).toBeUndefined();
  });
});
