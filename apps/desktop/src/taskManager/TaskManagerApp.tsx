/** The Task Manager's page (`docs/task-manager.md`). */

import { Legend } from "./Legend";
import { formatRate } from "../model/tokenFigures";
import { TASK_MANAGER } from "../model/windowTitles";
import { Segmented } from "../shell/components/Segmented";
import { useCallback, useMemo, useState } from "react";
import type {
  RunningProcess,
  TaskManagerApi,
  TaskRowWire,
  TaskSnapshotWire,
} from "../ipc/taskManager";
import { detailBeside } from "../ipc/taskManager";
import { formatBytes } from "../model/amounts";
import { usePolled } from "../shell/components/polled";
import {
  SortHeader,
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
import { isRowOpen, sortTaskRows, type SortKey, SORTS } from "./rows";
import "../shell/styles/tokens.css";
import "../shell/styles/windowBackground.css";
import "../shell/styles/macos.css";
import "./taskManager.css";
import { failureNotice } from "../shell/failure";
import { retryActions } from "../shell/pageNotices/copyDetail";
import { AskButton } from "../shell/components/AskButton";
import { Dialog } from "../shell/components/shell/Dialog";
import { useCopySaying } from "../shell/components/shell/copying";
import { Failure, Waiting } from "../shell/components/shell/SurfaceState";
import { COPIED_LABEL } from "../model/noticeWords";

const UNREAD = "プロセスを読み込めませんでした";

export const REFRESH_MS = 2_000;

const HEAVY_SHARE = 0.15;

const PRESSURE_LABEL = {
  normal: "正常",
  warning: "警告",
  critical: "危険",
  unknown: "不明",
} as const;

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
              <span className="mac-dot" aria-hidden="true" />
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
      <Legend
        label="メモリの内訳"
        parts={PARTS.map((part) => ({
          key: part.key,
          label: part.label,
          figure: formatBytes(breakdown[part.key]),
          more:
            part.key === "compressedBytes" &&
            breakdown.compressorStoredBytes > 0 ? (
              <span className="tm-of">
                （{formatBytes(breakdown.compressorStoredBytes)} を格納）
              </span>
            ) : null,
        }))}
      />
      <div className="tm-devhub">
        <span className="tm-caption">DevHub</span>
        <span className="tm-figure">{formatBytes(total.memoryBytes)}</span>
        <span className="tm-of">
          · RAM 上 {formatBytes(total.residentBytes)} · CPU{" "}
          {formatRate(total.cpuPercent / 100)} · プロセス {total.processCount}{" "}
          個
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

type ProcessTaskRow = TaskRowWire & { readonly process: RunningProcess };
const isProcess = (row: TaskRowWire): row is ProcessTaskRow =>
  row.process !== undefined;

function face(
  row: TaskRowWire,
  total: number,
  onAction: (
    row: TaskRowWire,
    action: TaskRowWire["actions"][number],
  ) => Promise<void>,
): RowFace {
  const share = total > 0 ? row.memoryBytes / total : 0;
  const inRam =
    row.memoryBytes > 0 ? Math.min(1, row.residentBytes / row.memoryBytes) : 0;
  const beside = detailBeside(row);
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
        {beside === undefined ? null : (
          <span className="tm-detail">{beside}</span>
        )}
        <span className="tm-actions">
          {row.actions.map((action) => (
            <AskButton
              key={action}
              className="tm-action"
              data-size="small"
              data-kind={
                action === "kill" || action === "stop"
                  ? "destructive"
                  : undefined
              }
              data-action={action}
              title={ACTION_TITLE[action]}
              ask={() => onAction(row, action)}
            >
              {ACTION_LABEL[action]}
            </AskButton>
          ))}
        </span>
      </>
    ),
    cells: (
      <>
        <div role="gridcell" className="tm-num tm-memory">
          <span className="mac-progress tm-bar" aria-hidden="true">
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
          {formatRate(row.cpuPercent / 100)}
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
  const followed = useCallback(
    (done: Promise<unknown>) =>
      done.then(
        () => {
          refresh();
        },
        (error: unknown) => {
          say(failureNotice(error));
        },
      ),
    [refresh, say],
  );
  const [sort, setSort] = useState<SortKey>("memory");
  const [toggled, toggle] = useToggled();
  const [copied, sayCopied] = useCopySaying(say);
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
            return client.stopAgent(row.agentId!);
          case "reveal":
            return client.reveal(
              row.agentId === undefined
                ? { kind: "workspace", workspaceId: row.workspaceId! }
                : { kind: "agent", agentId: row.agentId },
            );
          case "kill":
            if (isProcess(row)) setKilling(row);
            return undefined;
        }
      })();
      return followed(Promise.resolve(done));
    },
    [client, followed, say],
  );

  const kill = useCallback(
    (process: RunningProcess) => {
      setKilling(undefined);
      void followed(client.kill(process));
    },
    [client, followed],
  );

  return (
    <>
      <OwnWindowBar title={TASK_MANAGER}>
        <Segmented
          label="並べ替え"
          options={SORTS.map((id) => ({
            id,
            label: SORT_LABEL[id],
          }))}
          chosen={sort}
          onChoose={setSort}
        />
        <button
          type="button"
          className="mac-button tm-copy"
          disabled={snapshot === undefined}
          onClick={() => sayCopied(client.copy())}
        >
          {copied ? COPIED_LABEL : "スナップショットをコピー"}
        </button>
      </OwnWindowBar>
      {failure !== undefined ? (
        <Failure {...failure} actions={retryActions(failure, refresh)} />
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
                {SORTS.map((key) => (
                  <SortHeader
                    key={key}
                    className={`tm-num tm-${key}`}
                    label={SORT_LABEL[key]}
                    sorted={sort === key ? "descending" : undefined}
                    onSort={() => {
                      setSort(key);
                    }}
                  />
                ))}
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
