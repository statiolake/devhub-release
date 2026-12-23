/**
 * The Token Manager's page: who used how many tokens.
 *
 * Main adds the transcripts up (`model/tokenReport.ts`); this draws one
 * report, asked for again every `TOKENS_REFRESH_MS` while the window is
 * visible — each ask reads only what the transcripts gained since
 * the last (`main/tokenUsage/`).
 *
 * Three choices, each a radio group the arrow keys move along: the range
 * (Claude's 5-hour window first, since that is what limits the person), what
 * the rows are (Agents, tasks, Workspaces, roles, models), and the view —
 * without cache (raw counts) or cache-aware (weighted by list price, with the
 * hit rate and the estimated cost). The view switches without asking main:
 * a report carries both.
 *
 * Above the table, the totals: a few figures and one bar of where the input
 * went (uncached, cache read, cache write 5 min and 1 h). Each row has a
 * sparkline of its tokens (or cost) over the range. The table walks as the
 * process tree does: ↑ ↓ move, → opens an Agent's subagents (a task's or a
 * Workspace's Agents), ← closes (`TreeTable`), and every column heading sorts.
 */

import { namesOfMachine } from "../model/machineId";
import { tokenCount } from "../model/amounts";
import { reportText, type ReportText } from "../model/tokenReportWords";
import { useCallback, useMemo, useState } from "react";
import {
  type TokenGrouping,
  type TokenQueryWire,
  TOKEN_RANGE_KINDS,
  type TokenRangeKind,
  type TokenReportWire,
  type TokenRowWire,
  type TokenView,
} from "../ipc/tokenUsage";
import { formatCost, formatRate } from "../model/tokenFigures";
import type { TokenManagerApi } from "../ipc/tokenManager";
import { extraUsageRemaining } from "../model/usage";
import { usePolled } from "../shell/components/polled";
import {
  TreeTable,
  shownRows,
  useToggled,
  type RowFace,
} from "../shell/components/TreeTable";
import { OwnWindowBar, type SayFailed } from "../shell/pageNotices/OwnWindow";
import { useCopied } from "../shell/components/shell/copying";
import { Failure, Waiting } from "../shell/components/shell/SurfaceState";
import { COPIED_LABEL, RETRY_LABEL } from "../model/noticeWords";
import { failureNotice } from "../shell/failure";
import { copyDetail } from "../shell/pageNotices/copyDetail";
import { countedAtDearest, modelLabel } from "../model/tokenPrices";
import {
  DEFAULT_SORT,
  TOKEN_COLUMNS,
  inputParts,
  priced,
  unpricedWords,
  sortTokenRows,
  columnOf,
  type TokenColumnKey,
  type TokenSort,
} from "./tokenRows";
import { clockTime } from "../model/clockTime";
import { machinePrefix } from "../model/machineName";

/** The report's texts, in the page's language. */
const said = (text: ReportText | readonly ReportText[]) =>
  reportText(text, "ja");

/** How often the visible window asks again. */
export const TOKENS_REFRESH_MS = 5_000;

const RANGES = TOKEN_RANGE_KINDS.map((key) => ({
  key,
  label: said({ word: key }),
}));

const GROUPINGS: readonly { key: TokenGrouping; label: string }[] = [
  { key: "agent", label: "エージェント" },
  { key: "task", label: "タスク" },
  { key: "workspace", label: "ワークスペース" },
  { key: "role", label: "役割" },
  { key: "model", label: "モデル" },
];

const VIEWS: readonly { key: TokenView; label: string; title: string }[] = [
  {
    key: "raw",
    label: "生の値",
    title:
      "処理したすべてのトークン: 入力、キャッシュ読み取り、キャッシュ書き込み、出力",
  },
  {
    key: "weighted",
    label: "キャッシュ考慮",
    title:
      "定価で重み付け: キャッシュ読み取りは安く、書き込みは高い。ヒット率と見積もり費用付き",
  },
];

/**
 * A row of buttons of which one is chosen, with a radio group's keys
 * (`accessibility/roleKeys.ts`).
 */
function Segmented<K extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: readonly { key: K; label: string; title?: string }[];
  value: K;
  onChange: (key: K) => void;
}) {
  return (
    <div className="mac-segmented" role="radiogroup" aria-label={label}>
      {options.map((one) => (
        <button
          key={one.key}
          type="button"
          className="mac-button"
          role="radio"
          aria-checked={value === one.key}
          title={one.title}
          onClick={() => {
            onChange(one.key);
          }}
        >
          {one.label}
        </button>
      ))}
    </div>
  );
}

/** A value for `<input type="datetime-local">`, in local time. */
function localInput(ms: number): string {
  const at = new Date(ms - new Date(ms).getTimezoneOffset() * 60_000);
  return at.toISOString().slice(0, 16);
}

/** Minor units of a currency (cents for USD), as money. */
function formatMinor(minor: number, currency: string | undefined): string {
  const code = currency ?? "USD";
  try {
    return new Intl.NumberFormat("en-US", {
      style: "currency",
      currency: code,
    }).format(minor / 100);
  } catch {
    return `${(minor / 100).toFixed(2)} ${code}`;
  }
}

/**
 * Claude's extra usage this month ("usage credits", `/usage-credits`): what
 * Claude Code spends by itself, with no key, past the plan's limit, up to
 * the monthly spend limit. Anthropic's own figures, from the usage endpoint
 * the CLI reads (`GET /api/oauth/usage`, `extra_usage`): they count every
 * use of the plan, in DevHub or not. Not the Max plan's monthly API credits,
 * which DevHub's Agent SDK backend spends with the API key
 * (`docs/claude-billing.md`).
 */
export function ExtraUsageMonth({ report }: { report: TokenReportWire }) {
  const extra = report.extraUsage;
  if (extra === undefined) return null;
  const remaining = extraUsageRemaining(extra);
  const money = (minor: number | undefined) =>
    minor === undefined ? "—" : formatMinor(minor, extra.currency);
  return (
    <section className="tm-header tk-api" aria-label="今月の Extra usage">
      <div className="tm-header-top">
        <div className="tm-meter-caption">
          <span className="tm-caption">今月の Extra usage</span>
          <span className="tm-figure">
            {extra.enabled ? "オン" : "オフまたは使い切り"} · 取得{" "}
            {clockTime(extra.readAt, report.takenAt)}
          </span>
        </div>
        <span className="tm-of tk-source">
          Claude プランの使用クレジット（Anthropic
          の使用量エンドポイントから取得）— DevHub
          以外も含むプランのすべての使用分。Console の API クレジットではない
        </span>
      </div>
      <dl className="tk-figures">
        <Figure
          label="Extra usage の使用額"
          value={money(extra.used)}
          title="Anthropic の使用量エンドポイントによる、今月の Extra usage の支出"
        />
        <Figure
          label="月間上限"
          value={
            extra.monthlyLimit === undefined
              ? "未設定"
              : money(extra.monthlyLimit)
          }
          title="Claude の Settings > Usage（/usage-credits）で設定した月間の支出上限"
        />
        <Figure
          label="残り"
          value={
            remaining === undefined
              ? extra.monthlyLimit === undefined && extra.enabled
                ? "無制限"
                : "—"
              : money(remaining)
          }
          title="月間上限から Extra usage を引いた額"
        />
      </dl>
    </section>
  );
}

/**
 * The month's API side (`[claude]`): DevHub's own tracking of its API use
 * this calendar month (UTC) — the requests its Agents ran on the API backend,
 * at list price — and the hard limit less it. Only DevHub's use of the key;
 * use elsewhere is not counted. Never a balance.
 */
export function ApiMonth({ report }: { report: TokenReportWire }) {
  const api = report.api;
  if (api === undefined) return null;
  const { credit, devhub } = api;
  // Requests with no price: not in the spend, at the dearest in what is left.
  const unpriced = credit.unpricedModels;
  const counted =
    unpriced === undefined || credit.limitUsd <= 0
      ? ""
      : `。上限までの残りでは、${countedAtDearest(unpriced)}`;
  return (
    <section className="tm-header tk-api" aria-label="今月の API 支出">
      <div className="tm-header-top">
        <div className="tm-meter-caption">
          <span className="tm-caption">今月の API（DevHub）</span>
          <span className="tm-figure">
            {clockTime(api.from, report.takenAt)} から
          </span>
        </div>
        <span className="tm-of tk-source">
          {credit.exhausted !== undefined
            ? `${clockTime(credit.exhausted.at, report.takenAt)}に API がリクエストを拒否: クレジット残高が不足しているため、DevHub は API を使わない`
            : "DevHub 自身の集計: DevHub のエージェントが API キーで行ったリクエストを定価で計算 — ほかでのキーの使用は含まない。残高ではない"}
          {counted}
          {credit.unread === undefined
            ? null
            : credit.unread.kind === "reading"
              ? "。まだ集計中のため、これまでに読んだ分だけ"
              : `。読めない記録があり、読めた分だけ: ${credit.unread.why}`}
        </span>
      </div>
      <dl className="tk-figures">
        <Figure
          label="今月の API 支出"
          value={`~${formatCost(credit.spendUsd)}${unpriced === undefined ? "" : "+"}`}
          title={[
            "DevHub が集計した今月の API 費用: DevHub のエージェントによる API 課金リクエストを定価で計算",
            unpricedWords(devhub),
          ]
            .filter((part) => part !== undefined)
            .join("。")}
        />
        {credit.limitUsd <= 0 ? null : (
          <Figure
            label="上限までの残り"
            value={formatCost(credit.remainingUsd)}
            title={`月間の上限 ${formatCost(credit.limitUsd)} から、DevHub が数えた今月の支出を引いた額。支出が上限に達すると、DevHub は API キーを選ばず、API で動くエージェントをサブスクリプションに戻す`}
          />
        )}
        <Figure
          label="API での DevHub"
          value={tokenCount(devhub.total)}
          title="今月、DevHub のエージェントが Agent SDK バックエンド（API キー）で使ったトークン"
        />
      </dl>
    </section>
  );
}

function Figure({
  label,
  value,
  title,
}: {
  label: string;
  value: string;
  title?: string;
}) {
  return (
    <div className="tk-figure" title={title}>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function Summary({
  report,
  view,
}: {
  report: TokenReportWire;
  view: TokenView;
}) {
  const { totals, range } = report;
  const parts = inputParts(totals, view);
  const percent = (share: number) => `${(share * 100).toFixed(2)}%`;
  const unit = view === "raw" ? "" : "（重み付き）";
  const missing = unpricedWords(totals);
  return (
    <section className="tm-header tk-summary" aria-label="トークンの合計">
      <div className="tm-header-top">
        <div className="tm-meter-caption">
          <span className="tm-caption">{said({ word: range.kind })}</span>
          <span className="tm-figure">
            {clockTime(range.from, report.takenAt)} –{" "}
            {clockTime(range.to, report.takenAt)}
          </span>
        </div>
        <span className="tm-of tk-source">
          {said(range.source)}
          {range.resetsAt === undefined
            ? ""
            : ` · ${clockTime(range.resetsAt, report.takenAt)}にリセット`}
        </span>
      </div>
      <dl className="tk-figures">
        {view === "raw" ? (
          <>
            <Figure
              label="合計トークン"
              value={tokenCount(totals.total)}
              title={columnOf("raw", "total").title}
            />
            <Figure
              label="処理済みの入力"
              value={tokenCount(totals.processedInput)}
            />
            <Figure label="出力" value={tokenCount(totals.output)} />
            <Figure
              label="リクエスト"
              value={totals.requests.toLocaleString("en-US")}
            />
          </>
        ) : (
          <>
            <Figure
              label="見積もり費用"
              value={priced(totals, formatCost(totals.cost))}
              title="Anthropic の API 定価での見積もり。Claude プランではこの額は請求されない"
            />
            <Figure
              label="重み付き入力"
              value={priced(totals, tokenCount(totals.weightedInput))}
              title="基本入力価格に換算した入力トークン"
            />
            <Figure label="出力" value={tokenCount(totals.output)} />
            <Figure
              label="キャッシュヒット率"
              value={formatRate(totals.hitRate)}
              title={columnOf("weighted", "hitRate").title}
            />
          </>
        )}
      </dl>
      <div
        className="tm-meter tk-input"
        role="img"
        aria-label={`入力${unit}: ${parts.map((part) => `${part.label} ${tokenCount(part.amount)}（${percent(part.share)}）`).join(", ")}`}
      >
        {parts.map((part) =>
          part.amount > 0 ? (
            <span
              key={part.key}
              data-part={part.key}
              title={`${part.label}: ${tokenCount(part.amount)}${unit} (${percent(part.share)})`}
              style={{ width: percent(part.share) }}
            />
          ) : null,
        )}
      </div>
      <ul className="tm-legend" aria-label="入力の内訳">
        {parts.map((part) => (
          <li key={part.key}>
            <span
              className="tm-swatch"
              data-part={part.key}
              aria-hidden="true"
            />
            <span className="tm-caption">{part.label}</span>
            <span className="tm-figure">{tokenCount(part.amount)}</span>
          </li>
        ))}
      </ul>
      {view === "weighted" ? (
        <p className="tk-note">
          費用は Anthropic の API 定価（{report.prices.asOf}{" "}
          時点の価格）での見積もり。Claude プランではこの額は請求されず、5
          時間枠と週間枠が上限になる。
          {missing === undefined
            ? ""
            : ` ${missing}。「+」の付いた値はその分を欠いている。`}
        </p>
      ) : null}
      {report.overlapping ? (
        <p className="tk-note">
          2
          つのタスクに同時に結び付いたエージェントは両方に計上されるため、行の合計は全体より多くなる。
        </p>
      ) : null}
    </section>
  );
}

/** The row's own trend over the range; its last bucket in the accent. */
function Sparkline({
  series,
  label,
}: {
  series: readonly number[];
  label: string;
}) {
  const width = 64;
  const height = 16;
  const max = Math.max(...series, 0);
  if (max <= 0 || series.length < 2)
    return <span className="tk-spark" aria-hidden="true" />;
  const x = (index: number) => (index / (series.length - 1)) * (width - 4) + 2;
  const y = (value: number) => height - 2 - (value / max) * (height - 4);
  const points = series
    .map((value, index) => `${x(index).toFixed(1)},${y(value).toFixed(1)}`)
    .join(" ");
  const last = series.length - 1;
  return (
    <svg
      className="tk-spark"
      viewBox={`0 0 ${String(width)} ${String(height)}`}
      width={width}
      height={height}
      role="img"
      aria-label={label}
    >
      <title>{label}</title>
      <polyline points={points} />
      <circle cx={x(last)} cy={y(series[last] ?? 0)} r={2} />
    </svg>
  );
}

function sparkLabel(
  row: TokenRowWire,
  view: TokenView,
  report: TokenReportWire,
): string {
  const series = view === "raw" ? row.series : row.costSeries;
  let peak = 0;
  series.forEach((value, index) => {
    if (value > (series[peak] ?? 0)) peak = index;
  });
  const at = report.range.from + peak * report.bucketMs;
  const value = series[peak] ?? 0;
  return `ピーク ${view === "raw" ? tokenCount(value) : formatCost(value)}（${clockTime(at, report.takenAt)} 頃）`;
}

function detailOf(row: TokenRowWire): string | undefined {
  const parts = [
    row.detail === undefined ? undefined : said(row.detail),
    row.kind === "agent" && row.role !== undefined && row.role !== "outside"
      ? said({ word: row.role })
      : undefined,
    row.kind === "agent" || row.kind === "task" || row.kind === "workspace"
      ? row.models.slice(0, 3).map(modelLabel).join(", ")
      : undefined,
  ].filter((part) => part !== undefined && part !== "");
  return parts.length === 0 ? undefined : parts.join(" · ");
}

/** A row as the view draws it: its name, its trend and the view's columns. */
function face(
  row: TokenRowWire,
  view: TokenView,
  report: TokenReportWire,
): RowFace {
  const detail = detailOf(row);
  return {
    marks: { "data-kind": row.kind },
    title: detail,
    name: (
      <>
        <span className="tm-label">{said(row.label)}</span>
        {detail === undefined ? null : (
          <span className="tm-detail">{detail}</span>
        )}
      </>
    ),
    cells: (
      <>
        <div role="gridcell" className="tk-trend">
          <Sparkline
            series={view === "raw" ? row.series : row.costSeries}
            label={sparkLabel(row, view, report)}
          />
        </div>
        {TOKEN_COLUMNS[view].map((column) => (
          <div
            key={column.key}
            role="gridcell"
            className="tm-num"
            data-column={column.key}
            title={
              column.key === "cost" || column.key === "weightedInput"
                ? unpricedWords(row.totals)
                : undefined
            }
          >
            {column.text(row.totals)}
          </div>
        ))}
      </>
    ),
  };
}

function Sources({ report }: { report: TokenReportWire }) {
  const said = report.sources.filter(
    (one) => one.problem !== undefined || one.catchingUp === true,
  );
  if (said.length === 0) return null;
  return (
    <ul className="tk-sources" aria-label="トランスクリプト">
      {said.map((one) => (
        <li key={`${one.machine}/${one.cli}/${one.root}`}>
          {machinePrefix(namesOfMachine(one.machine))}
          {one.problem === undefined
            ? `${one.cli === "claude" ? "Claude" : "Codex"} の古いトランスクリプトを読み込み中: 数値は増えます。`
            : `${one.cli === "claude" ? "Claude" : "Codex"} を読み込めませんでした: ${one.problem}`}
        </li>
      ))}
    </ul>
  );
}

export function TokensView({
  client,
  onError,
  onClose,
}: {
  client: TokenManagerApi;
  onError: SayFailed;
  onClose: () => void;
}) {
  const [range, setRange] = useState<TokenRangeKind>("window5h");
  const [custom, setCustom] = useState(() => {
    const now = Date.now();
    return { from: now - 24 * 3_600_000, to: now };
  });
  const [by, setBy] = useState<TokenGrouping>("agent");
  const [view, setView] = useState<TokenView>("raw");
  const [sort, setSort] = useState<TokenSort>({
    key: DEFAULT_SORT.raw,
    ascending: false,
  });
  const [opened, toggle] = useToggled();
  const [copied, sayCopied] = useCopied<true>();
  const query: TokenQueryWire = useMemo(
    () =>
      range === "custom"
        ? { range, by, from: custom.from, to: custom.to }
        : { range, by },
    [range, by, custom],
  );
  const {
    value: report,
    failure,
    again,
  } = usePolled(
    useCallback(() => client.tokens(query), [client, query]),
    {
      everyMs: TOKENS_REFRESH_MS,
      unread: "トランスクリプトを読み込めませんでした",
      onError,
    },
  );

  const chooseView = useCallback((next: TokenView) => {
    setView(next);
    setSort({ key: DEFAULT_SORT[next], ascending: false });
  }, []);
  const rows = useMemo(
    () =>
      shownRows(
        report?.rows ?? [],
        (level) => sortTokenRows(level, view, sort),
        // Every row is folded until opened.
        (row) => opened.has(row.id),
      ),
    [report, view, sort, opened],
  );
  const sortBy = (key: TokenColumnKey) => {
    setSort((current) =>
      current.key === key
        ? { key, ascending: !current.ascending }
        : { key, ascending: false },
    );
  };

  const copy = () => {
    void client.copyTokens(query, view).then(
      () => {
        sayCopied(true);
      },
      (error: unknown) => {
        onError(failureNotice(error, "コピーできませんでした"));
      },
    );
  };

  const columns = TOKEN_COLUMNS[view];
  return (
    <>
      <OwnWindowBar title="Token Manager">
        <Segmented
          label="表示"
          options={VIEWS}
          value={view}
          onChange={chooseView}
        />
        <button
          type="button"
          className="mac-button tm-copy"
          disabled={report === undefined}
          onClick={copy}
        >
          {copied ? COPIED_LABEL : "表をコピー"}
        </button>
      </OwnWindowBar>
      <div className="tm-above">
        <div className="tk-controls">
          <Segmented
            label="期間"
            options={RANGES}
            value={range}
            onChange={setRange}
          />
          <Segmented
            label="グループ化"
            options={GROUPINGS}
            value={by}
            onChange={setBy}
          />
          {range === "custom" ? (
            <div className="tk-custom">
              <label>
                <span className="tm-caption">開始</span>
                <input
                  className="mac-field"
                  type="datetime-local"
                  value={localInput(custom.from)}
                  onChange={(event) => {
                    const at = Date.parse(event.target.value);
                    if (Number.isFinite(at))
                      setCustom((current) => ({ ...current, from: at }));
                  }}
                />
              </label>
              <label>
                <span className="tm-caption">終了</span>
                <input
                  className="mac-field"
                  type="datetime-local"
                  value={localInput(custom.to)}
                  onChange={(event) => {
                    const at = Date.parse(event.target.value);
                    if (Number.isFinite(at))
                      setCustom((current) => ({ ...current, to: at }));
                  }}
                />
              </label>
            </div>
          ) : null}
        </div>
        {report === undefined ? null : (
          <>
            <Summary report={report} view={view} />
            {report.extraUsage === undefined ? null : (
              <ExtraUsageMonth report={report} />
            )}
            {report.api === undefined ? null : <ApiMonth report={report} />}
            <Sources report={report} />
          </>
        )}
      </div>
      {report === undefined && failure !== undefined ? (
        <Failure
          {...failure}
          actions={{
            primary: { label: RETRY_LABEL, run: again },
            quiet: copyDetail(failure),
          }}
        />
      ) : report === undefined ? (
        <Waiting label="トランスクリプトを読み込み中…" />
      ) : (
        <TreeTable
          className="tk-table"
          data-view={view}
          aria-label="トークン"
          rows={rows}
          draw={(row) => face(row, view, report)}
          onToggle={toggle}
          onClose={onClose}
          empty={
            <div className="tm-loading mac-caption">
              この期間にリクエストはありません。
            </div>
          }
          columns={
            <div role="row" className="tm-row tm-columns tk-row">
              <div role="columnheader" className="tm-name">
                {GROUPINGS.find((one) => one.key === by)?.label}
              </div>
              <div role="columnheader" className="tk-trend">
                推移
              </div>
              {columns.map((column) => (
                <div
                  key={column.key}
                  role="columnheader"
                  className="tm-num"
                  data-column={column.key}
                  aria-sort={
                    sort.key === column.key
                      ? sort.ascending
                        ? "ascending"
                        : "descending"
                      : "none"
                  }
                >
                  <button
                    type="button"
                    className="mac-hit tk-sort"
                    title={column.title}
                    onClick={() => {
                      sortBy(column.key);
                    }}
                  >
                    {column.label}
                  </button>
                </div>
              ))}
            </div>
          }
        />
      )}
    </>
  );
}
