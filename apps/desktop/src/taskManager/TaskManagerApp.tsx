/**
 * The Task Manager: what each Workspace and Agent costs, now.
 *
 * One header and one table. The header is the machine — memory used of
 * total, broken down as Activity Monitor does (app, wired, compressed, cached
 * files, free), the pressure the kernel reports, swap — and DevHub's own
 * total. The table is DevHub's processes in the shape a person thinks in
 * (`diagnostics/taskTree.ts`): Workspaces with their terminal and Agents, then DevHub itself, the PTY server, and Other. Each row has two memory
 * figures: its footprint (what it costs wherever its pages are) and what of
 * that is in RAM. Every number is right-aligned in tabular figures, and a
 * short bar ahead of the footprint says the row's share of DevHub's total,
 * its in-RAM part solid and the rest (compressed, swapped) faint — so a
 * row whose pages went out keeps its length and loses its fill.
 *
 * It refreshes about every two seconds while the window is visible and not at
 * all otherwise, one request at a time (`usePolled`). The keyboard walks the
 * rows as any tree is walked (`TreeTable`), and Escape closes the window.
 */

import { useCallback, useMemo, useState } from "react";
import type {
  RunningProcess,
  TaskManagerApi,
  TaskRowWire,
  TaskSnapshotWire,
} from "../ipc/taskManager";
import { formatBytes } from "../model/amounts";
import { usePolled } from "../shell/components/polled";
import {
  TreeTable,
  shownRows,
  useToggled,
  type RowFace,
} from "../shell/components/TreeTable";
import {
  OwnWindow,
  OwnWindowBar,
  type SayFailed,
} from "../shell/pageNotices/OwnWindow";
import { isRowOpen, sortTaskRows, type SortKey } from "./rows";
import "../shell/styles/tokens.css";
import "../shell/styles/windowBackground.css";
import "../shell/styles/macos.css";
import "./taskManager.css";
import { failureNotice } from "../shell/failure";
import { copyDetail } from "../shell/pageNotices/copyDetail";
import { Dialog } from "../shell/components/shell/Dialog";
import { useCopied } from "../shell/components/shell/copying";
import { Failure, Waiting } from "../shell/components/shell/SurfaceState";
import { COPIED_LABEL, RETRY_LABEL } from "../model/noticeWords";

const UNREAD = "プロセスを読み込めませんでした";

/** How often a visible window asks again. */
export const REFRESH_MS = 2_000;

/** A row this much of DevHub's total is drawn as one of the heavy ones. */
const HEAVY_SHARE = 0.15;

const PRESSURE_LABEL = {
  normal: "正常",
  warning: "警告",
  critical: "危険",
  unknown: "不明",
} as const;

function percent(value: number): string {
  return `${value.toFixed(value >= 10 ? 0 : 1)}%`;
}

/** The parts of the machine's memory, in the order the meter lays them. */
const PARTS = [
  { key: "appBytes", label: "アプリ" },
  { key: "wiredBytes", label: "固定" },
  { key: "compressedBytes", label: "圧縮" },
  { key: "cachedBytes", label: "キャッシュされたファイル" },
  { key: "freeBytes", label: "空き" },
] as const;

function Header({ snapshot }: { snapshot: TaskSnapshotWire }) {
  const { system, total } = snapshot;
  const { breakdown } = system;
  const share = (bytes: number) =>
    system.totalBytes > 0
      ? `${Math.min(100, (bytes / system.totalBytes) * 100).toFixed(2)}%`
      : "0%";
  return (
    <section className="tm-header" aria-label="システムメモリ">
      <div className="tm-header-top">
        <div className="tm-meter-caption">
          <span className="tm-caption">メモリ</span>
          <span className="tm-figure">
            {formatBytes(system.usedBytes)}
            <span className="tm-of">
              {" "}
              / {formatBytes(system.totalBytes)} 使用
            </span>
          </span>
        </div>
        <dl className="tm-facts">
          <div title={system.pressureSource}>
            <dt>メモリプレッシャー</dt>
            <dd className="tm-pressure" data-pressure={system.pressure}>
              <span className="tm-dot" aria-hidden="true" />
              {PRESSURE_LABEL[system.pressure]}
            </dd>
          </div>
          <div>
            <dt>スワップ</dt>
            <dd>
              {system.swapTotalBytes === 0 ? (
                <span className="tm-of">なし</span>
              ) : (
                <>
                  {formatBytes(system.swapUsedBytes)}
                  <span className="tm-of">
                    {" "}
                    / {formatBytes(system.swapTotalBytes)}
                  </span>
                </>
              )}
            </dd>
          </div>
        </dl>
      </div>
      <div
        className="tm-meter"
        data-pressure={system.pressure}
        role="meter"
        aria-label="使用中のメモリ"
        aria-valuemin={0}
        aria-valuemax={system.totalBytes}
        aria-valuenow={system.usedBytes}
      >
        {PARTS.slice(0, 4).map((part) => (
          <span
            key={part.key}
            data-part={part.key}
            style={{ width: share(breakdown[part.key]) }}
          />
        ))}
      </div>
      <ul className="tm-legend" aria-label="メモリの内訳">
        {PARTS.map((part) => (
          <li key={part.key}>
            <span
              className="tm-swatch"
              data-part={part.key}
              aria-hidden="true"
            />
            <span className="tm-caption">{part.label}</span>
            <span className="tm-figure">
              {formatBytes(breakdown[part.key])}
            </span>
            {part.key === "compressedBytes" &&
            breakdown.compressorStoredBytes > 0 ? (
              <span className="tm-of">
                （{formatBytes(breakdown.compressorStoredBytes)} を格納）
              </span>
            ) : null}
          </li>
        ))}
      </ul>
      <div className="tm-devhub">
        <span className="tm-caption">DevHub</span>
        <span className="tm-figure">{formatBytes(total.memoryBytes)}</span>
        <span className="tm-of">
          · RAM 上 {formatBytes(total.residentBytes)} · CPU{" "}
          {percent(total.cpuPercent)} · プロセス {total.processCount} 個
        </span>
      </div>
    </section>
  );
}

const SORT_LABEL = {
  memory: "フットプリント",
  resident: "RAM 上",
  cpu: "CPU",
} as const;

const ACTION_LABEL = {
  stop: "閉じる",
  reveal: "表示",
  kill: "終了…",
} as const;

const ACTION_TITLE = {
  stop: "このエージェントを閉じる",
  reveal: "DevHub のウインドウで表示",
  kill: "このプロセスを終了",
} as const;

/** A process's row: the one kind 終了 is on. */
type ProcessTaskRow = TaskRowWire & { readonly process: RunningProcess };
const isProcess = (row: TaskRowWire): row is ProcessTaskRow =>
  row.process !== undefined;

/** A row as the table draws it, of DevHub's `total` footprint. */
function face(
  row: TaskRowWire,
  total: number,
  onAction: (row: TaskRowWire, action: TaskRowWire["actions"][number]) => void,
): RowFace {
  const share = total > 0 ? row.memoryBytes / total : 0;
  const inRam =
    row.memoryBytes > 0 ? Math.min(1, row.residentBytes / row.memoryBytes) : 0;
  return {
    marks: {
      "data-kind": row.kind,
      "data-heavy": share >= HEAVY_SHARE ? "true" : undefined,
    },
    name: (
      <>
        <span className="tm-label">{row.label}</span>
        {row.process === undefined ? null : (
          <span className="tm-pid">{row.process.pid}</span>
        )}
        {row.detail === undefined || row.kind === "process" ? null : (
          <span className="tm-detail">{row.detail}</span>
        )}
        <span className="tm-actions">
          {row.actions.map((action) => (
            <button
              key={action}
              type="button"
              className="mac-button tm-action"
              data-size="small"
              data-kind={
                action === "kill" || action === "stop"
                  ? "destructive"
                  : undefined
              }
              data-action={action}
              title={ACTION_TITLE[action]}
              onClick={(event) => {
                event.stopPropagation();
                onAction(row, action);
              }}
            >
              {ACTION_LABEL[action]}
            </button>
          ))}
        </span>
      </>
    ),
    cells: (
      <>
        <div role="gridcell" className="tm-num tm-memory">
          <span className="tm-bar" aria-hidden="true">
            <span
              style={{ width: `${Math.min(100, share * 100).toFixed(1)}%` }}
            >
              <span style={{ width: `${(inRam * 100).toFixed(1)}%` }} />
            </span>
          </span>
          <span className="tm-figure">{formatBytes(row.memoryBytes)}</span>
        </div>
        <div role="gridcell" className="tm-num tm-resident">
          {formatBytes(row.residentBytes)}
        </div>
        <div
          role="gridcell"
          className="tm-num tm-cpu"
          data-busy={row.cpuPercent >= 25 ? "true" : undefined}
        >
          {percent(row.cpuPercent)}
        </div>
        <div role="gridcell" className="tm-num tm-count">
          {row.processCount}
        </div>
      </>
    ),
  };
}

export function TaskManagerApp({ client }: { client: TaskManagerApi }) {
  return (
    <OwnWindow page="task-manager">
      {(say) => <TaskManagerPage client={client} say={say} />}
    </OwnWindow>
  );
}

function TaskManagerPage({
  client,
  say,
}: {
  client: TaskManagerApi;
  say: SayFailed;
}) {
  const {
    value: snapshot,
    failure,
    again: refresh,
  } = usePolled(
    useCallback(() => client.snapshot(), [client]),
    { everyMs: REFRESH_MS, unread: UNREAD, onError: say },
  );
  const [sort, setSort] = useState<SortKey>("memory");
  const [toggled, toggle] = useToggled();
  const [copied, sayCopied] = useCopied<true>();
  // The row whose 終了… was pressed: asked in this window, never a native box.
  const [killing, setKilling] = useState<ProcessTaskRow>();

  const rows = useMemo(
    () =>
      shownRows(
        snapshot?.rows ?? [],
        (level) => sortTaskRows(level, sort),
        (row, depth) => isRowOpen(row, depth, toggled),
      ),
    [snapshot, sort, toggled],
  );
  const act = useCallback(
    (row: TaskRowWire, action: TaskRowWire["actions"][number]) => {
      say(undefined);
      const done = (() => {
        switch (action) {
          case "stop":
            return client.stopAgent(row.agentId ?? "");
          case "reveal":
            return client.reveal(
              row.agentId === undefined
                ? { kind: "workspace", workspaceId: row.workspaceId ?? "" }
                : { kind: "agent", agentId: row.agentId },
            );
          case "kill":
            if (isProcess(row)) setKilling(row);
            return undefined;
        }
      })();
      void Promise.resolve(done).then(
        () => {
          refresh();
        },
        (error: unknown) => {
          say(failureNotice(error));
        },
      );
    },
    [client, refresh, say],
  );

  const kill = useCallback(
    (process: RunningProcess) => {
      setKilling(undefined);
      void client.kill(process).then(
        () => {
          refresh();
        },
        (error: unknown) => {
          say(failureNotice(error));
        },
      );
    },
    [client, refresh, say],
  );

  const copy = useCallback(() => {
    void client.copy().then(
      () => {
        sayCopied(true);
      },
      (error: unknown) => {
        say(failureNotice(error, "コピーできませんでした"));
      },
    );
  }, [client, say, sayCopied]);

  return (
    <>
      <OwnWindowBar title="Task Manager">
        <div className="mac-segmented" role="radiogroup" aria-label="並べ替え">
          {(["memory", "resident", "cpu"] as const).map((key) => (
            <button
              key={key}
              type="button"
              className="mac-button"
              role="radio"
              aria-checked={sort === key}
              onClick={() => {
                setSort(key);
              }}
            >
              {SORT_LABEL[key]}
            </button>
          ))}
        </div>
        <button
          type="button"
          className="mac-button tm-copy"
          disabled={snapshot === undefined}
          onClick={copy}
        >
          {copied ? COPIED_LABEL : "スナップショットをコピー"}
        </button>
      </OwnWindowBar>
      {snapshot === undefined && failure !== undefined ? (
        <Failure
          {...failure}
          actions={{
            primary: { label: RETRY_LABEL, run: refresh },
            quiet: copyDetail(failure),
          }}
        />
      ) : snapshot === undefined ? (
        <Waiting label="プロセスを読み込み中…" />
      ) : (
        <>
          <div className="tm-above">
            <Header snapshot={snapshot} />
          </div>
          <TreeTable
            aria-label="プロセス"
            rows={rows}
            draw={(row) => face(row, snapshot.total.memoryBytes, act)}
            onToggle={toggle}
            onClose={() => {
              void client.close();
            }}
            columns={
              <div role="row" className="tm-row tm-columns">
                <div role="columnheader" className="tm-name">
                  名前
                </div>
                <div
                  role="columnheader"
                  className="tm-num tm-memory"
                  aria-sort={sort === "memory" ? "descending" : "none"}
                  onClick={() => {
                    setSort("memory");
                  }}
                >
                  フットプリント
                </div>
                <div
                  role="columnheader"
                  className="tm-num tm-resident"
                  aria-sort={sort === "resident" ? "descending" : "none"}
                  onClick={() => {
                    setSort("resident");
                  }}
                >
                  RAM 上
                </div>
                <div
                  role="columnheader"
                  className="tm-num tm-cpu"
                  aria-sort={sort === "cpu" ? "descending" : "none"}
                  onClick={() => {
                    setSort("cpu");
                  }}
                >
                  CPU
                </div>
                <div role="columnheader" className="tm-num tm-count">
                  プロセス数
                </div>
              </div>
            }
          />
        </>
      )}
      {killing === undefined ? null : (
        <KillQuestion
          row={killing}
          onKill={() => {
            kill(killing.process);
          }}
          onCancel={() => {
            setKilling(undefined);
          }}
        />
      )}
    </>
  );
}

/**
 * Ending a process, asked in this window the way DevHub asks
 * (`Dialog`): the consequence once, the answer that destroys never what
 * Return takes.
 */
function KillQuestion({
  row,
  onKill,
  onCancel,
}: {
  readonly row: ProcessTaskRow;
  readonly onKill: () => void;
  readonly onCancel: () => void;
}) {
  const under =
    row.processCount > 1
      ? `、その下のプロセス ${String(row.processCount - 1)} 個`
      : "";
  return (
    <Dialog
      title={`「${row.label}」を終了しますか？`}
      question={`プロセス ${String(row.process.pid)}（${formatBytes(row.memoryBytes)}${under}）に SIGTERM を送ります。実行中の処理は失われます。`}
      note={
        <span className="mac-caption">
          {[row.detail, row.process.args].filter(Boolean).join(" · ")}
        </span>
      }
      answers={{ destructive: { id: "kill", label: "終了" } }}
      onChoose={onKill}
      onCancel={onCancel}
    />
  );
}
