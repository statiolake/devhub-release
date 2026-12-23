/**
 * The tasks file's versions 6 to 10, each turned into the next and on to
 * today's: one store of escalations, each on a task, one ladder, the
 * primary member, the 困りごと. Each version's own form is written at its
 * conversion.
 */

import { isRowKind } from "../../condition.js";
import { failureText } from "../../failure.js";
import { isNumbered, taskId as numberOfTask } from "../../orchestrationIds.js";
import { escalationToday, todaysForm } from "./records.js";
import { isRecord, TITLE_LIMIT } from "../../escalationChecks.js";
import { TASK_CLOSED_NOTE } from "../../escalations.js";
import { defaultPriority } from "../../priority.js";
import { ROW_RULES } from "../../row.js";
import { parseSubject } from "../../subject.js";
import { createTask, type Task, trackingTitle } from "../../tasks.js";
import type { TasksFile } from "../../tasksFile.js";
import { escalationFrom } from "../current/escalation.js";
import { nextNumber, tasksFromJson } from "../current/file.js";
import { unparsedRows } from "../current/ledger.js";
import { list, num } from "./values.js";

/**
 * The kinds of a version 6 ledger that went to the person after the
 * leader's turns (their `then`), as version 6 had them: frozen here, the
 * ledger of today has no such field.
 */
const V6_TURNED: Readonly<
  Record<
    string,
    {
      readonly title: string;
      readonly limit: number;
      readonly then: "devhub_bug" | "forward";
    }
  >
> = {
  start_member: {
    title: "担当のメンバーがいない",
    limit: 2,
    then: "devhub_bug",
  },
  stalled: { title: "止まっている", limit: 2, then: "devhub_bug" },
  start_failed: { title: "起動に失敗した", limit: 2, then: "devhub_bug" },
  wait_unrecorded: {
    title: "待ちが記録されていない",
    limit: 2,
    then: "devhub_bug",
  },
  workflow_unmatched: {
    title: "ワークフローの工程に当てはまらない",
    limit: 2,
    then: "devhub_bug",
  },
  cleanup_leftovers: {
    title: "完了・外すときの後片付けが worktree に残った作業で止まった",
    limit: 2,
    then: "devhub_bug",
  },
  screening: {
    title: "メンバーのエスカレーションの審査に判定が出ない",
    limit: 2,
    then: "devhub_bug",
  },
  question: {
    title: "メンバーの質問に答えが出ない",
    limit: 2,
    then: "forward",
  },
};

/** The kinds of the ledger's rows that were the person's own before version 7. */
const PERSON_ROWS = new Set([
  "permission",
  "github_unread",
  "devhub_bug",
  "member_silent",
  "no_profile",
  "question_untasked",
]);

/**
 * A row of a version 6 ledger that was on the person's board, as the
 * escalation it is in version 7: its number (`board`), when it reached
 * the board (`at`), its words, and what DevHub raised it on.
 */
function rowEscalation(
  row: Record<string, unknown>,
  withdrawn?: { readonly at: number; readonly note: string },
): Record<string, unknown> {
  const kind = String(row["kind"]);
  const subject = String(row["subject"]);
  const at = num(row["at"]) ?? 0;
  const about = parseSubject(subject);
  const text = String(row["text"] ?? "");
  const turned = V6_TURNED[kind];
  // What 「リトライ」 runs again (`retryable`): a failure, deliveries held
  // for no usable profile.
  const failure = kind === "devhub_bug" || kind === "no_profile";
  const bug = failure || turned?.then === "devhub_bug";
  let title: string;
  let markdown: string;
  if (turned !== undefined && kind !== "question") {
    const about = subject.startsWith("task ")
      ? `%${subject.slice("task ".length)} の `
      : "";
    title = `DevHub の不具合: ${about}${kind} がリーダーの ${String(turned.limit)} 回の番で片づかない`;
    markdown = [
      `DevHub は ${kind} (${turned.title}) をリーダーに ${String(num(row["given"]) ?? 0)} 回知らせたが、条件が続いている。たいていは DevHub の不具合か設計の誤り。`,
      "",
      text,
    ].join("\n");
  } else {
    const [first = "", ...rest] = text.split("\n");
    title = first;
    markdown = rest.join("\n").trim() === "" ? text : rest.join("\n").trim();
  }
  // One line, within the limit: a row's first line could hold anything
  // (a CLI's words), and the version 7 reader refuses a title that is not.
  title = [
    ...title
      // eslint-disable-next-line no-control-regex
      .replace(/[\u0000-\u001f\u007f]+/gu, " ")
      .replace(/\s+/gu, " ")
      .trim(),
  ]
    .slice(0, TITLE_LIMIT)
    .join("");
  if (title === "")
    title =
      kind === "github_unread"
        ? "GitHub のカードを読めていない"
        : `DevHub が上げたもの (${kind})`;
  if (markdown.trim() === "")
    markdown =
      kind === "github_unread"
        ? "タスクがリンクするカードを GitHub から読めていなかった。どのカードかは移行前の記録に残っていない: まだ読めなければ DevHub がもう一度上げる。"
        : `移行前の記録 (${kind}、${subject} ${String(row["marks"])}) に本文がない。`;
  if (typeof row["note"] === "string")
    markdown = `${markdown}\n\nリーダーから: ${row["note"]}`;
  const agent =
    about?.kind === "agent"
      ? about.id
      : /(?:^|\s)agent=(\S+)/u.exec(String(row["marks"]))?.[1];
  return {
    id: num(row["board"]),
    ...(about?.kind === "task" ? { taskId: about.id } : {}),
    title,
    question: {
      markdown,
      at,
      ...(bug ? { options: ["リトライ"] } : {}),
    },
    links: [],
    createdAt: at,
    ...(bug
      ? {
          recommendation: {
            text: "リトライ: DevHub が失敗したことをやり直す (通知なら数え直してリーダーにもう一度知らせる)",
            option: "リトライ",
            reversible: true,
          },
        }
      : {}),
    origin: "devhub",
    kind: bug ? "devhub_bug" : "observed",
    ...(agent === undefined ? {} : { agentId: agent }),
    // Unread cards were one alarm keyed by the URLs they listed; in
    // version 7 it is one condition, `cards` (`#observeUnread`), so a
    // standing one is not raised a second time beside it.
    condition: {
      subject,
      kind,
      marks: kind === "github_unread" ? "cards" : String(row["marks"]),
    },
    ...(withdrawn === undefined ? {} : { withdrawn }),
  };
}

/**
 * Version 6 → 7 (`TASKS_FILE_VERSION`): one store for everything that asks
 * the person (`docs/orchestrator.md`, "Escalations"), on the file as
 * parsed. The ledger's rows on the board (a CLI's prompt, DevHub's alarm,
 * a notice turned to the person) become escalations under the same
 * numbers; the past alarms become withdrawn ones; a notice the person
 * answered goes back to the leader (its count starts again). One task
 * shows one (the old board let a report, a prompt and an alarm stand side
 * by side): an agent's keeps the task (it has a contact, and may be in
 * its screening), else the lowest-numbered; DevHub's others go on about no
 * task (their condition names it), said. A row that would not read is
 * left out, said; a title made one line. A report's `workflowState` (its
 * withdrawal on a workflow move) and a withdrawal's `stale` are gone.
 */
export function migrateTasksV6(value: Record<string, unknown>): {
  readonly value: Record<string, unknown>;
  readonly said: readonly string[];
} {
  const said: string[] = [];
  const escalations: Record<string, unknown>[] = list(value["escalations"])
    .filter(isRecord)
    .map((one) => {
      const { workflowState: _state, ...rest } = one;
      void _state;
      // How a premise had moved (`withdrawn.stale`) is not kept.
      if (isRecord(rest["withdrawn"])) {
        const { stale: _stale, ...withdrawn } = rest["withdrawn"];
        void _stale;
        return { ...rest, withdrawn };
      }
      return rest;
    });
  // A row of the board that does not make an escalation the version 7
  // reader takes is left out, said: never the whole file for one row.
  const converted = (
    one: Record<string, unknown>,
    what: string,
  ): Record<string, unknown> | undefined => {
    try {
      // On no task it is read as on one: version 7 to 8 gives it its
      // tracking task (`migrateTasksV7`). A `devhub_bug` is read as DevHub's
      // `observed`: version 8 to 9 turns it into a bug report
      // (`migrateTasksV8`), so this reader no longer has its kind.
      escalationFrom(
        escalationToday(
          {
            ...one,
            taskId: one["taskId"] ?? 1,
            ...(one["kind"] === "devhub_bug" ? { kind: "observed" } : {}),
          },
          [],
        ),
        what,
      );
      return one;
    } catch (error) {
      said.push(
        `${what} (!${String(one["id"])}) did not make an escalation and was left out: ${failureText(error)}`,
      );
      return undefined;
    }
  };
  const standings: unknown[] = [];
  for (const row of list(value["standings"])) {
    if (!isRecord(row)) {
      standings.push(row);
      continue;
    }
    const board = typeof row["board"] === "number";
    const answered = row["answered"] !== undefined;
    const person = board && PERSON_ROWS.has(String(row["kind"]));
    const { board: _board, answered: _answered, note: _note, ...kept } = row;
    void _board;
    void _answered;
    void _note;
    // A row to the leader or the member stays theirs; answered (on the
    // board or off it since), its count starts again (the person's answer
    // went to the leader).
    if (!person) standings.push(answered ? { ...kept, given: 0 } : kept);
    if (board && !answered) {
      const one = converted(
        rowEscalation(row),
        `the board's ${JSON.stringify(row["kind"])} row`,
      );
      if (one !== undefined) escalations.push(one);
    }
  }
  const ids = new Set(escalations.map((one) => num(one["id"])));
  for (const past of list(value["pastAlarms"])) {
    if (
      !isRecord(past) ||
      !isRecord(past["row"]) ||
      !isRecord(past["withdrawn"])
    )
      continue;
    const row = past["row"];
    const id = num(row["board"]);
    if (id === undefined || ids.has(id)) {
      said.push(
        `a past alarm (${JSON.stringify(row["kind"])} !${String(id)}) shares its number with an escalation kept, and was left out.`,
      );
      continue;
    }
    ids.add(id);
    const one = converted(
      rowEscalation(row, {
        at: num(past["withdrawn"]["at"]) ?? 0,
        note: String(past["withdrawn"]["note"] ?? ""),
      }),
      `a past alarm (${JSON.stringify(row["kind"])})`,
    );
    if (one !== undefined) escalations.push(one);
  }
  // One shown per task: an agent's (no condition: it has a contact, and
  // may be screening) keeps it, else the lowest number. DevHub's others go
  // on about no task, their condition naming the task, their numbers kept;
  // a second agent's (the old board did not allow one) is withdrawn, kept
  // for its raiser to raise again.
  const pending = (one: Record<string, unknown>) =>
    one["answer"] === undefined && one["withdrawn"] === undefined;
  const byId = (a: Record<string, unknown>, b: Record<string, unknown>) =>
    (num(a["id"]) ?? 0) - (num(b["id"]) ?? 0);
  const first = new Map<number, Record<string, unknown>>();
  for (const one of [...escalations].sort(
    (a, b) =>
      Number(a["condition"] !== undefined) -
        Number(b["condition"] !== undefined) || byId(a, b),
  )) {
    const task = num(one["taskId"]);
    if (task !== undefined && pending(one) && !first.has(task))
      first.set(task, one);
  }
  const out: Record<string, unknown>[] = [];
  for (const one of [...escalations].sort(byId)) {
    const task = num(one["taskId"]);
    const keeper = task === undefined ? undefined : first.get(task);
    if (task === undefined || !pending(one) || keeper === one || !keeper) {
      out.push(one);
      continue;
    }
    if (one["condition"] !== undefined) {
      const { taskId: _taskId, ...untasked } = one;
      void _taskId;
      out.push(untasked);
      said.push(
        `%${String(task)} had more than one escalation pending: DevHub's !${String(one["id"])} goes on about no task beside !${String(keeper["id"])} (one shown per task).`,
      );
      continue;
    }
    const { screening: _screening, draft: _draft, ...rest } = one;
    void _screening;
    void _draft;
    out.push({
      ...rest,
      withdrawn: {
        at: num(one["createdAt"]) ?? 0,
        note: `移行: %${String(task)} には !${String(keeper["id"])} が出ている (タスクに 1 件)。まだ要るなら escalation reraise ${String(one["id"])}`,
      },
    });
    said.push(
      `%${String(task)} had two agents' escalations pending: !${String(one["id"])} is withdrawn beside !${String(keeper["id"])} (one shown per task), kept for its raiser to raise again.`,
    );
  }
  const { pastAlarms: _past, ...rest } = value;
  void _past;
  return {
    value: {
      ...rest,
      version: 7,
      escalations: out,
      ...(value["standings"] === undefined ? {} : { standings }),
    },
    said,
  };
}

/**
 * Version 7 → 8 (`TASKS_FILE_VERSION`): every escalation is on a task
 * (docs/orchestrator.md, "Tracking tasks"), on the file as parsed, read
 * then. An open one about no task (DevHub's own, an agent on no task, one
 * that went off its task) gets a tracking task of its own, made as the
 * store makes one; a closed one about no task is dropped (nothing
 * shows it). An open one whose task is not open any more is withdrawn with
 * it. Each said.
 */
export function migrateTasksV7(
  value: Record<string, unknown>,
  now: number,
): { readonly file: TasksFile; readonly said: readonly string[] } {
  const said: string[] = [];
  const tasks = list(value["tasks"]).filter(isRecord);
  const open = new Set(
    tasks
      .filter((one) => one["done"] === undefined)
      .map((one) => num(one["id"])),
  );
  let nextTask = nextNumber(
    value["nextTask"],
    Math.max(0, ...tasks.map((one) => one["id"]).filter(isNumbered)),
  );
  const made: Task[] = [];
  const escalations: Record<string, unknown>[] = [];
  for (const one of list(value["escalations"])) {
    if (!isRecord(one)) {
      escalations.push(one as Record<string, unknown>);
      continue;
    }
    const id = String(one["id"]);
    const pending =
      one["answer"] === undefined && one["withdrawn"] === undefined;
    const taskId = num(one["taskId"]);
    if (taskId === undefined && !pending) {
      said.push(
        `!${id} 「${String(one["title"])}」 was closed and about no task: dropped (every escalation is on a task).`,
      );
      continue;
    }
    if (taskId === undefined) {
      const task = createTask(
        numberOfTask(nextTask),
        {
          title: trackingTitle(String(one["title"] ?? "")),
          tracking: true,
        },
        now,
      );
      nextTask += 1;
      made.push(task);
      escalations.push({ ...one, taskId: task.id });
      said.push(
        `!${id} 「${String(one["title"])}」 was open about no task: it is on its tracking task %${String(task.id)} 「${task.title}」 now.`,
      );
      continue;
    }
    if (pending && !open.has(taskId)) {
      const { screening: _screening, draft: _draft, ...rest } = one;
      void _screening;
      void _draft;
      escalations.push({
        ...rest,
        withdrawn: { at: now, note: TASK_CLOSED_NOTE },
      });
      said.push(
        `!${id} 「${String(one["title"])}」 was open on %${String(taskId)}, which is not open: withdrawn with it.`,
      );
      continue;
    }
    escalations.push(one);
  }
  // An answer on its way to the leader lists the other open escalations
  // it named: one about no task is named on the task it is on now, or
  // left out of the list when it was dropped.
  const onTask = new Map(
    escalations.flatMap((one) =>
      isRecord(one) && num(one["taskId"]) !== undefined
        ? [[num(one["id"]), num(one["taskId"])] as const]
        : [],
    ),
  );
  const answersOn = (
    task: Record<string, unknown>,
  ): Record<string, unknown> => {
    const answers = task["escalationAnswers"];
    if (!Array.isArray(answers)) return task;
    return {
      ...task,
      escalationAnswers: answers.map((answer: unknown) => {
        if (!isRecord(answer) || !Array.isArray(answer["others"]))
          return answer;
        const others = answer["others"].flatMap((other: unknown) => {
          if (!isRecord(other) || other["taskId"] !== undefined) return [other];
          const taskId = onTask.get(num(other["id"]));
          if (taskId !== undefined) return [{ ...other, taskId }];
          said.push(
            `%${String(task["id"])}'s answer for the leader named !${String(other["id"])}, about no task and dropped: left out of what it names.`,
          );
          return [];
        });
        return { ...answer, others };
      }),
    };
  };
  const v9 = migrateTasksV8(
    {
      ...value,
      version: 8,
      nextTask,
      tasks: [...tasks.map(answersOn), ...made],
      escalations,
    },
    now,
  );
  said.push(...v9.said);
  let file = v9.file;
  // Each given the default priority, as the store gives a task it makes
  // (`TaskStore.createTask`); no deadline (one is set only when given).
  for (const task of made) {
    const priority = defaultPriority(file.tasks);
    file = {
      ...file,
      tasks: file.tasks.map((one) =>
        one.id === task.id ? { ...one, priority } : one,
      ),
    };
  }
  return { file, said };
}

/**
 * The rows of a version 8 ledger dropped in version 9, and why: their
 * kinds are gone (`docs/orchestrator.md`, "Events, notifications and
 * escalation").
 */
const V8_DROPPED_ROWS: Readonly<Record<string, string>> = {
  workflow_check:
    "the turn-end workflow check is gone: a workflow mismatch is one event, workflow_unmatched, read again by the next pass",
  workflow_guard:
    "the guard's notice is gone: a breach is the task's workflow_unmatched event, read again by the next pass",
  deadline_passed:
    "a passed deadline is the board's flag and the plan review's, no event",
  sync_refused:
    "a refused dependency sync is DevHub's own failure, an in-app notice read again by the next pass",
  stalled: "stalled is no_progress now, read again from the member's next turn",
};

/**
 * The conditions of version 8's open escalations dropped in version 9:
 * DevHub's own failures are in-app notices read again on every pass, and
 * a member's long turn is the audit's.
 */
const V8_DROPPED_CONDITIONS: Readonly<Record<string, string>> = {
  member_silent: "a long turn is the 10-minute audit's now, no escalation",
  github_unread:
    "an unread card is an in-app notice now, read again on the next pass",
  no_profile:
    "no usable profile is an in-app notice now, read again on the next pass",
};

/**
 * Version 8 → 9 (`TASKS_FILE_VERSION`): one ladder, bug reports apart
 * (`docs/orchestrator.md`, "Events, notifications and escalation"), on
 * the file as parsed.
 *
 * - A row's `given` (how many times it was said) becomes the rung of its
 *   first responder, told when it was recorded: each rung is told once.
 *   A row of a kind that is gone is dropped (`V8_DROPPED_ROWS`).
 * - An open `devhub_bug` escalation becomes a bug report: on a tracking
 *   task, separate; else blocking, as it held its task. One DevHub raised
 *   on a row's condition is the ladder's (`origin: "rule"`). A closed one
 *   is dropped: bug reports keep their own history from now.
 * - An open escalation on DevHub's own failure or a long turn
 *   (`V8_DROPPED_CONDITIONS`) is dropped: the pass reads it again.
 * - A task's nag is dropped: `no_progress` is a row of the ledger.
 * - An answer on its way to the leader that named an escalation gone
 *   (dropped, or a bug report now) no longer names it.
 *
 * Each thing dropped or turned is a line of `said`.
 */
export function migrateTasksV8(
  value: Record<string, unknown>,
  now: number,
): { readonly file: TasksFile; readonly said: readonly string[] } {
  void now;
  const said: string[] = [];
  const standings = Array.isArray(value["standings"])
    ? value["standings"].flatMap((row: unknown): unknown[] => {
        if (!isRecord(row)) return [row];
        const kind = String(row["kind"]);
        const why = V8_DROPPED_ROWS[kind];
        if (why !== undefined) {
          said.push(
            `a ${kind} row (${String(row["subject"])} ${String(row["marks"])}) was dropped: ${why}.`,
          );
          return [];
        }
        const { given, ...rest } = row;
        if (
          typeof given !== "number" ||
          given === 0 ||
          !isRowKind(kind) ||
          typeof row["at"] !== "number" ||
          typeof row["text"] !== "string"
        )
          return [rest];
        const to = ROW_RULES[kind].first;
        said.push(
          `a ${kind} row (${String(row["subject"])}) said ${String(given)} time(s): its ${to}'s rung is told.`,
        );
        return [{ ...rest, rungs: [{ to, at: row["at"], text: row["text"] }] }];
      })
    : value["standings"];
  said.push(...unparsedRows({ standings }));
  const tracking = new Set(
    list(value["tasks"])
      .filter(isRecord)
      .filter((task) => task["tracking"] === true)
      .map((task) => num(task["id"])),
  );
  let nextBug = num(value["nextBugReport"]) ?? 1;
  const bugReports: Record<string, unknown>[] = [
    ...list(value["bugReports"]).filter(isRecord),
  ];
  const escalations = list(value["escalations"]).flatMap((one): unknown[] => {
    if (!isRecord(one)) return [one];
    const id = String(one["id"]);
    const open = one["answer"] === undefined && one["withdrawn"] === undefined;
    const condition = isRecord(one["condition"]) ? one["condition"] : undefined;
    const dropped =
      condition === undefined
        ? undefined
        : V8_DROPPED_CONDITIONS[String(condition["kind"])];
    if (open && dropped !== undefined) {
      said.push(
        `!${id} 「${String(one["title"])}」 (${String(condition?.["kind"])}) was dropped: ${dropped}.`,
      );
      return [];
    }
    if (one["kind"] !== "devhub_bug") return [one];
    if (!open) {
      said.push(
        `!${id} 「${String(one["title"])}」, a closed DevHub bug, was dropped: bug reports are apart from escalations now.`,
      );
      return [];
    }
    const taskId = num(one["taskId"]);
    const question = isRecord(one["question"]) ? one["question"] : {};
    const separate = tracking.has(taskId);
    const asked = one["origin"];
    // Who asked stays who asked: version 9's `agent` is a member or the
    // leader by the task's agents now, which the asker may have left.
    const origin =
      asked === "member" || asked === "leader"
        ? asked
        : asked !== "devhub"
          ? "agent"
          : condition !== undefined && isRowKind(String(condition["kind"]))
            ? "rule"
            : "devhub";
    const report = {
      id: nextBug,
      taskId,
      blocking: !separate,
      origin,
      ...(typeof one["agentId"] === "string"
        ? { agentId: one["agentId"] }
        : {}),
      title: String(one["title"]),
      markdown:
        typeof question["markdown"] === "string"
          ? question["markdown"]
          : String(one["title"]),
      ...(origin === "rule" && condition !== undefined
        ? {
            condition: {
              subject: condition["subject"],
              kind: condition["kind"],
              marks: condition["marks"],
            },
          }
        : {}),
      at: num(one["createdAt"]) ?? now,
    };
    nextBug += 1;
    bugReports.push(report);
    said.push(
      `!${id} 「${String(one["title"])}」, an open DevHub bug, is bug ${String(report.id)} now (${origin}, ${separate ? `separate on %${String(taskId)}` : `blocking %${String(taskId)}`}).`,
    );
    return [];
  });
  // What an answer on its way to the leader names: an escalation this
  // conversion took away (dropped, a bug report now) is left out, said.
  const kept = new Set(
    escalations.flatMap((one) => (isRecord(one) ? [String(one["id"])] : [])),
  );
  const gone = new Set(
    list(value["escalations"])
      .filter(isRecord)
      .map((one) => String(one["id"]))
      .filter((id) => !kept.has(id)),
  );
  const tasks = list(value["tasks"]).map((task) => {
    if (!isRecord(task)) return task;
    const { nag, ...rest } = task;
    if (nag !== undefined)
      said.push(
        `%${String(task["id"])}'s nag was dropped: no_progress is a row of the ledger, read from the member's next turn.`,
      );
    const answers = rest["escalationAnswers"];
    if (!Array.isArray(answers)) return nag === undefined ? task : rest;
    return {
      ...rest,
      escalationAnswers: answers.map((answer: unknown) => {
        if (!isRecord(answer) || !Array.isArray(answer["others"]))
          return answer;
        const others = answer["others"].filter((other: unknown) => {
          if (!isRecord(other) || !gone.has(String(other["id"]))) return true;
          said.push(
            `%${String(task["id"])}'s answer for the leader named !${String(other["id"])}, no escalation now: left out of what it names.`,
          );
          return false;
        });
        return { ...answer, others };
      }),
    };
  });
  const v10 = migrateTasksV9({
    ...value,
    version: 9,
    tasks,
    escalations,
    ...(standings === undefined ? {} : { standings }),
    ...(bugReports.length === 0 ? {} : { bugReports, nextBugReport: nextBug }),
  });
  return { file: v10.file, said: [...said, ...v10.said] };
}

/**
 * Version 9 → 10 (`TASKS_FILE_VERSION`): each task records its primary
 * member (`Task.primary`), on the file as parsed.
 *
 * - An entry provably superseded — stopped, its last session one a later
 *   entry of the task went on with — is dropped (`withoutSuperseded`'s
 *   rule): the same agent, resumed under a new id beside its old entry.
 * - A task left with one agent: that agent is its primary.
 * - A task with several: none — which one is the primary is the leader's
 *   to decide (`start_member` lists them, `task primary`), never guessed.
 *
 * Each thing dropped or chosen is a line of `said`.
 */
export function migrateTasksV9(value: Record<string, unknown>): {
  readonly file: TasksFile;
  readonly said: readonly string[];
} {
  const said: string[] = [];
  const tasks = list(value["tasks"]).map((task) => {
    if (!isRecord(task) || task["primary"] !== undefined) return task;
    const id = String(task["id"]);
    const entries = list(task["agents"]);
    const sessionsOf = (one: unknown): readonly unknown[] =>
      isRecord(one) ? list(one["sessions"]) : [];
    const agents = entries.filter((one, at) => {
      if (!isRecord(one) || one["stoppedAt"] === undefined) return true;
      const last = sessionsOf(one).at(-1);
      if (typeof last !== "string") return true;
      const later = entries
        .slice(at + 1)
        .find(
          (other) =>
            isRecord(other) &&
            other["agentId"] !== one["agentId"] &&
            sessionsOf(other).includes(last),
        );
      if (later === undefined) return true;
      said.push(
        `%${id}'s agent ${String(one["agentId"])} (${String(one["name"])}) was dropped: its conversation ${last} goes on as ${String((later as Record<string, unknown>)["agentId"])}.`,
      );
      return false;
    });
    const only =
      agents.length === 1 && isRecord(agents[0]) ? agents[0] : undefined;
    if (only !== undefined && typeof only["agentId"] === "string") {
      said.push(`%${id}'s one agent ${only["agentId"]} is its primary member.`);
      return { ...task, agents, primary: only["agentId"] };
    }
    if (agents.length > 1 && task["done"] === undefined)
      said.push(
        `%${id} has ${String(agents.length)} agents and no primary member: the leader chooses one (task primary).`,
      );
    return { ...task, agents };
  });
  const v11 = migrateTasksV10({ ...value, version: 10, tasks });
  return { file: v11.file, said: [...said, ...v11.said] };
}

/** `record` with its key `from` renamed `to` (absent: as it is). */
function renamed(
  record: Record<string, unknown>,
  from: string,
  to: string,
): Record<string, unknown> {
  if (!(from in record)) return record;
  const { [from]: kept, ...rest } = record;
  return { ...rest, [to]: kept };
}

/**
 * Version 10 → 11 (`TASKS_FILE_VERSION`): the bug report is the 困りごと
 * (`model/troubles.ts`), its stored names renamed once: the file's
 * `bugReports` and `nextBugReport` are `troubles` and `nextTrouble`, and
 * what names one — an escalation's draft held under it, a task's mute
 * stored by it — names it as `trouble`, not `bug`.
 */
export function migrateTasksV10(value: Record<string, unknown>): {
  readonly file: TasksFile;
  readonly said: readonly string[];
} {
  const said: string[] = [];
  const escalations = list(value["escalations"]).map((one) => {
    if (!isRecord(one) || !isRecord(one["draft"])) return one;
    const draft = one["draft"];
    return isRecord(draft["held"])
      ? {
          ...one,
          draft: { ...draft, held: renamed(draft["held"], "bug", "trouble") },
        }
      : one;
  });
  const tasks = list(value["tasks"]).map((task) =>
    isRecord(task) && Array.isArray(task["suppressed"])
      ? {
          ...task,
          suppressed: task["suppressed"].map((one: unknown) =>
            isRecord(one) ? renamed(one, "bug", "trouble") : one,
          ),
        }
      : task,
  );
  const file = renamed(
    renamed(value, "bugReports", "troubles"),
    "nextBugReport",
    "nextTrouble",
  );
  return {
    file: tasksFromJson(
      todaysForm(
        {
          ...file,
          ...("escalations" in value ? { escalations } : {}),
          ...("tasks" in value ? { tasks } : {}),
          version: 11,
        },
        said,
      ),
    ),
    said,
  };
}
