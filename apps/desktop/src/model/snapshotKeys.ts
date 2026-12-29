/**
 * The keys an earlier DevHub kept in `state.json` as plain text, in the launch
 * snapshot of an Agent: moved into the secret store at a start, and an Agent
 * whose key could not be, held.
 */

import { SETTINGS_FILE_NAME } from "./workspaceSettings.js";
import { CANONICAL_UUID, type AgentId } from "./ids.js";
import { sha256Hex } from "./sha256.js";
import { withoutStop } from "./cutText.js";
import {
  namesOfMachine,
  machineIdOf,
  type AgentOnMachine,
} from "./machineId.js";
import { failureText } from "./failure.js";
import {
  plaintextSecrets,
  SECRET_ARGUMENT_VARIABLES,
  secretRuleSentence,
  plaintextNames,
} from "./profileSecrets.js";
import { Refusal } from "./refusal.js";
import {
  devhubRef,
  isSecretName,
  DEFAULT_NAMESPACE,
  secretRef,
  SECRETS_PAGE,
  type DevhubRef,
} from "./secretRef.js";
import {
  markStarting,
  recordedName,
  type AgentStateRecord,
  type PersistedAppState,
} from "./stateRecord.js";
import { machineCalled } from "./machineName.js";

/**
 * What of an Agent's launch snapshot (`profile_env`, `profile_args`) gives a
 * key as plain text, by the rule a profile is refused by (`plaintextSecrets`:
 * an empty value takes an inherited key away, and is no key).
 */
function snapshotPlaintext(
  record: AgentStateRecord,
): ReturnType<typeof plaintextSecrets> {
  return plaintextSecrets({
    env: record.profile_env ?? {},
    args: record.profile_args ?? [],
  });
}

/**
 * Whether a record still gives a key as plain text: one whose key could not
 * be moved into the secret store at this start (`startState`). It is held:
 * not brought back, its session and host files left as they are, and the
 * record kept in the file as it was, key and all, until a later start moves
 * the key.
 */
export function heldSnapshot(record: AgentStateRecord): boolean {
  const found = snapshotPlaintext(record);
  return found.variables.length > 0 || found.arguments.length > 0;
}

/** The ids of the Agents `state` holds (`heldSnapshot`). */
export function heldAgentIds(state: PersistedAppState): AgentId[] {
  return state.workspaces.flatMap((workspace) =>
    workspace.agents.filter(heldSnapshot).map((agent) => agent.agent_id),
  );
}

/** What of keys the Agents' snapshots say, as the state has them. */
export interface SnapshotKeysKept {
  /** The references their programs are given (`profile_secret_env`). */
  readonly named: readonly string[];
  /** The Agents held (`heldSnapshot`), by id. */
  readonly held: readonly AgentId[];
}

export function snapshotKeysOf(state: PersistedAppState): SnapshotKeysKept {
  return {
    named: state.workspaces.flatMap((workspace) =>
      workspace.agents.flatMap((agent) =>
        Object.values(agent.profile_secret_env ?? {}),
      ),
    ),
    held: heldAgentIds(state),
  };
}

/** As much of DevHub's secret store as moving a snapshot's key takes. */
export interface SnapshotKeyStore {
  /** `Keychain` or `file`, for the notice. */
  readonly label: string;
  set(ref: DevhubRef, value: string): Promise<void>;
}

/** How the name of every secret of an Agent's snapshot begins. */
const OF_AGENT = "agent";
const secretOf = (agentId: AgentId): string =>
  `${OF_AGENT}-${agentId.toLowerCase()}`;

/**
 * The reference in the secret store a snapshot's key is moved to, in
 * `devhub://local/`: the Agent's own, so it never takes the place of a
 * secret the person keeps under a name of theirs, and the same at every
 * start, so a move that stopped half way is made again in place. `what` is
 * the variable; one too long for a secret's name is shortened to a digest.
 */
export function snapshotSecretName(agentId: AgentId, what: string): string {
  const base = secretOf(agentId);
  const plain = `${base}.${what.toLowerCase()}`;
  if (isSecretName(plain)) return devhubRef(DEFAULT_NAMESPACE, plain).uri;
  const digest = sha256Hex(what, 16);
  return devhubRef(DEFAULT_NAMESPACE, `${base}.${digest}`).uri;
}

/**
 * Where a key given as an argument no variable takes is kept
 * (`SECRET_ARGUMENT_VARIABLES`): `arg-` and the flag, so it is never the
 * name of a variable's (`TOKEN` and `--token`).
 */
export function snapshotArgumentSecretName(
  agentId: AgentId,
  flag: string,
): string {
  return devhubRef(
    DEFAULT_NAMESPACE,
    `${secretOf(agentId)}.arg-${flag.replace(/^-+/u, "").toLowerCase()}`,
  ).uri;
}

/** A reference `snapshotSecretName` or `snapshotArgumentSecretName` gives. */
const SNAPSHOT_SECRET = new RegExp(
  `^${devhubRef(DEFAULT_NAMESPACE, OF_AGENT).uri}-(${CANONICAL_UUID})\\.(arg-)?`,
  "u",
);

/** One Agent whose snapshot gave a key as plain text, in words for a notice. */
export interface SnapshotKeyAgent extends AgentOnMachine {
  readonly name: string;
  /** What gave it: `env OPENAI_API_KEY`, `引数 --api-key`. */
  readonly given: readonly string[];
}

interface MovedSnapshotKeys extends SnapshotKeyAgent {
  readonly names: readonly string[];
  readonly unread: readonly string[];
}

interface HeldSnapshotKeys extends SnapshotKeyAgent {
  readonly reason: string;
}

/** What `startState` did with the keys the snapshots gave. */
export interface SnapshotKeyReport {
  /**
   * Moved into the store, each with the names it is kept under there, and
   * of those the ones nothing reads (`unread`: an argument no variable
   * takes, `snapshotArgumentSecretName`).
   */
  readonly moved: readonly MovedSnapshotKeys[];
  /** Not moved (`heldSnapshot`), with why: never the value. */
  readonly held: readonly HeldSnapshotKeys[];
}

/**
 * Move every key an Agent's snapshot gives as plain text into the secret
 * store, and the snapshot over to name it there.
 *
 * A DevHub from before secrets wrote a profile's key into `state.json` with
 * the rest of its env. Each such key is written to the store under the
 * Agent's own name first; only once every one of an Agent's keys is there is
 * its record changed:
 *
 * - a variable leaves `profile_env` for `profile_secret_env`, which its
 *   launches read it from as a profile's `secret_env`;
 * - an argument that gave one is taken out of `profile_args`; where its CLI
 *   documents a variable for it (`SECRET_ARGUMENT_VARIABLES`) that the
 *   snapshot does not set already, the key goes to `profile_secret_env` under
 *   that variable, and a restart has it; else it is kept in the store all the
 *   same (it may be the only copy), and nothing reads it (`unread`).
 *
 * One the store would not take leaves its record as it was (`heldSnapshot`);
 * a key of it already written is written again, under the same name, by the
 * next start's try. Nothing else in a state file holds a profile's env (a
 * closed Agent's record names only its profile).
 */
async function moveSnapshotKeys(
  state: PersistedAppState,
  keys: SnapshotKeyStore | undefined,
): Promise<SnapshotKeyReport> {
  const moved: MovedSnapshotKeys[] = [];
  const held: HeldSnapshotKeys[] = [];
  for (const workspace of state.workspaces) {
    for (const record of workspace.agents) {
      const found = snapshotPlaintext(record);
      const given = plaintextNames(found);
      if (given.length === 0) continue;
      const agent: SnapshotKeyAgent = {
        agentId: record.agent_id,
        machine: machineIdOf(workspace.location),
        name: recordedName(record) ?? record.profile_id,
        given,
      };
      const env = record.profile_env ?? {};
      const taken = new Set([
        ...Object.keys(env),
        ...Object.keys(record.profile_secret_env ?? {}),
      ]);
      const writes: {
        variable: string | undefined;
        name: string;
        value: string;
      }[] = found.variables.map((variable) => ({
        variable,
        name: snapshotSecretName(record.agent_id, variable),
        value: env[variable]!,
      }));
      for (const each of found.arguments) {
        if (each.value === undefined || each.value === "") continue;
        const variable =
          SECRET_ARGUMENT_VARIABLES[record.profile_kind]?.[each.flag];
        if (variable !== undefined && !taken.has(variable)) {
          taken.add(variable);
          writes.push({
            variable,
            name: snapshotSecretName(record.agent_id, variable),
            value: each.value,
          });
        } else {
          writes.push({
            variable: undefined,
            name: snapshotArgumentSecretName(record.agent_id, each.flag),
            value: each.value,
          });
        }
      }
      try {
        if (keys === undefined)
          throw new Refusal("この DevHub にはシークレットの保存先がありません");
        for (const write of writes)
          await keys.set(secretRef(write.name) as DevhubRef, write.value);
      } catch (error: unknown) {
        // The message of the store's own refusal: a name, a size, a path,
        // never what was given to it.
        held.push({
          ...agent,
          reason: failureText(error),
        });
        continue;
      }
      const nextEnv = { ...env };
      const secretEnv = { ...record.profile_secret_env };
      for (const write of writes) {
        if (write.variable === undefined) continue;
        delete nextEnv[write.variable];
        secretEnv[write.variable] = write.name;
      }
      if (record.profile_env !== undefined) record.profile_env = nextEnv;
      if (Object.keys(secretEnv).length > 0)
        record.profile_secret_env = secretEnv;
      if (record.profile_args !== undefined) {
        const drop = new Set<number>();
        for (const each of found.arguments) {
          drop.add(each.at);
          if (!each.joined) drop.add(each.at - 1);
        }
        record.profile_args = record.profile_args.filter(
          (_, index) => !drop.has(index),
        );
      }
      moved.push({
        ...agent,
        names: writes.map((write) => write.name),
        unread: writes
          .filter((write) => write.variable === undefined)
          .map((write) => write.name),
      });
    }
  }
  return { moved, held };
}

/** What `startState` came to: the keys it moved, and the state accepted. */
export interface StateStarted<T> {
  readonly report: SnapshotKeyReport;
  readonly projected: T;
}

/**
 * A run's first write of its state, `markStarting` included, with every key
 * an Agent's snapshot gives as plain text moved into the secret store first
 * (`moveSnapshotKeys`). The file is written twice when one is moved: the
 * store keeps the file it replaces as `.bak`, so the second write is what
 * leaves no copy holding the key. A file with none is written once, as
 * before, and a second start of a moved file finds none.
 *
 * `project` is the run's acceptance of the file (`hydrateModel`), and it
 * comes before the first write: an Agent the domain will not take is left out
 * there, the file kept beside first, and a file DevHub refuses throws out of here with the
 * file and its `.bak` exactly as they were. Starting anyway on an empty model
 * would make the next save write that model over the file, and the one after
 * over its `.bak`: every Workspace gone within seconds. The start ends with
 * the refusal instead (`startingState`).
 */
export async function startState<T>(
  store: { saveState(state: PersistedAppState): Promise<void> },
  state: PersistedAppState,
  keys: SnapshotKeyStore | undefined,
  project: (state: PersistedAppState) => T | Promise<T>,
): Promise<StateStarted<T>> {
  const report = await moveSnapshotKeys(state, keys);
  const projected = await project(state);
  markStarting(state);
  await store.saveState(state);
  if (report.moved.length > 0) await store.saveState(state);
  return { report, projected };
}

/**
 * What the person (and the log) is told of the keys `startState` moved, in
 * one sentence each, for the one notice a start's migration has.
 */
export function movedKeysNotice(
  moved: SnapshotKeyReport["moved"],
  label: string,
): string | undefined {
  if (moved.length === 0) return undefined;
  const each = moved.map(
    (agent) =>
      `エージェント ${agent.name} はキーを平文で渡されて起動していたため（${agent.given.join("、")}）、DevHub がそのキーをシークレットの保存先に移しました（${label}: ${agent.names.join("、")}）。${agent.unread.length === 0 ? "" : `キーを渡していた引数は引数から除きました。${agent.unread.join("、")} を読むものはないので、このエージェントを再起動すると、そのキーなしで始まります。`}`,
  );
  return `${each.join("")}キーは DevHub の状態ファイルとそのバックアップから取り除きました。${secretRuleSentence()}`;
}

/** The standing notice of an Agent `startState` held (`heldSnapshot`). */
export function heldKeyNotice(
  agent: SnapshotKeyReport["held"][number],
  /** Its PTY's name (`ptyName`). */
  pty: string,
): string {
  return `エージェント ${agent.name} が平文で渡されていたキー（${agent.given.join("、")}）を、シークレットの保存先に移せませんでした: ${withoutStop(agent.reason)}。このためエージェントは戻さず、キーは DevHub の状態ファイルに残っています。DevHub は起動のたびにもう一度試します。動いているプログラム（${machineCalled(namesOfMachine(agent.machine), "の")} ${pty}）を DevHub の掃除が終わらせることはありませんが、ターミナルのソケットを変えると終わります。ワークスペースを閉じると、このエージェントとキーの記録は破棄されます。`;
}

/** What is said when a held Agent's record goes with its Workspace. */
export function droppedHeldNotice(agentIds: readonly AgentId[]): string {
  return `キーをシークレットの保存先に移せずに DevHub が止めていたエージェント ${agentIds.join("、")} は、ワークスペースとともになくなりました。DevHub はこのエージェントもキーの記録も、もう持っていません。`;
}

/**
 * The held Agents (`heldSnapshot`) of `before` that `after` no longer has:
 * a save that left them out (their Workspace is gone).
 */
export function droppedHeldAgents(
  before: PersistedAppState,
  after: PersistedAppState,
): AgentId[] {
  const kept = new Set(heldAgentIds(after));
  return heldAgentIds(before).filter((id) => !kept.has(id));
}

/**
 * What of the store's references `snapshotSecretName` gave is no longer wanted:
 * - `remove`: a variable's, no snapshot (`kept.named`) or
 *   profile (`referenced`) names any more: its Agent is gone, or was held
 *   when it was written (the next try writes it again);
 * - `unread`: an argument's no variable takes (`snapshotArgumentSecretName`),
 *   named by nothing, of an Agent not held: kept, as it may be the only copy
 *   of the key, until the person names it in a profile or deletes it.
 * "Named by nothing" is the test, not whether its Agent is there.
 */
export function snapshotSecretsToSweep(
  names: readonly string[],
  kept: SnapshotKeysKept,
  referenced: Iterable<string>,
): { readonly remove: string[]; readonly unread: string[] } {
  const named = new Set<string>([...referenced, ...kept.named]);
  const held = new Set(kept.held.map((id) => id.toLowerCase()));
  const remove: string[] = [];
  const unread: string[] = [];
  for (const name of names) {
    const match = SNAPSHOT_SECRET.exec(name);
    if (match === null || named.has(name)) continue;
    if (match[2] === undefined) remove.push(name);
    else if (!held.has(match[1]!)) unread.push(name);
  }
  return { remove, unread };
}

/** The standing notice of a key `snapshotSecretsToSweep` finds `unread`. */
export function unreadKeyNotice(name: string): string {
  return `シークレットの保存先に ${name} が残っています。以前の DevHub がエージェントに引数で渡していたキーで、CLI がこれを読む変数が分からないため、読むものがなく、そのエージェントを再起動するとキーなしで始まります。使うなら ${SETTINGS_FILE_NAME} のプロファイルの secret_env に書いてください（secret_env = { <変数名> = "${name}" }）。使わないなら、${SECRETS_PAGE}で削除してください。`;
}
