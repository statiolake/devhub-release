/**
 * What DevHub keeps of each CLI session once the Agent that ran it is stopped
 * or closed: the name a person gave the Agent, its metadata
 * (`model/agentMeta.ts`), and the model it ran on.
 *
 * A person names an Agent to tell it from the rest, and the conversation it
 * held outlives it: the session is still in the CLI's own store, and the
 * resume lists lead with the name instead of the CLI's title or first prompt.
 * An orchestrating agent tags the agents it starts (`parent=<id>`,
 * `issue=123`) and finds the work again by the pairs (`devhub --tell session
 * list --meta parent=<id>`). A new Agent that goes on with the session
 * (`agent resume`, New Agent's earlier sessions, Reopen Closed, `/resume`) is
 * given both back (`givenBack`).
 *
 * Kept in a file of its own beside `state.json` (`session-meta.json`,
 * `main/agent/conversation/sessionMetaFile.ts`): versioned, replaced whole
 * by a rename, and an entry that does not read is left out, and said, rather
 * than refusing the file (`stateReading.ts`). A session is named by its CLI's
 * kind and its id together: the stores are separate, and nothing stops two
 * ids being spelled the same.
 *
 * A name a person gave stays: it goes only for another a person gives, or as
 * the oldest of more than `SESSION_NAMES_LIMIT`. The rest is bounded: at most
 * `SESSION_META_LIMIT` sessions, the most recently written kept, and none that
 * nothing has written for `SESSION_META_MAX_AGE_MS`. A session of which there
 * is neither has no entry.
 */

import type { Agent } from "./agent.js";
import type { CliSession } from "./draft.js";
import { isRecord } from "./record.js";
import { isSessionId, type SessionId } from "./ids.js";
import { FOLLOWED, type SessionNameKind } from "./agentProfile.js";
import { NO_META, withMeta, type AgentMeta } from "./agentMeta.js";
import { failureText } from "./failure.js";
import { isOwnSession, resumedMeta } from "./ownSessions.js";
import {
  storedAgentName,
  checked,
  defaulted,
  entriesOf,
  memberOf,
  mending,
  notesOf,
  number,
  object,
  optional,
  record,
  refuseState,
  text,
  yesOrNo,
  type Mend,
  type Read,
  type ReadBy,
  modelName,
} from "./stateReading.js";
import { DAY_MS } from "./clock.js";

/** A session's id, checked as the one a CLI is started on is. */
export const cliSession = checked(text, isSessionId, "a session's id");

/** Which CLI a session is of. */
const sessionNameKind = memberOf(FOLLOWED);

/** How many sessions a person named are remembered. The oldest goes first. */
export const SESSION_NAMES_LIMIT = 1000;
/** How many sessions' metadata is remembered. The least recently written goes first. */
export const SESSION_META_LIMIT = 500;
/** A session's entry nothing has written for this long is forgotten. */
export const SESSION_META_MAX_AGE_DAYS = 180;
export const SESSION_META_MAX_AGE_MS = SESSION_META_MAX_AGE_DAYS * DAY_MS;
/**
 * The file's version. 2: a session may have a name alone, which a DevHub of
 * version 1 would leave out at its next write. Version 1 reads as it is.
 */
export const SESSION_META_VERSION = 2;

export interface SessionMetaRecord {
  readonly kind: SessionNameKind;
  /** Claude's session id, Codex's thread id. */
  readonly session: SessionId;
  /** The pairs the Agent had. */
  readonly meta: AgentMeta;
  /** The Agent was under the orchestrator's management (`Agent.managed`). */
  readonly managed?: true;
  /**
   * The model the Agent ran on over its profile's own (`agentModel.ts`):
   * what a resume of the session is started on again.
   */
  readonly model?: string;
  /** The last name a person gave an Agent on it (`named`), else the label its Agent had. */
  readonly name?: string;
  readonly named?: true;
  /** When it was written, in ms since the epoch. */
  readonly at: number;
}

/** Whether `record` is of that session: ids are unique in their CLI alone. */
const isOf = (
  record: Pick<SessionMetaRecord, "kind" | "session">,
  { cli, session }: CliSession,
): boolean => record.kind === cli && record.session === session;

/** Whether anything but a name is said of the session. */
const saysMore = (record: SessionMetaRecord): boolean =>
  Object.keys(record.meta).length > 0 ||
  record.managed === true ||
  record.model !== undefined;

/** Whether a person named the session. The step DevHub calls one of its own sessions by is no name of theirs. */
const isNamed = (record: SessionMetaRecord): boolean =>
  record.named === true && !isOwnSession(record.meta);

/**
 * The records kept, newest first: whole, while within the bounds of what is
 * said of a session; past them its name alone, where a person gave it one,
 * within the bound of the names.
 */
export function boundedSessionMeta(
  records: readonly SessionMetaRecord[],
  now: number,
): SessionMetaRecord[] {
  let whole = 0;
  let names = 0;
  return [...records]
    .sort((a, b) => b.at - a.at)
    .flatMap((record): SessionMetaRecord[] => {
      const named = isNamed(record) && names < SESSION_NAMES_LIMIT;
      if (named) names += 1;
      if (
        saysMore(record) &&
        whole < SESSION_META_LIMIT &&
        now - record.at <= SESSION_META_MAX_AGE_MS
      ) {
        whole += 1;
        return [record];
      }
      if (!named) return [];
      const { kind, session, name, at } = record;
      return [
        {
          kind,
          session,
          meta: NO_META,
          ...(name === undefined ? {} : { name }),
          named: true,
          at,
        },
      ];
    });
}

/**
 * `records` with `record` in place of the session's earlier entry (or with
 * none, when nothing is said of it), bounded. A name a person gave stands
 * where `record` has only a label. The same list back when nothing would
 * change but the time, so a caller can tell whether to save.
 */
export function rememberSessionMeta(
  records: readonly SessionMetaRecord[],
  record: SessionMetaRecord,
): readonly SessionMetaRecord[] {
  const of = { cli: record.kind, session: record.session };
  const earlier = sessionMetaOf(records, of);
  const next: SessionMetaRecord =
    record.named !== true && earlier?.name !== undefined && isNamed(earlier)
      ? { ...record, name: earlier.name, named: true }
      : record;
  const empty = !saysMore(next) && !isNamed(next);
  if (earlier === undefined && empty) return records;
  if (
    earlier !== undefined &&
    !empty &&
    sameMeta(earlier.meta, next.meta) &&
    earlier.managed === next.managed &&
    earlier.model === next.model &&
    earlier.name === next.name &&
    earlier.named === next.named
  )
    return records;
  const rest = records.filter((each) => !isOf(each, of));
  return boundedSessionMeta(empty ? rest : [next, ...rest], next.at);
}

/** What an Agent that goes on with a session is given back of it. */
export interface GivenBack extends Pick<SessionMetaRecord, "name" | "meta"> {
  readonly managed: boolean;
}

/** Whether `agent` has neither pairs nor the managed flag: only then is it given back a session's (`givenBack`). */
export function hasNoneOfItsOwn(
  agent: Pick<Agent, "meta" | "managed">,
): boolean {
  return Object.keys(agent.meta).length === 0 && !agent.managed;
}

/**
 * What `agent`, gone on with the session `record` is of, is given back: the
 * name when nobody named it itself, the pairs and the managed flag when it has
 * neither (but not the mark of a session DevHub ran for itself, `resumedMeta`).
 * Undefined: nothing.
 */
export function givenBack(
  record: SessionMetaRecord | undefined,
  agent: Pick<Agent, "named" | "meta" | "managed">,
): GivenBack | undefined {
  if (record === undefined) return undefined;
  const name = record.named === true && !agent.named ? record.name : undefined;
  const bare = hasNoneOfItsOwn(agent);
  if (name === undefined && !bare) return undefined;
  return {
    ...(name === undefined ? {} : { name }),
    meta: bare ? resumedMeta(record.meta) : NO_META,
    managed: bare && record.managed === true,
  };
}

/** The entry of `session`, if it has one. */
export function sessionMetaOf(
  records: readonly SessionMetaRecord[],
  session: CliSession,
): SessionMetaRecord | undefined {
  return records.find((each) => isOf(each, session));
}

/** Whether two sets of pairs are the same pairs. */
export function sameMeta(a: AgentMeta, b: AgentMeta): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => b[key] === a[key])
  );
}

/** The file's text for `records`. */
export function encodeSessionMeta(
  records: readonly SessionMetaRecord[],
): string {
  return `${JSON.stringify({
    version: SESSION_META_VERSION,
    sessions: records.map((record) => ({
      kind: record.kind,
      session: record.session,
      meta: record.meta,
      ...(record.managed === true ? { managed: true } : {}),
      ...(record.model === undefined ? {} : { model: record.model }),
      ...(record.name === undefined ? {} : { name: record.name }),
      ...(record.named === true ? { named: true } : {}),
      at: record.at,
    })),
  })}\n`;
}

/** What is wrong with the file as a whole (not with one entry of it). */
export class SessionMetaRefused extends Error {}

const PAIRS = "エージェントのメタデータ";

/**
 * An Agent's pairs as a file has them, in `state.json` and here: each that
 * reads, up to the limit; undefined for none. A pair that does not read is left
 * out in a state of this process too: it is somebody's note about an Agent, and
 * not something the Agent needs to run.
 */
export const readMeta: Read<Record<string, string> | undefined> = (
  where,
  value,
  mends = [],
) =>
  mending(
    mends,
    { what: PAIRS, how: "out" },
    () => {
      let meta: AgentMeta = NO_META;
      for (const [key, entry] of Object.entries(object(where, value)))
        meta = mending(
          mends,
          { what: `${PAIRS}「${key}」`, how: "out" },
          () => {
            const at = `${where}.${key}`;
            const said = text(at, entry);
            try {
              return withMeta(meta, key, said);
            } catch (error) {
              return refuseState(`${at}: ${failureText(error)}`);
            }
          },
          () => meta,
        );
      return Object.keys(meta).length === 0 ? undefined : { ...meta };
    },
    () => undefined,
  );

/** A session's name as `state.json` had it (`session_names`). */
const namedSession = record({
  kind: sessionNameKind,
  session: cliSession,
  name: storedAgentName,
  at: number,
});
export type NamedSession = ReadBy<typeof namedSession>;

/** The `session_names` of a `state.json` of before the names were kept here. */
export const namedSessions = notesOf(
  namedSession,
  SESSION_NAMES_LIMIT,
  "会話に付けた名前",
);

/**
 * `records` with the names an older `state.json` has: each is its session's,
 * unless a person named the session here since. The same list back when they
 * are all here already.
 */
export function withNamedSessions(
  records: readonly SessionMetaRecord[],
  names: readonly NamedSession[],
  now: number,
): readonly SessionMetaRecord[] {
  // Oldest first: of two of one session, the newer is said last.
  const next = [...names]
    .sort((a, b) => a.at - b.at)
    .reduce<readonly SessionMetaRecord[]>(
      (kept, { kind, session, name, at }) => {
        const here = sessionMetaOf(kept, { cli: kind, session });
        if (here?.named === true && (here.name === name || here.at >= at))
          return kept;
        return [
          {
            ...(here ?? { kind, session, meta: NO_META }),
            name,
            named: true as const,
            at: Math.max(at, here?.at ?? at),
          },
          ...kept.filter((one) => one !== here),
        ];
      },
      records,
    );
  return next === records ? records : boundedSessionMeta(next, now);
}

/** What the file holds, as a notice of it calls it. */
export const SESSION_RECORDS = "止めたセッションの記録";
const ENTRY = `${SESSION_RECORDS}の 1 件`;

const sessionEntry = record({
  kind: sessionNameKind,
  session: cliSession,
  meta: readMeta,
  managed: optional(
    defaulted(yesOrNo, undefined, "止めたセッションの管理の印"),
  ),
  model: optional(defaulted(modelName, undefined, "止めたセッションのモデル")),
  name: optional(storedAgentName),
  named: optional(defaulted(yesOrNo, undefined, "止めたセッションの名前の印")),
  at: number,
});

const sessionEntries = entriesOf(sessionEntry, () => ENTRY);

/**
 * The file's records, bounded at `now`. Throws `SessionMetaRefused` for a
 * file that is not this kind of file (or another version of it); what of an
 * entry does not read is left out, and is in `mends`.
 */
export function decodeSessionMeta(
  value: unknown,
  now: number,
  mends: Mend[],
): SessionMetaRecord[] {
  if (!isRecord(value)) throw new SessionMetaRefused("it is not an object");
  const { version, sessions } = value as Record<string, unknown>;
  if (version !== 1 && version !== SESSION_META_VERSION)
    throw new SessionMetaRefused(`its version is ${JSON.stringify(version)}`);
  if (!Array.isArray(sessions))
    throw new SessionMetaRefused("its sessions are not a list");
  const records = new Map<string, SessionMetaRecord>();
  for (const entry of sessionEntries("sessions", sessions, mends)) {
    const { kind, session, meta, managed, model, name, named, at } = entry;
    const key = `${kind}\u0000${session}`;
    if (records.has(key)) {
      mends.push({
        what: ENTRY,
        reason: `two entries are of the ${kind} session ${session}`,
        how: "out",
      });
      continue;
    }
    // One of which nothing is said is not kept (`boundedSessionMeta`).
    records.set(key, {
      kind,
      session,
      meta: meta ?? NO_META,
      ...(managed === true ? { managed: true } : {}),
      ...(model === undefined ? {} : { model }),
      ...(name === undefined ? {} : { name }),
      ...(named === true ? { named: true } : {}),
      at,
    });
  }
  return boundedSessionMeta([...records.values()], now);
}
