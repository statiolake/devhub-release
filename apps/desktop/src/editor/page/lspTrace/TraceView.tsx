/**
 * The LSP trace drawn (`docs/language-servers.md` "The LSP trace"): each
 * window drawn (`Mounted`) that shows the `lspTrace` buffer has the
 * conversation over its Monaco, in the window's own element (a portal), as
 * the Markdown preview is (`PreviewWindows.tsx`).
 *
 * - **A chat.** DevHub's messages on the right, the server's on the left,
 *   each a bubble: method, id, time, the answer's elapsed time, a one-line
 *   summary; errors, cancellations, requests waiting or never answered and
 *   anomalies marked. What happened around it (the process, stderr) is a
 *   line in the middle. A click picks a message and lights its partner
 *   (request ↔ response); `{ }` shows its payload as JSON.
 * - **Live.** Open, it keeps the hosts recording (`LspTraceStore.open`) and
 *   follows the newest line; scrolled up it stays where it is and says how
 *   many came since.
 * - **Filters**: the servers, the kinds, text (method, summary, a line) and
 *   a document's URI.
 * - **Copies** (`transcript.ts`): the picked messages, the view, or its
 *   last N seconds as a transcript; the view as JSON Lines. A payload is in
 *   a copy when it is expanded. Nothing is written to disk.
 * - **Drawn in pieces**: only the rows in sight (and a margin) are in the
 *   DOM, each row's height measured once drawn.
 */

import { ownBuffer } from "../../session/ownBuffers";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type MouseEvent as ReactMouseEvent,
} from "react";
import { createPortal } from "react-dom";
import type { EditorController } from "../controller";
import { PAGE_INPUT } from "../extensionPage/List";
import {
  ALL_KINDS,
  requestState,
  rowKey,
  traceRows,
  tracePairs,
  type RequestState,
  type TraceKind,
  type TraceRow,
} from "./model";
import type { LspTraceStore, TraceStream } from "./store";
import { jsonLines, transcript, versionsOf } from "./transcript";

/** What the view asks of the page. */
export interface TracePorts {
  readonly writeClipboard: (text: string) => Promise<void>;
  readonly reportFailure: (error: unknown) => void;
}

/** A row's height before it is drawn. */
const ESTIMATE = 46;
/** Drawn beyond the edges of the view. */
const MARGIN = 600;
/** Within this of the bottom, the view follows the newest line. */
const BOTTOM = 24;

const KIND_LABELS: readonly [TraceKind, string][] = [
  ["request", "リクエスト"],
  ["response", "レスポンス"],
  ["notification", "通知"],
  ["system", "プロセス・stderr"],
];

function clock(at: number): string {
  const d = new Date(at);
  const two = (n: number) => String(n).padStart(2, "0");
  return `${two(d.getHours())}:${two(d.getMinutes())}:${two(d.getSeconds())}.${String(d.getMilliseconds()).padStart(3, "0")}`;
}

/** How a request stands, as a flag beside it (`.mac-flag`): its words and its tone. */
function stateFlag(state: RequestState | undefined): {
  text: string;
  tone?: "warning" | "danger";
} | null {
  if (state === undefined) return null;
  switch (state.kind) {
    case "answered":
      return state.failed ? { text: "エラー", tone: "danger" } : null;
    case "cancelled":
      return { text: "キャンセル", tone: "warning" };
    case "pending":
      return {
        text: `待機中 ${String(Math.floor(state.waitedMs / 1000))} 秒`,
      };
    case "unanswered":
      return { text: state.reason, tone: "danger" };
  }
}

function streamLabel(stream: TraceStream): string {
  return `${stream.server} · ${stream.host} · ${stream.root}`;
}

function Bubble({
  row,
  state,
  selected,
  lit,
  expanded,
  named,
  onPick,
  onExpand,
}: {
  readonly row: TraceRow;
  readonly state: RequestState | undefined;
  readonly selected: boolean;
  readonly lit: boolean;
  readonly expanded: boolean;
  readonly named: boolean;
  readonly onPick: (row: TraceRow, event: ReactMouseEvent) => void;
  readonly onExpand: (row: TraceRow) => void;
}) {
  const entry = row.entry;
  if (entry.kind === "system") {
    return (
      <div
        className={`lsp-trace-system lsp-trace-system-${entry.source ?? "devhub"}${selected ? " lsp-trace-selected" : ""}`}
        data-key={row.key}
        onClick={(event) => {
          onPick(row, event);
        }}
      >
        <span className="lsp-trace-time">{clock(entry.at)}</span>
        {named ? (
          <span className="lsp-trace-who">{row.stream.server}</span>
        ) : null}
        <span className="lsp-trace-source">{entry.source}</span>
        <span className="lsp-trace-system-text">{entry.text}</span>
        {entry.repeats === undefined ? null : (
          <span className="lsp-trace-repeats">
            × {entry.repeats}
            {entry.lastAt === undefined ? "" : `, last ${clock(entry.lastAt)}`}
          </span>
        )}
      </div>
    );
  }
  const out = entry.dir === "out";
  const flag = stateFlag(state);
  const failed = entry.kind === "error" || entry.kind === "malformed";
  return (
    <div
      className={`lsp-trace-row ${out ? "lsp-trace-out" : "lsp-trace-in"}`}
      data-key={row.key}
    >
      <div
        className={[
          "lsp-trace-bubble",
          `lsp-trace-${entry.kind}`,
          selected ? "lsp-trace-selected" : "",
          lit ? "lsp-trace-lit" : "",
          failed || entry.anomaly !== undefined ? "lsp-trace-bad" : "",
        ]
          .filter((one) => one !== "")
          .join(" ")}
        onClick={(event) => {
          onPick(row, event);
        }}
      >
        <div className="lsp-trace-head">
          <span className="lsp-trace-who">
            {out ? "DevHub" : row.stream.server}
            {named && out ? ` → ${row.stream.server}` : ""}
          </span>
          <span className="lsp-trace-method">{entry.method ?? "?"}</span>
          {entry.id === undefined ? null : (
            <span className="lsp-trace-id">#{String(entry.id)}</span>
          )}
          <span className="lsp-trace-kind">
            {entry.kind === "request"
              ? "request"
              : entry.kind === "notification"
                ? "notify"
                : entry.kind}
          </span>
          {entry.elapsedMs === undefined ? null : (
            <span className="lsp-trace-elapsed">
              {String(entry.elapsedMs)} ms
            </span>
          )}
          {flag === null ? null : (
            <span className="mac-flag" data-tone={flag.tone}>
              {flag.text}
            </span>
          )}
          <span className="lsp-trace-time">{clock(entry.at)}</span>
          {entry.payload === undefined ? null : (
            <button
              type="button"
              className="mac-button"
              data-kind="quiet"
              data-size="small"
              title="ペイロードを JSON で表示"
              onClick={(event) => {
                event.stopPropagation();
                onExpand(row);
              }}
            >
              {expanded ? "{ − }" : "{ }"}
            </button>
          )}
        </div>
        {entry.summary === "" ? null : (
          <div className="lsp-trace-summary">{entry.summary}</div>
        )}
        {entry.cancels === undefined ? null : (
          <div className="lsp-trace-note">
            リクエスト #{String((entry.payload as { id?: unknown } | null)?.id)}{" "}
            をキャンセル
          </div>
        )}
        {entry.anomaly === undefined ? null : (
          <div className="lsp-trace-anomaly">⚠ {entry.anomaly}</div>
        )}
        {expanded && entry.payload !== undefined ? (
          <pre className="lsp-trace-payload">
            {JSON.stringify(entry.payload, null, 2)}
            {entry.cut === true
              ? `\n(一部を省略: 全体で ${String(entry.size ?? "?")} 文字)`
              : ""}
          </pre>
        ) : null}
      </div>
    </div>
  );
}

export function TraceView({
  store,
  ports,
}: {
  readonly store: LspTraceStore;
  readonly ports: TracePorts;
}) {
  const streams = useSyncExternalStore(
    (listener) => store.subscribe(listener),
    () => store.streams(),
  );
  // Open: the hosts record.
  useEffect(() => store.open(), [store]);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const [only, setOnly] = useState<string | undefined>(undefined);
  const [kinds, setKinds] = useState<ReadonlySet<TraceKind>>(ALL_KINDS);
  const [text, setText] = useState("");
  const [doc, setDoc] = useState("");
  const [full, setFull] = useState(store.full.join(", "));
  const [lastSeconds, setLastSeconds] = useState("30");
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [anchor, setAnchor] = useState<string | undefined>(undefined);
  const [lit, setLit] = useState<string | undefined>(undefined);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const [said, setSaid] = useState("");
  const [now, setNow] = useState(() => Date.now());
  // `:lsp trace {name}`: that server alone, each time it is asked.
  const asked = store.asked;
  useEffect(() => {
    setOnly(asked.server);
    setHidden(new Set());
  }, [asked.at, asked.server]);
  // A request's wait is counted as it goes.
  useEffect(() => {
    const timer = window.setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, []);
  const shown = useMemo(
    () =>
      new Set(
        streams
          .filter(
            (one) =>
              !hidden.has(one.key) &&
              (only === undefined || one.server === only),
          )
          .map((one) => one.key),
      ),
    [streams, hidden, only],
  );
  const rows = useMemo(
    () => traceRows(streams, { streams: shown, kinds, text, doc }),
    [streams, shown, kinds, text, doc],
  );
  const pairs = useMemo(() => tracePairs(streams), [streams]);
  const all = useMemo(() => {
    const map = new Map<string, TraceRow>();
    for (const stream of streams)
      for (const entry of stream.entries) {
        const key = rowKey(stream, entry.seq);
        map.set(key, { key, stream, entry });
      }
    return map;
  }, [streams]);
  const named = shown.size > 1;
  const partner = lit === undefined ? undefined : pairs.partner.get(lit);
  const cancel = lit === undefined ? undefined : pairs.cancelledBy.get(lit);

  // ---- the rows in sight ----------------------------------------------------------------
  const scroller = useRef<HTMLDivElement>(null);
  const heights = useRef(new Map<string, number>());
  const [scrollTop, setScrollTop] = useState(0);
  const [height, setHeight] = useState(0);
  // Counts the heights learned, so the rows are laid out again.
  const [, setMeasured] = useState(0);
  const [follow, setFollow] = useState(true);
  const [seenCount, setSeenCount] = useState(0);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el === null) return;
    const observer = new ResizeObserver(() => {
      setHeight(el.clientHeight);
    });
    observer.observe(el);
    setHeight(el.clientHeight);
    return () => {
      observer.disconnect();
    };
  }, []);
  const tops = new Array<number>(rows.length + 1);
  tops[0] = 0;
  for (let i = 0; i < rows.length; i++)
    tops[i + 1] = tops[i]! + (heights.current.get(rows[i]!.key) ?? ESTIMATE);
  const total = tops[rows.length] ?? 0;
  const firstIn = (y: number): number => {
    let lo = 0;
    let hi = rows.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (tops[mid + 1]! <= y) lo = mid + 1;
      else hi = mid;
    }
    return lo;
  };
  const from = firstIn(Math.max(0, scrollTop - MARGIN));
  const to = Math.min(rows.length, firstIn(scrollTop + height + MARGIN) + 1);
  const drawn = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = drawn.current;
    if (el === null) return;
    let changed = false;
    for (const child of el.children) {
      const key = (child as HTMLElement).dataset.row;
      if (key === undefined) continue;
      const h = (child as HTMLElement).offsetHeight;
      if (h > 0 && heights.current.get(key) !== h) {
        heights.current.set(key, h);
        changed = true;
      }
    }
    if (changed) setMeasured((n) => n + 1);
  }, [rows, from, to, expanded, named, now]);
  // Follow the newest line, unless scrolled up.
  useLayoutEffect(() => {
    const el = scroller.current;
    if (el === null || !follow) return;
    el.scrollTop = el.scrollHeight;
    setSeenCount(rows.length);
  }, [follow, rows.length, total]);
  const onScroll = () => {
    const el = scroller.current;
    if (el === null) return;
    setScrollTop(el.scrollTop);
    const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM;
    if (atBottom !== follow) setFollow(atBottom);
  };
  const unseen = follow ? 0 : Math.max(0, rows.length - seenCount);

  // ---- picking and copying --------------------------------------------------------------
  const pick = (row: TraceRow, event: ReactMouseEvent) => {
    setLit(row.key);
    if (event.shiftKey && anchor !== undefined) {
      const a = rows.findIndex((one) => one.key === anchor);
      const b = rows.findIndex((one) => one.key === row.key);
      if (a >= 0 && b >= 0) {
        const [lo, hi] = a < b ? [a, b] : [b, a];
        setSelected(new Set(rows.slice(lo, hi + 1).map((one) => one.key)));
        return;
      }
    }
    setAnchor(row.key);
    if (event.metaKey || event.ctrlKey) {
      const next = new Set(selected);
      if (next.has(row.key)) next.delete(row.key);
      else next.add(row.key);
      setSelected(next);
      return;
    }
    setSelected(new Set([row.key]));
  };
  const expand = (row: TraceRow) => {
    const next = new Set(expanded);
    if (next.has(row.key)) next.delete(row.key);
    else next.add(row.key);
    setExpanded(next);
  };
  const versions = useMemo(() => versionsOf(navigator.userAgent), []);
  const copy = (what: string, text: string, count: number) => {
    ports.writeClipboard(text).then(
      () => {
        setSaid(`${what}をコピーしました（${String(count)} 行）`);
      },
      (failure: unknown) => {
        ports.reportFailure(failure);
      },
    );
  };
  const copyRows = (what: string, chosen: readonly TraceRow[]) => {
    copy(
      what,
      transcript(chosen, streams, expanded, versions, Date.now()),
      chosen.length,
    );
  };
  const lastRows = (): readonly TraceRow[] => {
    const seconds = Number(lastSeconds);
    const newest = rows.at(-1)?.entry.at ?? 0;
    if (!Number.isFinite(seconds) || seconds <= 0) return rows;
    return rows.filter((row) => row.entry.at >= newest - seconds * 1000);
  };
  const applyFull = () => {
    store.setFull(full.split(/[\s,]+/u));
  };

  return (
    <div className="lsp-trace">
      <div className="lsp-trace-toolbar">
        <div className="lsp-trace-bar">
          <span
            className={`lsp-trace-recording${store.on ? " lsp-trace-on" : ""}`}
            title="開いている間と editor.lsp_trace が真の間、ホストが会話を記録します"
          >
            {store.on ? "● 記録中" : "○ 記録していません"}
          </span>
          {streams.length === 0 ? (
            <span className="lsp-trace-dim">
              言語サーバーの記録はまだありません
            </span>
          ) : null}
          {streams.map((stream) => (
            <label
              key={stream.key}
              className="lsp-trace-chip"
              title={streamLabel(stream)}
            >
              <input
                type="checkbox"
                className="mac-checkbox"
                checked={shown.has(stream.key)}
                onChange={(event) => {
                  const next = new Set(hidden);
                  if (event.target.checked) {
                    next.delete(stream.key);
                    if (only !== undefined && stream.server !== only) {
                      // Leaving `:lsp trace {name}`'s one server: the rest
                      // are hidden as they were shown.
                      for (const one of streams)
                        if (one.server !== only && one.key !== stream.key)
                          next.add(one.key);
                      setOnly(undefined);
                    }
                  } else next.add(stream.key);
                  setHidden(next);
                }}
              />
              {stream.server}
              <span className="lsp-trace-dim"> {stream.host}</span>
            </label>
          ))}
          {KIND_LABELS.map(([kind, label]) => (
            <label key={kind} className="lsp-trace-chip">
              <input
                type="checkbox"
                className="mac-checkbox"
                checked={kinds.has(kind)}
                onChange={(event) => {
                  const next = new Set(kinds);
                  if (event.target.checked) next.add(kind);
                  else next.delete(kind);
                  setKinds(next);
                }}
              />
              {label}
            </label>
          ))}
        </div>
        <div className="lsp-trace-bar">
          <input
            className={`mac-field ${PAGE_INPUT} lsp-trace-field`}
            placeholder="メソッド・要約・テキストで絞り込み"
            value={text}
            onChange={(event) => {
              setText(event.target.value);
            }}
          />
          <input
            className={`mac-field ${PAGE_INPUT} lsp-trace-field`}
            placeholder="ドキュメント（URI の一部）"
            value={doc}
            onChange={(event) => {
              setDoc(event.target.value);
            }}
          />
          <input
            className={`mac-field ${PAGE_INPUT} lsp-trace-field`}
            placeholder="省略せず残すメソッド（カンマ区切り）"
            title="これらのメソッドのペイロードは長くても切り詰めずに記録します（秘密は伏せたまま）"
            value={full}
            onChange={(event) => {
              setFull(event.target.value);
            }}
            onBlur={applyFull}
            onKeyDown={(event) => {
              if (event.key === "Enter") applyFull();
            }}
          />
        </div>
        <div className="lsp-trace-bar">
          <button
            type="button"
            className="mac-button"
            disabled={selected.size === 0}
            onClick={() => {
              copyRows(
                "選択",
                rows.filter((row) => selected.has(row.key)),
              );
            }}
          >
            選択をコピー（{String(selected.size)}）
          </button>
          <button
            type="button"
            className="mac-button"
            onClick={() => {
              copyRows("表示中の会話", rows);
            }}
          >
            表示中をコピー
          </button>
          <span className="lsp-trace-last">
            <button
              type="button"
              className="mac-button"
              onClick={() => {
                copyRows(`直近 ${lastSeconds} 秒`, lastRows());
              }}
            >
              直近
            </button>
            <input
              className={`mac-field ${PAGE_INPUT} lsp-trace-seconds`}
              value={lastSeconds}
              inputMode="numeric"
              onChange={(event) => {
                setLastSeconds(event.target.value);
              }}
            />
            秒をコピー
          </span>
          <button
            type="button"
            className="mac-button"
            onClick={() => {
              copy("JSON Lines", jsonLines(rows), rows.length);
            }}
          >
            JSON Lines をコピー
          </button>
          <button
            type="button"
            className="mac-button"
            onClick={() => {
              store.clear();
              setSelected(new Set());
              setExpanded(new Set());
              setLit(undefined);
              heights.current.clear();
              setSaid("");
            }}
          >
            クリア
          </button>
          <span className="lsp-trace-dim">
            {String(rows.length)} 行{said === "" ? "" : ` · ${said}`}
          </span>
        </div>
      </div>
      <div className="lsp-trace-scroller" ref={scroller} onScroll={onScroll}>
        <div className="lsp-trace-space" style={{ height: total }}>
          <div
            ref={drawn}
            style={{
              position: "absolute",
              top: tops[from] ?? 0,
              left: 0,
              right: 0,
            }}
          >
            {rows.slice(from, to).map((row) => (
              <div key={row.key} data-row={row.key}>
                <Bubble
                  row={row}
                  state={
                    row.entry.kind === "request"
                      ? requestState(row, all, pairs, now)
                      : undefined
                  }
                  selected={selected.has(row.key)}
                  lit={
                    row.key === lit ||
                    row.key === partner ||
                    row.key === cancel ||
                    (lit !== undefined &&
                      pairs.cancelledBy.get(row.key) === lit)
                  }
                  expanded={expanded.has(row.key)}
                  named={named}
                  onPick={pick}
                  onExpand={expand}
                />
              </div>
            ))}
          </div>
        </div>
      </div>
      {unseen > 0 ? (
        <div className="mac-float lsp-trace-unseen">
          <button
            type="button"
            className="mac-button"
            data-size="small"
            onClick={() => {
              setFollow(true);
            }}
          >
            一時停止中 · 新しい行 {String(unseen)} 件 ↓
          </button>
        </div>
      ) : null}
    </div>
  );
}

export function LspTraceWindows({
  controller,
  store,
  ports,
}: {
  readonly controller: EditorController;
  readonly store: LspTraceStore;
  readonly ports: TracePorts;
}) {
  useSyncExternalStore(
    (listener) => controller.subscribe(listener),
    () => controller.chrome.now(),
  );
  const buffer = ownBuffer(controller.session, "lspTrace");
  if (buffer === undefined) return null;
  return (
    <>
      {[...controller.windows.mounted.values()].flatMap((m) =>
        m.buffer !== buffer
          ? []
          : [
              createPortal(
                <div
                  className="lsp-trace-window"
                  onPointerDown={() => {
                    controller.goToWindowOf(m.window);
                  }}
                >
                  <TraceView store={store} ports={ports} />
                </div>,
                m.host,
                `lsp-trace-${String(m.window)}`,
              ),
            ],
      )}
    </>
  );
}
