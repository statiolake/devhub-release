/**
 * The metadata (`model/agentMeta.ts`) of the Agents that ran each CLI session,
 * kept after the Agent is stopped or closed.
 *
 * An orchestrating agent tags the agents it starts (`parent=<id>`,
 * `issue=123`) and later wants the work back: the Agent was stopped or
 * closed, its conversation is still in the CLI's own store, and
 * `devhub --tell session list --meta parent=<id>` finds it there. So DevHub
 * writes down, per session, the pairs and the name the Agent last had, and a
 * new Agent that goes on with the session (`agent resume`, New Agent's
 * earlier sessions, Reopen Closed, `/resume`) is given them back.
 *
 * Kept in a file of its own beside `state.json` (`session-meta.json`,
 * `main/agent/conversation/sessionMetaFile.ts`): versioned, replaced whole
 * by a rename, and an entry that does not read is left out, and said, rather
 * than refusing the file (`stateReading.ts`). A session is named by its CLI's kind and its id
 * together, as `sessionNames.ts` names one.
 *
 * Bounded: at most `SESSION_META_LIMIT` sessions, the most recently written
 * kept; and a session nothing has written for `SESSION_META_MAX_AGE_MS` is
 * forgotten. A session with no pairs left has no entry.
 */

import { isRecord } from "./record.js";
import type { SessionId } from "./ids.js";
import type { SessionNameKind } from "./agentProfile.js";
import { NO_META, withMeta, type AgentMeta } from "./agentMeta.js";
import { isModelName } from "./agentModel.js";
import { failureText } from "./failure.js";
import { cliSession, sessionNameKind } from "./sessionNames.js";
import {
  storedAgentName,
  checked,
  defaulted,
  entriesOf,
  mending,
  number,
  object,
  optional,
  record,
  refuseState,
  text,
  yesOrNo,
  type Mend,
  type Read,
} from "./stateReading.js";

/** How many sessions' metadata is remembered. The least recently written goes first. */
export const SESSION_META_LIMIT = 500;
/** A session's entry nothing has written for this long is forgotten. */
export const SESSION_META_MAX_AGE_DAYS = 180;
export const SESSION_META_MAX_AGE_MS =
  SESSION_META_MAX_AGE_DAYS * 24 * 60 * 60 * 1000;
/** The file's version. */
export const SESSION_META_VERSION = 1;

export interface SessionMetaRecord {
  readonly kind: SessionNameKind;
  /** Claude's session id, Codex's thread id. */
  readonly session: SessionId;
  /** The pairs the Agent had; empty only when it was `managed` or chose a `model`. */
  readonly meta: AgentMeta;
  /** The Agent was under the orchestrator's management (`Agent.managed`). */
  readonly managed?: true;
  /**
   * The model the Agent ran on over its profile's own (`agentModel.ts`):
   * what a resume of the session is started on again.
   */
  readonly model?: string;
  /** The name the Agent had when this was written. */
  readonly name?: string;
  /** That name was given by a person (`Agent.named`), not DevHub's label. */
  readonly named?: boolean;
  /** When it was written, in ms since the epoch. */
  readonly at: number;
}

/** The records kept: none older than the age limit, at most the limit, newest first. */
export function boundedSessionMeta(
  records: readonly SessionMetaRecord[],
  now: number,
): SessionMetaRecord[] {
  return records
    .filter((record) => now - record.at <= SESSION_META_MAX_AGE_MS)
    .sort((a, b) => b.at - a.at)
    .slice(0, SESSION_META_LIMIT);
}

/**
 * `records` with `record` in place of the session's earlier entry (or with
 * none, when its meta is empty), bounded. The same list back when nothing
 * would change but the time, so a caller can tell whether to save.
 */
export function rememberSessionMeta(
  records: readonly SessionMetaRecord[],
  record: SessionMetaRecord,
): readonly SessionMetaRecord[] {
  const earlier = sessionMetaOf(records, record.kind, record.session);
  const empty =
    Object.keys(record.meta).length === 0 &&
    record.managed !== true &&
    record.model === undefined;
  if (earlier === undefined && empty) return records;
  if (
    earlier !== undefined &&
    !empty &&
    sameMeta(earlier.meta, record.meta) &&
    (earlier.managed ?? false) === (record.managed ?? false) &&
    earlier.model === record.model &&
    earlier.name === record.name &&
    (earlier.named ?? false) === (record.named ?? false)
  )
    return records;
  const rest = records.filter(
    (each) => !(each.kind === record.kind && each.session === record.session),
  );
  return boundedSessionMeta(empty ? rest : [record, ...rest], record.at);
}

/** The entry of `session`, if it has one. */
export function sessionMetaOf(
  records: readonly SessionMetaRecord[],
  kind: SessionNameKind,
  session: SessionId,
): SessionMetaRecord | undefined {
  return records.find((each) => each.kind === kind && each.session === session);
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

const ENTRY = "止めたセッションの記録の 1 件";

const sessionEntry = record({
  kind: sessionNameKind,
  session: cliSession,
  meta: readMeta,
  managed: optional(
    defaulted(yesOrNo, undefined, "止めたセッションの管理の印"),
  ),
  model: optional(
    defaulted(
      checked(text, isModelName, "a model's name"),
      undefined,
      "止めたセッションのモデル",
    ),
  ),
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
  if (version !== SESSION_META_VERSION)
    throw new SessionMetaRefused(`its version is ${JSON.stringify(version)}`);
  if (!Array.isArray(sessions))
    throw new SessionMetaRefused("its sessions are not a list");
  const records = new Map<string, SessionMetaRecord>();
  for (const entry of sessionEntries("sessions", sessions, mends)) {
    const { kind, session, meta, managed, model, name, named, at } = entry;
    // Nothing is kept of a session of which nothing is said.
    if (meta === undefined && managed !== true && model === undefined) continue;
    const key = `${kind}\u0000${session}`;
    if (records.has(key)) {
      mends.push({
        what: ENTRY,
        reason: `two entries are of the ${kind} session ${session}`,
        how: "out",
      });
      continue;
    }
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
