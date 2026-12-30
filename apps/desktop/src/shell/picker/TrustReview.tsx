/**
 * The trust sheet. What it shows of each thing, what each answer means, that
 * nothing starts checked and the keyboard starts on nothing, and the keys, are
 * in `docs/agent-gui.md` ("One question, for everything that waits"), with why.
 */

import { RUN_BY_THE_FOLDER } from "../../model/settingsProblems";
import { toggled } from "../../model/toggled";
import { stepTo } from "../accessibility/roleKeys";
import { useCallback, useRef, useState, type KeyboardEvent } from "react";
import { isAlone } from "../../model/keyPress";
import type { UsedOfMachine, QuestionFact } from "../../model/facts";
import { Dialog } from "../components/shell/Dialog";
import { type Fact, Facts, Reach } from "../components/shell/Facts";
import {
  MCP_SERVER_KIND,
  type CheckedTrust,
  TRUST_HEADING,
  type TrustEntry,
  type TrustItem,
  type TrustWaits,
  unitKind,
  unitPath,
  trustMachine,
  TRUST_CHOSEN,
  trustsUnit,
} from "../../model/trust";
import type { TrustReviewWire } from "../../ipc/trust";
import {
  changedFacts,
  identityFacts,
  unitFacts,
  MACHINE_LABEL,
  FOUND_IN,
  belowWords,
  TRUST_BELOW,
} from "./trustWords";
import { useInitialFocus } from "./initialFocus";
import { isWithin } from "../../model/pathWithin";
import { machineLabel } from "../../model/machineName";
import type { MachineId } from "../../model/machineId";

export interface TrustReviewProps {
  readonly review: TrustReviewWire;
  readonly onAnswer: (
    shown: readonly string[],
    checked: readonly CheckedTrust[],
  ) => Promise<void>;
}

/** What one thing is, and what is said of it. */
interface Said {
  readonly kind: string;
  readonly path: string;
  /** What it is called (`machineLabel`). */
  readonly machine: string;
  readonly reaches: readonly UsedOfMachine[];
  readonly facts: readonly Fact[];
}

/** A fact with one value. */
const ofOne = ([label, value]: readonly [string, string]): QuestionFact => ({
  label,
  values: [value],
});

function saidOf(
  { item, requesters }: TrustEntry,
  hostname: string | undefined,
): Said {
  const machine = machineLabel(trustMachine(item), hostname);
  const asked = [
    { label: "依頼元", values: requesters.map(({ name }) => name) },
    { label: MACHINE_LABEL, values: [machine] },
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
        ...unitFacts(unit).map(ofOne),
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
    kind: MCP_SERVER_KIND,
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
            ? identityFacts(server.identity).map(ofOne)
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
      { label: FOUND_IN, values: [server.file] },
    ],
  };
}

/** What `waits` says goes on, as far as its verb: ます ends the last. */
const GOES_ON: Readonly<Record<TrustWaits, string>> = {
  build: "Dev Container をビルドするかの確認に進み",
  agent: "待っているエージェントが起動し",
  editor: `${RUN_BY_THE_FOLDER}動き`,
  git: "DevHub の Git がリポジトリの指定するプログラムを使い",
};

/** What waits now, and what becomes of a server that is not trusted. */
function whatWaits(entries: readonly TrustEntry[]): string {
  const waits = (Object.keys(GOES_ON) as TrustWaits[]).filter((one) =>
    entries.some(({ requesters }) =>
      requesters.some((each) => each.kind === one),
    ),
  );
  const goesOn = waits.map((one) => GOES_ON[one]).join("、");
  const leftOut = entries.some(({ item }) => item.kind === "mcp-server")
    ? "信頼しないサーバーは、CLI が許す範囲で除外します。"
    : "";
  return `信頼すると、${goesOn}ます。${leftOut}`;
}

/** The button for `item` alone, trusted as itself or as everything under a folder above. */
function trustsOne(item: TrustItem, parent: string | undefined): string {
  if (parent !== undefined) return `選んだ${TRUST_BELOW}`;
  return item.kind === "unit"
    ? trustsUnit(item.unit)
    : "この MCP サーバーを信頼";
}

/** The parent a row chose, and that row. */
interface CoveringRow {
  readonly parent: string;
  readonly by: string;
}

/**
 * Which row's "everything under" covers each other row: a repository or
 * folder whose real path is beneath a parent another checked row chose, on
 * the same machine.
 */
function coveredBy(
  entries: readonly TrustEntry[],
  checked: ReadonlySet<string>,
  scopes: ReadonlyMap<string, string>,
): Map<string, CoveringRow> {
  const parents: { machine: MachineId; row: CoveringRow }[] = [];
  for (const { item } of entries) {
    const parent = scopes.get(item.key);
    if (item.kind === "unit" && checked.has(item.key) && parent !== undefined)
      parents.push({
        machine: item.unit.machine,
        row: { parent, by: item.key },
      });
  }
  const covered = new Map<string, CoveringRow>();
  for (const { item } of entries) {
    if (item.kind !== "unit") continue;
    const by = parents.find(
      ({ machine, row }) =>
        row.by !== item.key &&
        machine === item.unit.machine &&
        isWithin(item.realFolder, row.parent),
    );
    if (by !== undefined) covered.set(item.key, by.row);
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
  /** There has been a second: from then on the sheet keeps its boxes. */
  const [several, setSeveral] = useState(entries.length > 1);
  if (entries.length > 1 && !several) setSeveral(true);
  const one = several ? undefined : entries[0]?.item;
  const itself = (key: string): CheckedTrust => {
    const parent = scopes.get(key);
    return parent === undefined ? { key } : { key, parent };
  };
  // Only what is still asked: a key from a row that is gone is never sent.
  const chosen: CheckedTrust[] = entries.flatMap(({ item }) => {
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
  const answer = async (rows: readonly CheckedTrust[]) => {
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
    setChecked((before) => toggled(before, key));
  }, []);

  /** Where a key moves to from row `at`, or from the list itself (`undefined`). */
  const moveKeys = (event: KeyboardEvent, at: number | undefined) => {
    const to = stepTo(event, at ?? current, entries.length);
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
                label: TRUST_CHOSEN,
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
                  「{belowWords(cover.parent)}」に含まれる（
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
                if (event.key === " " && isAlone(event)) {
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
            {belowWords(ancestor)}
          </option>
        ))}
      </select>
    </label>
  );
}
