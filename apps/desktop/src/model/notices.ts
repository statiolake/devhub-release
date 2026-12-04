/**
 * Notices to the leader (`docs/orchestrator.md`, "Notices to the leader"):
 * what a rule finds for the leader to act on — a leader turn about the
 * task, never an escalation. A notice is recorded on its task
 * (`Task.notices`) while its condition holds, with the condition's marks
 * and how many leader turns it was given, so a restart resumes the count.
 *
 * - **The leader's one retry.** A notice of a kind that `retries` is given
 *   once; when that turn ended and the condition still holds with the same
 *   marks, once more; when that turn ended too, it is **exhausted**: DevHub
 *   raises `devhub_bug` on the board (a member that will not start, a stall
 *   the leader does not settle, is almost always a DevHub bug or a design
 *   error) and gives it no more while it holds with those marks.
 * - **Once.** The other kinds are given once per marks (`gate_overdue` per
 *   gate and expected time, `deadline_passed` per deadline); a one-off
 *   (`unmanaged`, `direct_talk`) leaves the task once given.
 * - **Marks.** Other marks are another condition: the count starts again.
 * - **Screening** (`screening`, marks `!N`): a member's escalation waiting
 *   for the leader's screening is given by its own leader turn (the loop's
 *   `screen`, a `custom.escalation_screening` line), not with the task's
 *   other notices (`notify`) — and counted, retried and raised the same
 *   way: a turn that ends with no verdict gets one retry, then DevHub
 *   raises it as a `devhub_bug` (it was sent forever before).
 *
 * Pure.
 */

export const NOTICE_KINDS = [
  "start_member",
  "stalled",
  "start_failed",
  "wait_unrecorded",
  "workflow_unmatched",
  "gate_overdue",
  "deadline_passed",
  "unmanaged",
  "direct_talk",
  "screening",
] as const;

export type NoticeKind = (typeof NOTICE_KINDS)[number];

export function isNoticeKind(value: string): value is NoticeKind {
  return (NOTICE_KINDS as readonly string[]).includes(value);
}

/** One notice on a task (`Task.notices`). */
export interface TaskNotice {
  readonly kind: NoticeKind;
  /** The condition's marks: other marks are another condition. */
  readonly marks: string;
  /** What it says: the condition and its evidence, in a few lines. */
  readonly text: string;
  /** When the condition was first recorded with these marks. */
  readonly at: number;
  /** How many leader turns it was given. */
  readonly turns: number;
  /**
   * The `devhub_bug` DevHub raised once the leader's turns did not settle
   * it (its escalation id): no more turns while it holds with these marks.
   */
  readonly raised?: number;
}

/** What a rule finds holding now, for one task. */
export interface NoticeCondition {
  readonly kind: NoticeKind;
  readonly marks: string;
  readonly text: string;
}

/** The leader turns a notice of `kind` is given before DevHub raises it. */
export function noticeTurns(kind: NoticeKind): number {
  return retries(kind) ? 2 : 1;
}

/**
 * Whether a notice of `kind` gets the leader's one retry, then becomes a
 * `devhub_bug` on the board: the failures that are almost always DevHub's
 * own or a design error.
 */
export function retries(kind: NoticeKind): boolean {
  return (
    kind === "start_member" ||
    kind === "stalled" ||
    kind === "start_failed" ||
    kind === "wait_unrecorded" ||
    kind === "workflow_unmatched" ||
    kind === "screening"
  );
}

/**
 * Whether a notice of `kind` is given by a screening turn of its own (the
 * loop's `screen`), not with the task's other notices (`notify`).
 */
export function screens(kind: NoticeKind): boolean {
  return kind === "screening";
}

/** A one-off: said once and gone (it has no condition that stands). */
export function oneOff(kind: NoticeKind): boolean {
  return kind === "unmanaged" || kind === "direct_talk";
}

/**
 * A task's notices after this pass: each condition holding now kept (with
 * its count when its marks are the same, else afresh), a one-off kept
 * until it was given, everything else gone. `added`: one-offs raised since
 * (an agent taken back, direct talk ended).
 */
export function noticesNow(
  before: readonly TaskNotice[],
  holding: readonly NoticeCondition[],
  now: number,
  added: readonly NoticeCondition[] = [],
): readonly TaskNotice[] {
  const out: TaskNotice[] = [];
  for (const one of before)
    if (oneOff(one.kind) && one.turns === 0) out.push(one);
  for (const one of added)
    if (!out.some((kept) => kept.kind === one.kind && kept.marks === one.marks))
      out.push({ ...one, at: now, turns: 0 });
  for (const one of holding) {
    if (oneOff(one.kind)) continue;
    const was = before.find(
      (old) => old.kind === one.kind && old.marks === one.marks,
    );
    out.push(
      was === undefined
        ? { ...one, at: now, turns: 0 }
        : { ...was, text: one.text },
    );
  }
  return out;
}

/**
 * The notices a leader turn is to be given now (none is running for the
 * task): `notify`'s, or with `screening` the screenings (`screens`).
 */
export function noticesDue(
  notices: readonly TaskNotice[],
  screening = false,
): readonly TaskNotice[] {
  return notices.filter(
    (one) =>
      screens(one.kind) === screening &&
      one.raised === undefined &&
      one.turns < noticeTurns(one.kind),
  );
}

/**
 * The notices the leader's turns did not settle (none is running for the
 * task): DevHub raises each as a `devhub_bug` on the board — unless the
 * one raised for it is still pending (`pending`).
 */
export function noticesExhausted(
  notices: readonly TaskNotice[],
  pending: (escalation: number) => boolean,
): readonly TaskNotice[] {
  return notices.filter(
    (one) =>
      retries(one.kind) &&
      one.turns >= noticeTurns(one.kind) &&
      (one.raised === undefined || !pending(one.raised)),
  );
}

/** `notices` with `given` given one more turn. */
export function noticesGiven(
  notices: readonly TaskNotice[],
  given: readonly TaskNotice[],
): readonly TaskNotice[] {
  return notices.map((one) =>
    given.some((each) => each.kind === one.kind && each.marks === one.marks)
      ? { ...one, turns: one.turns + 1 }
      : one,
  );
}

/** A task's `notices`, read back; one that does not read is left out. */
export function noticesFrom(value: unknown): readonly TaskNotice[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((one: unknown): TaskNotice[] => {
    if (typeof one !== "object" || one === null) return [];
    const record = one as Record<string, unknown>;
    const { kind, marks, text, at, turns, raised } = record;
    if (
      typeof kind !== "string" ||
      !isNoticeKind(kind) ||
      typeof marks !== "string" ||
      typeof text !== "string" ||
      typeof at !== "number" ||
      typeof turns !== "number"
    )
      return [];
    return [
      {
        kind,
        marks,
        text,
        at,
        turns,
        ...(typeof raised === "number" ? { raised } : {}),
      },
    ];
  });
}
