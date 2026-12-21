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
 * all otherwise, one request at a time (`useSnapshots`). The keyboard walks the
 * rows the way the Sidebar's tree is walked: ↑ ↓ move, → opens, ← closes or
 * goes to the parent, and Escape closes the window.
 */

import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import {
  formatBytes,
  type TaskManagerApi,
  type TaskRowWire,
  type TaskSnapshotWire,
} from "../ipc/taskManager";
import { visibleRows, type SortKey, type VisibleRow } from "./rows";
import "../shell/styles/tokens.css";
import "../shell/styles/windowBackground.css";
import "../shell/styles/macos.css";
import "./taskManager.css";
import { failureWords, subscribeToUnhandled } from "../shell/failure";
import { StatusPage } from "../shell/statusBar/registry";
import { usePageNotices } from "../shell/pageNotices/registry";
import { PageNoticesHere } from "../shell/pageNotices/PageNoticesHere";
import { Dialog } from "../shell/components/shell/Dialog";

/** How often a visible window asks again. */
export const REFRESH_MS = 2_000;

/** A row this much of DevHub's total is drawn as one of the heavy ones. */
const HEAVY_SHARE = 0.15;

/**
 * Snapshots while the page is visible: one now, the next `REFRESH_MS` after
 * the last one answered, and none while the window is hidden, minimised or
 * covered (Chromium says `hidden` for each).
 */
function useSnapshots(
  api: TaskManagerApi,
  onError: (error: unknown) => void,
  enabled = true,
): { snapshot: TaskSnapshotWire | undefined; refresh: () => void } {
  const [snapshot, setSnapshot] = useState<TaskSnapshotWire>();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const inFlight = useRef(false);
  const alive = useRef(true);
  const take = useCallback(() => {
    clearTimeout(timer.current);
    if (!enabled || inFlight.current || document.visibilityState !== "visible")
      return;
    inFlight.current = true;
    void api
      .snapshot()
      .then(
        (next) => {
          if (alive.current) setSnapshot(next);
        },
        (error: unknown) => {
          if (alive.current) onError(error);
        },
      )
      .finally(() => {
        inFlight.current = false;
        if (
          alive.current &&
          enabled &&
          document.visibilityState === "visible"
        ) {
          timer.current = setTimeout(take, REFRESH_MS);
        }
      });
  }, [api, onError, enabled]);
  useEffect(() => {
    alive.current = true;
    take();
    const visibility = () => {
      if (document.visibilityState === "visible") take();
      else clearTimeout(timer.current);
    };
    document.addEventListener("visibilitychange", visibility);
    return () => {
      alive.current = false;
      clearTimeout(timer.current);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [take]);
  return { snapshot, refresh: take };
}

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
          <span className="tm-key">メモリ</span>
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
            <span className="tm-key">{part.label}</span>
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
        <span className="tm-key">DevHub</span>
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
  stop: "停止",
  reveal: "表示",
  kill: "終了…",
} as const;

const ACTION_TITLE = {
  stop: "このエージェントを停止",
  reveal: "DevHub のウインドウで表示",
  kill: "このプロセスを終了",
} as const;

function Row({
  visible,
  total,
  selected,
  onSelect,
  onToggle,
  onAction,
}: {
  visible: VisibleRow;
  total: number;
  selected: boolean;
  onSelect: (id: string) => void;
  onToggle: (id: string) => void;
  onAction: (row: TaskRowWire, action: TaskRowWire["actions"][number]) => void;
}) {
  const { row, depth, open } = visible;
  const share = total > 0 ? row.memoryBytes / total : 0;
  const inRam =
    row.memoryBytes > 0 ? Math.min(1, row.residentBytes / row.memoryBytes) : 0;
  const expandable = row.children.length > 0;
  return (
    <div
      role="row"
      id={`tm-row-${row.id}`}
      className="mac-hit tm-row"
      data-kind={row.kind}
      data-depth={depth}
      data-heavy={share >= HEAVY_SHARE ? "true" : undefined}
      aria-level={depth + 1}
      aria-expanded={expandable ? open : undefined}
      aria-selected={selected}
      onClick={() => {
        onSelect(row.id);
      }}
      onDoubleClick={() => {
        if (expandable) onToggle(row.id);
      }}
    >
      <div role="gridcell" className="tm-name">
        {Array.from({ length: depth }, (_, level) => (
          <span key={level} className="tm-guide" aria-hidden="true" />
        ))}
        <button
          type="button"
          tabIndex={-1}
          className="mac-twisty"
          aria-hidden="true"
          data-open={open ? "" : undefined}
          data-leaf={expandable ? undefined : ""}
          disabled={!expandable}
          onClick={(event) => {
            event.stopPropagation();
            onToggle(row.id);
          }}
        />
        <span className="tm-label">{row.label}</span>
        {row.pid === undefined ? null : (
          <span className="tm-pid">{row.pid}</span>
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
      </div>
      <div role="gridcell" className="tm-num tm-memory">
        <span className="tm-bar" aria-hidden="true">
          <span style={{ width: `${Math.min(100, share * 100).toFixed(1)}%` }}>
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
    </div>
  );
}

/**
 * The window: one page, whose notices it says itself, at its top right
 * (`PageNoticesHere`).
 */
export function TaskManagerApp({ client }: { client: TaskManagerApi }) {
  return (
    <StatusPage.Provider value="task-manager">
      <TaskManagerWindow client={client} />
      <PageNoticesHere />
    </StatusPage.Provider>
  );
}

function TaskManagerWindow({ client }: { client: TaskManagerApi }) {
  // The one place this window says a failure: what it asked of main and was
  // refused, said where the person asked it, and anything else this page let
  // go of. Not on the shell window's notices, which may be behind this window.
  const [message, setMessage] = useState<string>();
  useEffect(
    () =>
      subscribeToUnhandled((error) => {
        setMessage(failureWords(error));
      }),
    [],
  );
  const onSnapshotError = useCallback((error: unknown) => {
    setMessage(`プロセスを読み取れませんでした: ${failureWords(error)}`);
  }, []);
  const { snapshot, refresh } = useSnapshots(client, onSnapshotError);
  const [sort, setSort] = useState<SortKey>("memory");
  const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
  const [selected, setSelected] = useState<string>();
  const [copied, setCopied] = useState(false);
  // The row whose 終了… was pressed: asked in this window, never a native box.
  const [killing, setKilling] = useState<TaskRowWire>();

  const rows = useMemo(
    () => (snapshot ? visibleRows(snapshot.rows, sort, toggled) : []),
    [snapshot, sort, toggled],
  );
  const toggle = useCallback((id: string) => {
    setToggled((current) => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const act = useCallback(
    (row: TaskRowWire, action: TaskRowWire["actions"][number]) => {
      setMessage(undefined);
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
            setKilling(row);
            return undefined;
        }
      })();
      void Promise.resolve(done).then(
        () => {
          refresh();
        },
        (error: unknown) => {
          setMessage(failureWords(error));
        },
      );
    },
    [client, refresh],
  );

  const kill = useCallback(
    (row: TaskRowWire) => {
      setKilling(undefined);
      void client.kill(row.pid ?? 0).then(
        () => {
          refresh();
        },
        (error: unknown) => {
          setMessage(failureWords(error));
        },
      );
    },
    [client, refresh],
  );

  const copy = useCallback(() => {
    void client.copy().then(
      () => {
        setCopied(true);
        setTimeout(() => {
          setCopied(false);
        }, 1_500);
      },
      (error: unknown) => {
        setMessage(`コピーできませんでした: ${failureWords(error)}`);
      },
    );
  }, [client]);

  const onKeyDown = useCallback(
    (event: KeyboardEvent<HTMLDivElement>) => {
      if (event.key === "Escape") {
        event.preventDefault();
        void client.close();
        return;
      }
      const index = rows.findIndex((one) => one.row.id === selected);
      const at = rows[index];
      const go = (next: VisibleRow | undefined) => {
        if (!next) return;
        event.preventDefault();
        setSelected(next.row.id);
        document
          .getElementById(`tm-row-${next.row.id}`)
          ?.scrollIntoView({ block: "nearest" });
      };
      switch (event.key) {
        case "ArrowDown":
          go(rows[index + 1] ?? rows[0]);
          return;
        case "ArrowUp":
          go(index <= 0 ? rows[0] : rows[index - 1]);
          return;
        case "ArrowRight":
          if (at && at.row.children.length > 0 && !at.open) {
            event.preventDefault();
            toggle(at.row.id);
          } else go(at?.open ? rows[index + 1] : undefined);
          return;
        case "ArrowLeft":
          if (at?.open) {
            event.preventDefault();
            toggle(at.row.id);
          } else go(rows.find((one) => one.row.id === at?.parentId));
          return;
      }
    },
    [client, rows, selected, toggle],
  );

  usePageNotices(
    "task-manager",
    message === undefined
      ? []
      : [
          {
            key: "failed",
            level: "error",
            summary: message,
            close: () => {
              setMessage(undefined);
            },
          },
        ],
  );

  return (
    <div className="tm-window">
      <header className="tm-toolbar">
        <h1 className="tm-title">Task Manager</h1>
        <div className="tm-tools">
          <div
            className="mac-segmented"
            role="radiogroup"
            aria-label="並べ替え"
          >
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
            {copied ? "コピーしました" : "スナップショットをコピー"}
          </button>
        </div>
      </header>
      {snapshot === undefined ? (
        <div className="tm-loading mac-caption">プロセスを読み込み中…</div>
      ) : (
        <>
          <Header snapshot={snapshot} />
          <div
            className="tm-table"
            role="treegrid"
            aria-label="プロセス"
            aria-activedescendant={
              selected === undefined ? undefined : `tm-row-${selected}`
            }
            tabIndex={0}
            onKeyDown={onKeyDown}
          >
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
            {rows.map((visible) => (
              <Row
                key={visible.row.id}
                visible={visible}
                total={snapshot.total.memoryBytes}
                selected={visible.row.id === selected}
                onSelect={setSelected}
                onToggle={toggle}
                onAction={act}
              />
            ))}
          </div>
        </>
      )}
      {killing === undefined ? null : (
        <KillQuestion
          row={killing}
          onKill={() => {
            kill(killing);
          }}
          onCancel={() => {
            setKilling(undefined);
          }}
        />
      )}
    </div>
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
  readonly row: TaskRowWire;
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
      question={`プロセス ${String(row.pid ?? "")} (${formatBytes(row.memoryBytes)}${under}) に SIGTERM を送ります。実行中の処理は失われます。`}
      note={
        row.detail === undefined ? undefined : (
          <span className="mac-caption">{row.detail}</span>
        )
      }
      answers={{ destructive: { id: "kill", label: "終了" } }}
      onChoose={onKill}
      onCancel={onCancel}
    />
  );
}
