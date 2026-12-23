/**
 * Everything waiting for the person's trust, in one dialog
 * (`components/shell/Dialog`): what is asked is the dialog's content, and the
 * frame, the buttons and their keys are the dialog's own.
 *
 * Main gathers what every starting Agent needs, the Editor before it reads a
 * folder's settings, and a dev container before it is built
 * (`main/shell/trustSheet.ts`): the repositories and folders, and each MCP
 * server the Agents' CLIs would connect. Each says what it is and at exactly
 * which path, then what it runs or uses of the machine (`Reach`), then the
 * rest of its facts: on which machine, and who is waiting for it. Nothing is
 * left out or cut. A repository or folder has a popup to trust everything
 * under one of the folders above it instead.
 *
 * **One thing is trusted by the button that names it**, and Cancel is what
 * Return takes. **Several are checkboxes**: a row that another's "everything
 * under" covers says so, by which row, and is checked by it, and "Trust
 * selected" is disabled until something is checked. What arrives while the
 * sheet stands joins it, and what was checked stays checked. A sheet that has
 * had several keeps its boxes, so the button never comes to mean something the
 * person did not choose.
 *
 * **Nothing starts checked, and the keyboard starts on nothing.** It starts
 * on the content, where Space and Return do nothing: the sheet comes up by
 * itself (`window/byItself.ts`), and what somebody types without reading it
 * trusts nothing and refuses nothing. When a second thing joins, neither is
 * checked, and an answer names what was drawn as it was given.
 *
 * Keys: Up and Down go to a row and move between them (one tab stop, a
 * roving tabindex), Space toggles the row, Return answers "Trust selected",
 * Escape (or a click outside the sheet) cancels, and Tab reaches the active
 * row, its scope popup and then the two buttons. Everything the pointer does,
 * the keyboard does.
 */

import { stepTo } from "../accessibility/roleKeys";
import { useCallback, useRef, useState, type KeyboardEvent } from "react";
import type { ReachWire } from "../../ipc/facts";
import { Dialog } from "../components/shell/Dialog";
import { type Fact, Facts, Reach } from "../components/shell/Facts";
import type {
  TrustAnswerWire,
  TrustItemWire,
  TrustReviewEntryWire,
  TrustReviewWire,
  TrustWaits,
} from "../../ipc/trust";
import { TRUST_HEADING, unitPath } from "../../model/trustUnits";
import { changedFacts, identityFacts, unitFacts, unitKind } from "./trustWords";
import { useInitialFocus } from "./initialFocus";
import { isWithin } from "../../model/pathWithin";
import { machineLabel } from "../../model/machineName";
import type { MachineId } from "../../model/machineId";

export interface TrustReviewProps {
  readonly review: TrustReviewWire;
  /**
   * The keys of the rows on the sheet as it was answered, and those checked
   * with the scope of each: "Trust selected", or none for Cancel.
   */
  readonly onAnswer: (
    shown: readonly string[],
    checked: readonly TrustAnswerWire[],
  ) => Promise<void>;
}

/** What one thing is, and what is said of it. */
interface Said {
  readonly kind: string;
  readonly path: string;
  /** What it is called (`machineLabel`). */
  readonly machine: string;
  readonly reaches: readonly ReachWire[];
  readonly facts: readonly Fact[];
}

function saidOf(
  { item, requesters }: TrustReviewEntryWire,
  hostname: string | undefined,
): Said {
  const machine = machineLabel(
    item.kind === "unit" ? item.unit.machine : item.machine,
    hostname,
  );
  const asked = [
    { label: "依頼元", values: requesters.map(({ name }) => name) },
    { label: "マシン", values: [machine] },
  ];
  if (item.kind === "unit") {
    const { unit, because = [] } = item;
    return {
      kind: unitKind(unit),
      path: unitPath(unit),
      machine,
      reaches: because.map(({ reach }) => reach),
      facts: [
        ...because.flatMap(({ purpose }) =>
          purpose === undefined ? [] : [{ label: "目的", values: [purpose] }],
        ),
        ...asked,
        ...unitFacts(unit).map(([label, value]) => ({
          label,
          values: [value],
        })),
        ...(unit.kind === "repository"
          ? item.folder === unit.worktree
            ? []
            : [{ label: "開くフォルダ", values: [item.folder] }]
          : item.realFolder === item.folder
            ? []
            : [{ label: "リンクの実体", values: [item.realFolder] }]),
      ],
    };
  }
  const { server } = item;
  return {
    kind: "MCP サーバー",
    path: server.name,
    machine,
    reaches: [
      {
        says:
          server.identity.transport === "http"
            ? "あなたの権限で接続する先"
            : `${machine}で、あなたの権限で実行するもの`,
        facts: [
          ...(item.was === undefined
            ? identityFacts(server.identity).map(([label, value]) => ({
                label,
                values: [value],
              }))
            : changedFacts(item.was, server.identity)),
        ],
      },
    ],
    facts: [
      {
        label: item.required ? "必須" : "任意",
        values: [
          item.required
            ? "待機中のエージェントはこれなしでは起動しない。"
            : "信頼しなければ、エージェントはこれなしで起動する。",
        ],
      },
      ...asked,
      { label: "検出場所", values: [server.file] },
    ],
  };
}

/** What `waits` says goes on, as a sentence ends with it and as it goes on. */
const GOES_ON: Readonly<
  Record<TrustWaits, readonly [ends: string, goesOn: string]>
> = {
  build: [
    "Dev Container をビルドするかの確認に進みます",
    "Dev Container をビルドするかの確認に進み",
  ],
  agent: [
    "待っているエージェントが起動します",
    "待っているエージェントが起動し",
  ],
  editor: [
    "言語サーバーと拡張機能がフォルダの設定で動きます",
    "言語サーバーと拡張機能がフォルダの設定で動き",
  ],
  git: [
    "DevHub の Git がリポジトリの指定するプログラムを使います",
    "DevHub の Git がリポジトリの指定するプログラムを使い",
  ],
};

/** What waits now, and what becomes of a server that is not trusted. */
function whatWaits(entries: readonly TrustReviewEntryWire[]): string {
  const waits = (Object.keys(GOES_ON) as TrustWaits[]).filter((one) =>
    entries.some(({ requesters }) =>
      requesters.some((each) => each.waits === one),
    ),
  );
  const goesOn = waits
    .map((one, index) => GOES_ON[one][index === waits.length - 1 ? 0 : 1])
    .join("、");
  const leftOut = entries.some(({ item }) => item.kind === "mcp-server")
    ? "信頼しないサーバーは、CLI が許す範囲で除外します。"
    : "";
  return `信頼すると、${goesOn}。${leftOut}`;
}

/** The button for `item` alone, trusted as itself or as everything under a folder above. */
function trustsOne(item: TrustItemWire, parent: string | undefined): string {
  if (parent !== undefined) return "選んだフォルダ以下をすべて信頼";
  return item.kind === "unit"
    ? `この${unitKind(item.unit)}を信頼`
    : "この MCP サーバーを信頼";
}

/**
 * Which row's "everything under" covers each other row: a repository or
 * folder whose real path is beneath a parent another checked row chose, on
 * the same machine.
 */
function coveredBy(
  entries: readonly TrustReviewEntryWire[],
  checked: ReadonlySet<string>,
  scopes: ReadonlyMap<string, string>,
): Map<string, { readonly parent: string; readonly by: string }> {
  const parents: { machine: MachineId; parent: string; key: string }[] = [];
  for (const { item } of entries) {
    const parent = scopes.get(item.key);
    if (item.kind === "unit" && checked.has(item.key) && parent !== undefined)
      parents.push({ machine: item.unit.machine, parent, key: item.key });
  }
  const covered = new Map<string, { parent: string; by: string }>();
  for (const { item } of entries) {
    if (item.kind !== "unit") continue;
    const by = parents.find(
      (each) =>
        each.key !== item.key &&
        each.machine === item.unit.machine &&
        isWithin(item.realFolder, each.parent),
    );
    if (by !== undefined)
      covered.set(item.key, { parent: by.parent, by: by.key });
  }
  return covered;
}

export function TrustReview({ review, onAnswer }: TrustReviewProps) {
  const [checked, setChecked] = useState<ReadonlySet<string>>(new Set());
  /** A repository or folder row's chosen parent, when not the row alone. */
  const [scopes, setScopes] = useState<ReadonlyMap<string, string>>(new Map());
  const [active, setActive] = useState(0);
  const rows = useRef<(HTMLDivElement | null)[]>([]);
  const list = useInitialFocus<HTMLDivElement>();
  const entries = review.entries;
  const covered = coveredBy(entries, checked, scopes);
  const isOn = (key: string) => checked.has(key) || covered.has(key);
  /** The one thing there is, until there has been a second. */
  const [several, setSeveral] = useState(entries.length > 1);
  if (entries.length > 1 && !several) setSeveral(true);
  const one = several ? undefined : entries[0]?.item;
  const itself = (key: string): TrustAnswerWire => {
    const parent = scopes.get(key);
    return parent === undefined ? { key } : { key, parent };
  };
  // Only what is still asked: a key from a row that is gone is never sent.
  const chosen: TrustAnswerWire[] = entries.flatMap(({ item }) => {
    const cover = covered.get(item.key);
    if (cover !== undefined && item.kind === "unit") {
      return [
        item.ancestors.includes(cover.parent)
          ? { key: item.key, parent: cover.parent }
          : { key: item.key },
      ];
    }
    return checked.has(item.key) ? [itself(item.key)] : [];
  });
  // Once: Escape pressed again before the sheet is off is no second answer.
  const answered = useRef(false);
  const answer = async (rows: readonly TrustAnswerWire[]) => {
    if (answered.current) return;
    answered.current = true;
    try {
      await onAnswer(
        entries.map(({ item }) => item.key),
        rows,
      );
    } catch (error: unknown) {
      // Not taken: the sheet stands, and is answered again.
      answered.current = false;
      throw error;
    }
  };
  const current = Math.min(active, entries.length - 1);
  const toggle = useCallback((key: string) => {
    setChecked((before) => {
      const next = new Set(before);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }, []);

  /** Where a key moves to from row `at`, or from the list itself (`undefined`). */
  const moveKeys = (event: KeyboardEvent, at: number | undefined) => {
    const to = stepTo(event.key, at ?? current, entries.length);
    if (to === undefined) return;
    event.preventDefault();
    move(at === undefined && event.key.startsWith("Arrow") ? current : to);
  };
  const move = (to: number) => {
    setActive(to);
    rows.current[to]?.focus();
  };

  return (
    <Dialog
      size="wide"
      focus="content"
      title={TRUST_HEADING}
      question="信頼したものの中で、エージェントはファイルを読み書きしてフックやコマンドを実行し、言語サーバーと拡張機能はそこにある設定やコードを使って、Dev Container はその定義のとおりに、MCP サーバーはあなたの権限で動きます。"
      note={whatWaits(entries)}
      answers={
        one === undefined
          ? {
              default: {
                id: "trust",
                label: "選択したものを信頼",
                ...(chosen.length === 0
                  ? { unavailable: "信頼するものを選んでください。" }
                  : {}),
              },
            }
          : {
              alternative: {
                id: "trust",
                label: trustsOne(one, scopes.get(one.key)),
              },
            }
      }
      onChoose={() => answer(one === undefined ? chosen : [itself(one.key)])}
      onCancel={() => {
        void answer([]);
      }}
    >
      <div
        ref={list}
        className="trust-review-list"
        role="group"
        aria-label="信頼するもの"
        tabIndex={-1}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          // Typed without reading: no answer, not even Cancel.
          if (event.key === "Enter") {
            event.preventDefault();
            event.stopPropagation();
          } else if (one === undefined) moveKeys(event, undefined);
        }}
      >
        {entries.map((entry, index) => {
          const { item } = entry;
          const said = saidOf(entry, review.hostname);
          const key = item.key;
          const name = `${said.machine} の ${said.kind} ${said.path}`;
          const cover = covered.get(key);
          const coverPath =
            cover === undefined
              ? undefined
              : entries.find((each) => each.item.key === cover.by)?.item;
          const text = (
            <div className="trust-review-text">
              <div className="trust-review-title">
                <span className="trust-review-kind">{said.kind}</span>
                <span className="trust-review-path">{said.path}</span>
              </div>
              {said.reaches.map((reach, position) => (
                // What each who asks would do there, in the order they asked.
                <Reach key={position} reach={reach} />
              ))}
              <Facts facts={said.facts} />
              {cover !== undefined ? (
                <span className="mac-caption">
                  「{cover.parent} 以下をすべて」に含まれる（
                  {coverPath?.kind === "unit" ? coverPath.folder : ""}{" "}
                  で選択）。
                </span>
              ) : item.kind === "unit" && item.ancestors.length > 0 ? (
                <Scope
                  path={said.path}
                  itself={`この${said.kind}`}
                  ancestors={item.ancestors}
                  value={scopes.get(key)}
                  stop={one !== undefined || index === current}
                  onChange={(parent) => {
                    setScopes((before) => {
                      const next = new Map(before);
                      if (parent === undefined) next.delete(key);
                      else next.set(key, parent);
                      return next;
                    });
                  }}
                />
              ) : null}
            </div>
          );
          if (one !== undefined)
            return (
              <div key={key} role="group" aria-label={name}>
                {text}
              </div>
            );
          const on = isOn(key);
          return (
            <div
              key={key}
              ref={(element) => {
                rows.current[index] = element;
              }}
              role="checkbox"
              aria-checked={on}
              aria-disabled={cover === undefined ? undefined : true}
              aria-label={name}
              tabIndex={index === current ? 0 : -1}
              className="trust-review-row"
              onFocus={(event) => {
                if (event.target === event.currentTarget) setActive(index);
              }}
              onClick={() => {
                setActive(index);
                if (cover === undefined) toggle(key);
              }}
              onKeyDown={(event) => {
                // The scope popup keeps its own keys.
                if ((event.target as HTMLElement).tagName === "SELECT") return;
                if (event.key === " ") {
                  event.preventDefault();
                  if (cover === undefined) toggle(key);
                } else moveKeys(event, index);
              }}
            >
              {/* The row is the checkbox: this draws how it stands. */}
              <input
                type="checkbox"
                className="mac-checkbox"
                aria-hidden="true"
                tabIndex={-1}
                checked={on}
                disabled={cover !== undefined}
                readOnly
              />
              {text}
            </div>
          );
        })}
      </div>
    </Dialog>
  );
}

/** What of it is trusted: itself, or everything under a folder above it. */
function Scope({
  path,
  itself,
  ancestors,
  value,
  stop,
  onChange,
}: {
  readonly path: string;
  readonly itself: string;
  readonly ancestors: readonly string[];
  readonly value: string | undefined;
  /** Whether Tab reaches it. */
  readonly stop: boolean;
  readonly onChange: (parent: string | undefined) => void;
}) {
  return (
    <label
      className="trust-review-scope mac-caption"
      onClick={(event) => {
        event.stopPropagation();
      }}
    >
      <span>信頼</span>
      <select
        className="mac-popup"
        tabIndex={stop ? 0 : -1}
        aria-label={`${path} で信頼する範囲`}
        value={value ?? ""}
        onChange={(event) => {
          onChange(event.target.value === "" ? undefined : event.target.value);
        }}
      >
        <option value="">{itself}</option>
        {ancestors.map((ancestor) => (
          <option key={ancestor} value={ancestor}>
            {ancestor} 以下をすべて
          </option>
        ))}
      </select>
    </label>
  );
}
