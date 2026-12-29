/**
 * A Workspace's group chat (`docs/group-chat.md`): its GUI agents in one
 * conversation with the person. The rules live here, pure: one state, one
 * reducer (`groupStep`), and the message a member's group turn starts with
 * (`catchUp`). The service (`main/group/groupService.ts`) feeds it the
 * agents' facts and carries its one output, a turn to hand out, through
 * the injection queue.
 *
 * - **The log** is the group's own record, in order: the person's
 *   messages, each member's 発言 (the final text of its group turn, with
 *   the 指名 it made), and DevHub's notes. Every entry reaches every member
 *   whole, except its own 発言.
 * - **A cursor per member** says what it has been told: a group turn starts
 *   with every entry after it, oldest first, and moves it on once the turn
 *   is answered. A failed turn leaves it, so nothing is lost.
 * - **Only who is mentioned answers.** A message of the person's that
 *   mentions nobody is said and no more: it reaches each member with its
 *   next turn. A member's `@handle` in its 発言 is a 指名, as its `group ask`
 *   during the turn is.
 * - **One turn at a time** (the floor). The turns due wait in the queue in
 *   the order they became due: the person's addressees in their answering
 *   order (mentioned, or for `@全員` drawn at random by the service and
 *   recorded with the message), then each 指名 in the order named. At most
 *   one queued turn per member.
 * - **The budget**: a round (one of the person's messages until the floor
 *   is theirs again) starts at most `budget` turns by 指名; a 指名 past it
 *   is held for the person to continue (+N) or stop. So a round runs at
 *   most its addressees plus the budget, unless the person continues.
 */

import type { TextSpan } from "./textParts.js";
import { withoutPunctuation } from "./cutText.js";
import type { AgentProfileKind } from "./agentProfile.js";
import { isWhole } from "./wholeNumber.js";
import type { AgentId } from "./ids.js";
import type { DistributiveOmit } from "./distributiveOmit.js";
import { injected, EVERYONE_HANDLE, groupRange } from "./injectedTexts.js";
import { Refusal } from "./refusal.js";

const NO_FLOOR_ASKED = "保留中の指名はありません。何も変えていません。";

export const GROUP_IS_EMPTY = "グループにメンバーがいません";

const MASTER_DECIDES_ON = "保留しました。続けるかはマスターが決めます。";

/** One member of a group. */
export interface GroupMember {
  readonly agentId: AgentId;
  /** Unique in the group, no spaces: what `@` and `group ask` name. */
  readonly handle: string;
  /** Its CLI (`claude`, `codex`), for the rules' list. */
  readonly kind: AgentProfileKind;
  /** The first log entry not said to it yet (1: nothing said yet). */
  readonly cursor: number;
  /** The context (`contextText`) it was last given the group's rules in. */
  readonly rulesIn?: string;
}

/** One line of the log; `n` counts from 1. */
export type GroupEntry = { readonly n: number; readonly at: number } & (
  | {
      readonly kind: "person";
      readonly text: string;
      /** Who answers, by handle, in answering order. Empty: nobody was mentioned. */
      readonly to: readonly string[];
      /** `@全員`: every member, in an order drawn for this message. */
      readonly drawn: boolean;
    }
  | {
      /** A member's 発言: its group turn's final text. */
      readonly kind: "said";
      readonly agentId: AgentId;
      readonly handle: string;
      /** Empty: the turn ended with no text. */
      readonly text: string;
      /** The 指名 it made that took effect, by handle, in order. */
      readonly asked: readonly string[];
    }
  | {
      /** DevHub's note: held, failed, skipped, joined, left. */
      readonly kind: "note";
      readonly text: string;
    }
);

/** Why a turn is due: the person's message `n`, or a member's 指名. */
export type GroupWhy =
  | { readonly kind: "person"; readonly n: number }
  | { readonly kind: "ask"; readonly by: string };

export interface GroupDue {
  readonly agentId: AgentId;
  readonly why: GroupWhy;
}

/** A 指名 past the budget, or left over from an earlier round. */
export interface GroupHeld {
  readonly agentId: AgentId;
  /** The handle that asked. */
  readonly by: string;
}

export const FLOOR_STAGES = ["queued", "written"] as const;

/** The group turn handed out: at most one. */
export interface GroupFloor extends GroupDue {
  /** The round it was handed out in. */
  readonly round: number;
  /** The last log entry its message carries. */
  readonly upTo: number;
  /**
   * `queued`: given to the injection queue, not written yet (the member
   * at work, or settling); `written`: in its conversation, its turn read
   * from there.
   */
  readonly stage: (typeof FLOOR_STAGES)[number];
  /** The conversation's `written` after the message (absent: read after a restart). */
  readonly receipt?: number;
  /** Its `group ask`s so far, in order: queued (budget taken) or held. */
  readonly asked: readonly {
    readonly agentId: AgentId;
    readonly held: boolean;
  }[];
  readonly since: number;
}

export interface GroupState {
  readonly members: readonly GroupMember[];
  readonly log: readonly GroupEntry[];
  /** The control's value: the budget each round starts with. */
  readonly budget: number;
  readonly round: { readonly id: number; readonly left: number };
  readonly queue: readonly GroupDue[];
  readonly held: readonly GroupHeld[];
  readonly floor?: GroupFloor;
}

export type GroupInput =
  /** The person's message; `order`: its addressees by agent id, in answering order (none: nobody answers). */
  | {
      readonly kind: "person";
      readonly text: string;
      readonly order: readonly AgentId[];
      readonly drawn: boolean;
    }
  /** `group ask` from `by` (an agent id) naming `handles`. */
  | {
      readonly kind: "ask";
      readonly by: AgentId | undefined;
      readonly handles: readonly string[];
    }
  /** The floor's message is in its conversation. */
  | {
      readonly kind: "written";
      readonly agentId: AgentId;
      readonly receipt: number | undefined;
      readonly context: string | undefined;
    }
  /** The floor's turn ended, answered, with its final text (none: undefined). */
  | {
      readonly kind: "answered";
      readonly agentId: AgentId;
      readonly words: string | undefined;
    }
  /** The floor's turn failed: never taken, dropped, interrupted, failed. */
  | {
      readonly kind: "failed";
      readonly agentId: AgentId;
      readonly reason: string;
    }
  /** The person skips the member the floor waits on. */
  | { readonly kind: "skip" }
  | { readonly kind: "continue"; readonly by: number }
  | { readonly kind: "stop" }
  | (Pick<GroupMember, "agentId" | "handle"> & {
      readonly kind: "join";
      readonly cli: GroupMember["kind"];
    })
  | {
      readonly kind: "leave";
      readonly agentId: AgentId;
      readonly reason: string;
    }
  | (Pick<GroupMember, "agentId" | "handle"> & { readonly kind: "rename" })
  | { readonly kind: "budget"; readonly budget: number }
  /** DevHub's note on something outside the steps: a send refused. */
  | { readonly kind: "note"; readonly text: string };

export interface GroupStep {
  readonly state: GroupState;
  /** The entries this step added to the log, in order. */
  readonly logged: readonly GroupEntry[];
  /** A turn to hand out now: build its message (`catchUp`) and queue it. */
  readonly deliver?: GroupFloor;
  /** The floor's message to take back from the injection queue (a skip, a leave). */
  readonly withdraw?: GroupFloor;
  /** `group ask`'s answer, one line per handle. */
  readonly answer?: string;
}

/** A step refused: nothing changed; `message` says why. */
export class GroupRefused extends Refusal {
  override readonly name = "GroupRefused";
}

/** `group ask` of one that is in no group. */
export const NOT_A_MEMBER =
  "あなたはグループのメンバーではないため、group ask は使えません (次の番を頼めるのはメンバーだけです)。誰も指名していません。メンバーに加えられるのはマスターだけです。加わるには、マスターに「ワークスペースのグループのタブで、私をメンバーに加えてください」と頼み、加わってからもう一度実行してください。";

export function emptyGroup(budget: number): GroupState {
  return {
    members: [],
    log: [],
    budget,
    round: { id: 0, left: budget },
    queue: [],
    held: [],
  };
}

/** What the agent `agentId` is called among `members`; its id, once it is not one of them. */
export function handleOf(
  members: readonly Pick<GroupMember, "agentId" | "handle">[],
  agentId: AgentId,
): string {
  return members.find((one) => one.agentId === agentId)?.handle ?? agentId;
}

/** Whether `handle` can name a member: one word, no `@`. */
export function handleProblem(handle: string): string | undefined {
  if (handle.length === 0)
    return "ハンドルが空です。1 文字以上で付けてください。";
  if (/[\s@]/u.test(handle))
    return `「${handle}」には空白か @ が入っています。どちらも入れずに付けてください。`;
  if (handle === EVERYONE_HANDLE)
    return `@${EVERYONE_HANDLE} は全員を指す名前です。別のハンドルを付けてください。`;
  return undefined;
}

/** A handle for an agent called `name`, unique among `taken`: its name, then `-2`, `-3`… */
export function handleFor(name: string, taken: readonly string[]): string {
  const base = name.trim().replace(/@/gu, "").replace(/\s+/gu, "-") || "agent";
  if (!taken.includes(base) && base !== EVERYONE_HANDLE) return base;
  for (let at = 2; ; at += 1) {
    const one = `${base}-${String(at)}`;
    if (!taken.includes(one)) return one;
  }
}

const FROM_PUNCTUATION = /[,:;!?、。，．：；！？（）()「」『』].*$/u;

/**
 * The `@handle`s a text names, in order, each at its first mention; whether
 * it names everyone (`@全員`); and the `@words` that name no member. A
 * mention is `@` at the start or after a space, up to the next space, or up
 * to the punctuation that follows the handle.
 */
export function mentionsIn(
  text: string,
  members: readonly GroupMember[],
): {
  readonly agentIds: readonly AgentId[];
  readonly everyone: boolean;
  readonly unknown: readonly string[];
} {
  let everyone = false;
  const agentIds: AgentId[] = [];
  const unknown: string[] = [];
  for (const match of text.matchAll(/(?:^|\s)@([^\s@]+)/gu)) {
    // As written first: a handle may itself hold punctuation.
    const trimmed = withoutPunctuation(match[1]!);
    const cut = trimmed.replace(FROM_PUNCTUATION, "");
    const readings = [match[1]!, trimmed, cut];
    if (trimmed === "") continue;
    if (readings.includes(EVERYONE_HANDLE)) {
      everyone = true;
      continue;
    }
    const member = readings
      .map((reading) => members.find((one) => one.handle === reading))
      .find((one) => one !== undefined);
    const word = cut === "" ? trimmed : cut;
    if (member === undefined) {
      if (!unknown.includes(word)) unknown.push(word);
    } else if (!agentIds.includes(member.agentId))
      agentIds.push(member.agentId);
  }
  return { agentIds, everyone, unknown };
}

/** The mention (`mentionsIn`) being typed, if any, which ends at `caret`: where it starts and what is typed. */
export function mentionBeingTyped(
  text: string,
  caret: number,
): (TextSpan & { readonly typed: string }) | undefined {
  const match = /(?:^|\s)@([^\s@]*)$/u.exec(text.slice(0, caret));
  if (match === null || /^\S/u.test(text.slice(caret))) return undefined;
  const typed = match[1]!;
  return { start: caret - typed.length - 1, end: caret, typed };
}

/** Whose 発言, or the person's message, an entry is, as one line's speaker. */
function speaker(entry: GroupEntry, reader: GroupMember | undefined): string {
  switch (entry.kind) {
    case "person": {
      const to = entry.to.map((handle) =>
        handle === reader?.handle ? `あなた (${handle})` : handle,
      );
      if (to.length === 0) return "マスター (宛先なし)";
      return entry.drawn
        ? `マスター → 全員 (回答順: ${to.join(" → ")})`
        : `マスター → ${to.join(", ")}`;
    }
    case "said":
      return entry.asked.length === 0
        ? entry.handle
        : `${entry.handle} → 指名: ${entry.asked.join(", ")}`;
    case "note":
      return "DevHub";
  }
}

const noFloorOf = (agentId: AgentId) =>
  `エージェント ${agentId} は、いまグループの番を持っていません。`;

/**
 * The message the floor's turn starts with, for `agentId`: the group's
 * rules when `rules` is given (the first group message in a context), the
 * header with the range it carries, every entry from the member's cursor to
 * the floor's `upTo` but its own 発言, whole and oldest first, then why the
 * turn is its own.
 */
export function catchUp(
  state: GroupState,
  agentId: AgentId,
  rules?: { readonly workspace: string },
): string {
  const floor = state.floor;
  const member = state.members.find((one) => one.agentId === agentId);
  if (floor === undefined || floor.agentId !== agentId || member === undefined)
    throw new Error(noFloorOf(agentId));
  const to = floor.upTo;
  const from = Math.min(member.cursor, to);
  const entries = state.log
    .slice(member.cursor - 1, to)
    .filter((entry) => !(entry.kind === "said" && entry.agentId === agentId));
  const lines: string[] = [];
  if (rules !== undefined)
    lines.push(
      injected("group_rules", {
        WORKSPACE: rules.workspace,
        HANDLE: member.handle,
        MEMBERS: state.members
          .map((one) => `${one.handle} (${one.kind})`)
          .join(", "),
      }),
      "",
    );
  // The range is DevHub's, not the text's: a restart reads it back.
  lines.push(
    `${groupRange(String(from), String(to))} ${injected("group_header")}`,
    "",
  );
  for (const entry of entries)
    lines.push(
      injected("group_entry", {
        N: String(entry.n),
        SPEAKER: speaker(entry, member),
      }),
      entry.kind === "said" && entry.text === ""
        ? "(最終発言なし)"
        : entry.text,
    );
  lines.push(
    "",
    floor.why.kind === "ask"
      ? injected("group_asked", { BY: floor.why.by })
      : injected("group_turn"),
  );
  return lines.join("\n");
}

const RANGE = new RegExp(
  groupRange("(\\d+)", "(\\d+)").replace(/[[\]]/gu, "\\$&"),
  "u",
);

/** The range a group message's header carries (`group_header`'s `#FROM–#TO`), read back. */
export function headerRange(
  text: string,
): { readonly from: number; readonly to: number } | undefined {
  const match = RANGE.exec(text);
  if (match === null) return undefined;
  return { from: Number(match[1]), to: Number(match[2]) };
}

/** One step of the group (see the module's doc). Throws `GroupRefused`, changing nothing. */
export function groupStep(
  state: GroupState,
  input: GroupInput,
  now: number,
): GroupStep {
  const run = new Run(state, now);
  run.apply(input);
  return run.finish();
}

class Run {
  state: GroupState;
  readonly logged: GroupEntry[] = [];
  answer: string | undefined;
  withdraw: GroupFloor | undefined;

  constructor(
    state: GroupState,
    readonly now: number,
  ) {
    this.state = state;
  }

  finish(): GroupStep {
    const before = this.state.floor;
    this.pump();
    const after = this.state.floor;
    return {
      state: this.state,
      logged: this.logged,
      ...(after !== undefined && after !== before ? { deliver: after } : {}),
      ...(this.withdraw === undefined ? {} : { withdraw: this.withdraw }),
      ...(this.answer === undefined ? {} : { answer: this.answer }),
    };
  }

  member(agentId: AgentId): GroupMember | undefined {
    return this.state.members.find((one) => one.agentId === agentId);
  }

  handle(agentId: AgentId): string {
    return handleOf(this.state.members, agentId);
  }

  log(entry: DistributiveOmit<GroupEntry, "n" | "at">): GroupEntry {
    const full = {
      ...entry,
      n: this.state.log.length + 1,
      at: this.now,
    } as GroupEntry;
    this.state = { ...this.state, log: [...this.state.log, full] };
    this.logged.push(full);
    return full;
  }

  note(text: string): void {
    this.log({ kind: "note", text });
  }

  apply(input: GroupInput): void {
    switch (input.kind) {
      case "person":
        return this.person(input.text, input.order, input.drawn);
      case "ask":
        return this.ask(input.by, input.handles);
      case "written":
        return this.written(input.agentId, input.receipt, input.context);
      case "answered":
        return this.answered(input.agentId, input.words);
      case "failed":
        return this.failed(input.agentId, input.reason);
      case "skip":
        return this.skip();
      case "continue":
        return this.continueHeld(input.by);
      case "stop":
        return this.stopHeld();
      case "join":
        return this.join(input.agentId, input.handle, input.cli);
      case "leave":
        return this.leave(input.agentId, input.reason);
      case "rename":
        return this.rename(input.agentId, input.handle);
      case "note":
        return this.note(input.text);
      case "budget":
        if (!isWhole(input.budget, 0))
          throw new GroupRefused(
            "ラウンドの予算は 0 以上の整数にしてください。何も変えていません。",
          );
        this.state = { ...this.state, budget: input.budget };
        return;
    }
  }

  person(text: string, order: readonly AgentId[], drawn: boolean): void {
    if (text.trim() === "")
      throw new GroupRefused("メッセージが空です。何も送っていません。");
    if (new Set(order).size !== order.length)
      throw new GroupRefused(
        "同じメンバーが宛先に 2 回入っています。1 回だけにしてください。何も送っていません。",
      );
    for (const agentId of order) this.memberOf(agentId);
    // To nobody: said, and whatever goes on goes on.
    if (order.length === 0) {
      this.log({ kind: "person", text, to: [], drawn: false });
      return;
    }
    // A new round: what 指名 left queued or held goes to the person.
    const leftover = this.state.queue.filter((due) => due.why.kind === "ask");
    const held = [
      ...this.state.held,
      ...leftover.map(
        (due): GroupHeld => ({
          agentId: due.agentId,
          by: due.why.kind === "ask" ? due.why.by : "",
        }),
      ),
    ];
    const entry = this.log({
      kind: "person",
      text,
      to: order.map((agentId) => this.handle(agentId)),
      drawn,
    });
    const kept = this.state.queue.filter((due) => due.why.kind === "person");
    const queue = [
      ...kept,
      ...order
        .filter((agentId) => !kept.some((due) => due.agentId === agentId))
        .map(
          (agentId): GroupDue => ({
            agentId,
            why: { kind: "person", n: entry.n },
          }),
        ),
    ];
    this.state = {
      ...this.state,
      round: { id: this.state.round.id + 1, left: this.state.budget },
      queue,
      held,
    };
    if (leftover.length > 0)
      this.note(
        `前のラウンドの指名 (${leftover.map((due) => this.handle(due.agentId)).join(", ")}) は${MASTER_DECIDES_ON}`,
      );
  }

  ask(by: AgentId | undefined, handles: readonly string[]): void {
    const caller = by === undefined ? undefined : this.member(by);
    if (caller === undefined) throw new GroupRefused(NOT_A_MEMBER);
    const floor = this.state.floor;
    if (
      floor === undefined ||
      floor.agentId !== caller.agentId ||
      floor.stage !== "written"
    )
      throw new GroupRefused(
        `group ask は、自分のグループの番の中でだけ使えます (「${groupRange("…", "…")}」で始まるメッセージを受け取ったターン)。誰も指名していません。`,
      );
    if (handles.length === 0)
      throw new GroupRefused(
        "指名するメンバーのハンドルがありません。1 つ以上付けてください。誰も指名していません。",
      );
    const named: GroupMember[] = [];
    for (const handle of handles) {
      const member = this.state.members.find((one) => one.handle === handle);
      if (member === undefined)
        throw new GroupRefused(
          `${handle} はこのグループのメンバーではありません (メンバー: ${this.state.members.map((one) => one.handle).join(", ")})。誰も指名していません。`,
        );
      if (member.agentId === caller.agentId)
        throw new GroupRefused(
          "自分は指名できません。このターンの最後のテキストが、あなたの発言になります。誰も指名していません。",
        );
      if (!named.includes(member)) named.push(member);
    }
    this.answer = this.nominate(floor, named).join("\n");
  }

  /** `named` given a turn after the floor's, within the round's budget: what comes of each, one line each. */
  nominate(floor: GroupFloor, named: readonly GroupMember[]): string[] {
    const lines: string[] = [];
    let asked = floor.asked;
    let left = this.state.round.left;
    for (const member of named) {
      const held = (why: string) =>
        `保留: ${why}。${member.handle} が発言するかはマスターが決めます。`;
      const due =
        this.state.queue.some((one) => one.agentId === member.agentId) ||
        asked.some((one) => one.agentId === member.agentId && !one.held);
      if (due) {
        lines.push(
          `${member.handle} の番は、このラウンドにもうあります。あなたの発言はその番に届きます。`,
        );
        continue;
      }
      if (floor.round !== this.state.round.id) {
        asked = [...asked, { agentId: member.agentId, held: true }];
        lines.push(held("あなたの番が始まったあとに、マスターが発言しました"));
        continue;
      }
      if (left > 0) {
        left -= 1;
        asked = [...asked, { agentId: member.agentId, held: false }];
        lines.push(
          `予約: ${member.handle} はあなたの番のあとに発言します (ラウンドの予算の残り ${String(left)})。`,
        );
        continue;
      }
      if (!asked.some((one) => one.agentId === member.agentId))
        asked = [...asked, { agentId: member.agentId, held: true }];
      lines.push(held("このラウンドの予算を使い切りました"));
    }
    this.state = {
      ...this.state,
      round: { ...this.state.round, left },
      floor: { ...floor, asked },
    };
    return lines;
  }

  written(
    agentId: AgentId,
    receipt: number | undefined,
    context: string | undefined,
  ): void {
    const floor = this.floorOf(agentId);
    this.state = {
      ...this.state,
      floor: {
        ...floor,
        stage: "written",
        ...(receipt === undefined ? {} : { receipt }),
      },
      members: this.state.members.map((one) =>
        one.agentId === agentId && context !== undefined
          ? { ...one, rulesIn: context }
          : one,
      ),
    };
  }

  answered(agentId: AgentId, words: string | undefined): void {
    // Whom its 発言 mentions is asked, as by `group ask` during the turn.
    const others = this.state.members.filter((one) => one.agentId !== agentId);
    const { agentIds, everyone } = mentionsIn(words ?? "", others);
    this.nominate(
      this.floorOf(agentId),
      everyone
        ? others
        : agentIds.map((id) => others.find((one) => one.agentId === id)!),
    );
    const floor = this.floorOf(agentId);
    const sameRound = floor.round === this.state.round.id;
    const queued = sameRound
      ? floor.asked.filter((one) => !one.held).map((one) => one.agentId)
      : [];
    const held = floor.asked
      .filter((one) => one.held || !sameRound)
      .map((one) => one.agentId);
    const by = this.handle(agentId);
    this.log({
      kind: "said",
      agentId,
      handle: by,
      text: words ?? "",
      asked: queued.map((one) => this.handle(one)),
    });
    this.state = {
      ...this.state,
      members: this.state.members.map((one) =>
        one.agentId === agentId ? { ...one, cursor: floor.upTo + 1 } : one,
      ),
      queue: [
        ...this.state.queue,
        ...queued.map(
          (one): GroupDue => ({ agentId: one, why: { kind: "ask", by } }),
        ),
      ],
      held: [
        ...this.state.held,
        ...held.map((one): GroupHeld => ({ agentId: one, by })),
      ],
      floor: undefined,
    };
    if (held.length > 0)
      this.note(
        `${by} の指名 (${held.map((one) => this.handle(one)).join(", ")}) は${sameRound ? "このラウンドの枠を使い切ったため" : "マスターがその後に書いたため"}${MASTER_DECIDES_ON}`,
      );
  }

  failed(agentId: AgentId, why: string): void {
    const floor = this.floorOf(agentId);
    this.dropFloor(floor, `${this.handle(agentId)} の番は失敗しました: ${why}`);
  }

  /** The floor ends with nothing handed over; what its 指名 took is given back. */
  dropFloor(floor: GroupFloor, words: string): void {
    const queued = floor.asked.filter((one) => !one.held);
    this.state = {
      ...this.state,
      round:
        floor.round === this.state.round.id
          ? {
              ...this.state.round,
              left: this.state.round.left + queued.length,
            }
          : this.state.round,
      floor: undefined,
    };
    this.note(
      floor.asked.length === 0
        ? words
        : `${words} (指名 ${floor.asked.map((one) => this.handle(one.agentId)).join(", ")} は取り消し)`,
    );
  }

  skip(): void {
    const floor = this.state.floor;
    if (floor === undefined)
      throw new GroupRefused(
        "いまは誰の番でもありません。何も変えていません。",
      );
    if (floor.stage !== "queued")
      throw new GroupRefused(
        `${this.handle(floor.agentId)} はもう答えているので、番を飛ばせません。止めるなら、そのエージェントのペーンで止めてください。`,
      );
    this.withdraw = floor;
    this.dropFloor(
      floor,
      `マスターが ${this.handle(floor.agentId)} の番を飛ばしました。`,
    );
  }

  continueHeld(by: number): void {
    if (!isWhole(by, 1))
      throw new GroupRefused(
        "続ける数は 1 以上の整数にしてください。何も変えていません。",
      );
    if (this.state.held.length === 0) throw new GroupRefused(NO_FLOOR_ASKED);
    let left = this.state.round.left + by;
    const queue = [...this.state.queue];
    const held: GroupHeld[] = [];
    for (const one of this.state.held) {
      if (queue.some((due) => due.agentId === one.agentId)) continue;
      if (left === 0) {
        held.push(one);
        continue;
      }
      left -= 1;
      queue.push({ agentId: one.agentId, why: { kind: "ask", by: one.by } });
    }
    this.state = {
      ...this.state,
      round: { ...this.state.round, left },
      queue,
      held,
    };
    this.note(`マスターが議論を続けました (+${String(by)})。`);
  }

  stopHeld(): void {
    if (this.state.held.length === 0) throw new GroupRefused(NO_FLOOR_ASKED);
    const gone = this.state.held.map(
      (one) => `${one.by} → ${this.handle(one.agentId)}`,
    );
    this.state = { ...this.state, held: [] };
    this.note(`マスターが保留中の指名を打ち切りました (${gone.join(", ")})。`);
  }

  join(agentId: AgentId, handle: string, cli: AgentProfileKind): void {
    if (this.member(agentId) !== undefined)
      throw new GroupRefused(`${handle} はもうグループにいます。`);
    this.checkHandle(handle);
    this.state = {
      ...this.state,
      members: [
        ...this.state.members,
        // The whole log: it knows no less than the others.
        { agentId, handle, kind: cli, cursor: 1 },
      ],
    };
    this.note(`${handle} がグループに参加しました。`);
  }

  memberOf(agentId: AgentId): GroupMember {
    const member = this.member(agentId);
    if (member === undefined)
      throw new GroupRefused(
        `エージェント ${agentId} はこのグループのメンバーではありません。何も変えていません。`,
      );
    return member;
  }

  /** Out of all that names a member: whom the floor's turn has asked, too. */
  leave(agentId: AgentId, why: string): void {
    const member = this.memberOf(agentId);
    const floor = this.state.floor;
    if (floor?.agentId === agentId) {
      if (floor.stage === "queued") this.withdraw = floor;
      this.dropFloor(
        floor,
        `${member.handle} の番は終わりませんでした: ${why}`,
      );
    }
    const others = <T extends { readonly agentId: AgentId }>(
      all: readonly T[],
    ): readonly T[] => all.filter((one) => one.agentId !== agentId);
    const left = this.state.floor;
    this.state = {
      ...this.state,
      members: others(this.state.members),
      queue: others(this.state.queue),
      held: others(this.state.held),
      ...(left === undefined
        ? {}
        : { floor: { ...left, asked: others(left.asked) } }),
    };
    this.note(`${member.handle} がグループを抜けました (${why})。`);
  }

  rename(agentId: AgentId, handle: string): void {
    const member = this.memberOf(agentId);
    if (member.handle === handle) return;
    this.checkHandle(handle);
    const by = (one: string) => (one === member.handle ? handle : one);
    const renamed = <T extends GroupDue>(due: T): T =>
      due.why.kind === "ask"
        ? { ...due, why: { kind: "ask", by: by(due.why.by) } }
        : due;
    const { floor } = this.state;
    this.state = {
      ...this.state,
      members: this.state.members.map((one) =>
        one.agentId === agentId ? { ...one, handle } : one,
      ),
      held: this.state.held.map((one) => ({ ...one, by: by(one.by) })),
      queue: this.state.queue.map(renamed),
      ...(floor === undefined ? {} : { floor: renamed(floor) }),
    };
    this.note(`${member.handle} のハンドルを ${handle} に変えました。`);
  }

  checkHandle(handle: string): void {
    const problem = handleProblem(handle);
    if (problem !== undefined) throw new GroupRefused(problem);
    if (this.state.members.some((one) => one.handle === handle))
      throw new GroupRefused(
        `ハンドル ${handle} は、ほかのメンバーが使っています。別のハンドルを付けてください。`,
      );
  }

  floorOf(agentId: AgentId): GroupFloor {
    const floor = this.state.floor;
    if (floor?.agentId !== agentId) throw new GroupRefused(noFloorOf(agentId));
    return floor;
  }

  /** The floor free and a turn due: hand out the first. */
  pump(): void {
    if (this.state.floor !== undefined) return;
    const [next, ...rest] = this.state.queue;
    if (next === undefined) return;
    this.state = {
      ...this.state,
      queue: rest,
      floor: {
        agentId: next.agentId,
        why: next.why,
        round: this.state.round.id,
        upTo: this.state.log.length,
        stage: "queued",
        asked: [],
        since: this.now,
      },
    };
  }
}
