/*
 * The corners of the main surfaces, as DevHub's own Electron lays them out
 * from the real stylesheets (docs/design-language.md, "Shape"): every corner
 * is one of the four steps; nothing is rounder than the shape that holds it;
 * a shape whose corner sits inside its container's corner takes what is left
 * of that corner (outer − inset, down to a step; a row is the list's own
 * step instead); and a ground flush to a rounded container's corner does not
 * poke a square corner out of it.
 */
import { needs } from "../../model/needs.testKit";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  LAYOUT_DIR,
  layOut,
  lacksLayout,
  type Cornered,
} from "./layoutPage.testKit";

const SHEETS = [
  "shell/styles/tokens.css",
  "shell/styles/shell.css",
  "shell/styles/macos.css",
  "shell/styles/toast.css",
  "shell/components/tabStrip/tabStrip.css",
  "shell/statusBar/statusBar.css",
  "shell/tooltip/tooltipPage.css",
  "shell/conversation/conversation.css",
  "shell/agents/orchestrator.css",
  "settings/settings.css",
];

const GLYPH = `<svg viewBox="0 0 16 16" width="16" height="16"><path d="M3 2h7l3 3v9H3z"/></svg>`;

const row = (text: string, more = "") =>
  `<button class="mac-list-row" ${more}><span class="mac-list-glyph">${GLYPH}</span><span class="mac-list-text"><span class="mac-list-title">${text}</span></span></button>`;

/** Each main surface, in the primitives' own markup (docs/design/primitives.md). */
const SURFACES: Readonly<Record<string, string>> = {
  controls: `<div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;padding:12px;background:var(--surface)">
    <button class="mac-button">既定</button>
    <button class="mac-button" data-kind="primary">決定</button>
    <button class="mac-button" data-size="small">小</button>
    <button class="mac-icon-button">${GLYPH}</button>
    <button class="mac-icon-button" data-size="small">${GLYPH}</button>
    <input class="mac-field" value="欄" style="width:80px">
    <select class="mac-popup"><option>選ぶ</option></select>
    <input type="checkbox" class="mac-checkbox" checked>
    <input type="checkbox" class="mac-switch" role="switch" checked>
    <div class="mac-segmented" role="radiogroup"><button class="mac-button" role="radio" aria-checked="true">メモリ</button><button class="mac-button" role="radio" aria-checked="false">CPU</button></div>
    <kbd class="mac-keycap">⌘K</kbd>
    <span class="mac-badge">3</span>
    <span class="mac-flag">下書き</span>
    <span class="mac-place-chip">main</span>
    <a class="mac-item-link">#235</a>
  </div>`,
  menu: `<div class="mac-float mac-menu" role="menu" style="position:static;width:220px">${row("名前を変える", 'role="menuitem"')}${row("閉じる", 'role="menuitem" aria-selected="true"')}</div>`,
  picker: `<div class="picker-layer mac" style="position:static"><div class="picker" style="position:static;width:520px">
    <div class="mac-field-box picker-search"><input class="picker-input" value="検索"><span class="picker-count mac-caption">2 件</span></div>
    <div class="picker-body"><div class="picker-list"><ul class="mac-list picker-results"><li>${row("一つ目", 'aria-selected="true"')}</li><li>${row("二つ目")}</li></ul></div></div>
    <footer class="picker-footer"><div class="picker-note mac-caption">⏎ 開く</div></footer>
  </div></div>`,
  dialog: `<div class="mac-dialog mac" style="position:static">
    <h2 class="mac-dialog-title">名前を変える</h2>
    <input class="mac-field mac-dialog-field" value="devhub">
    <div class="mac-dialog-actions"><button class="mac-button">キャンセル</button><button class="mac-button" data-kind="primary">変える</button></div>
  </div>`,
  notice: `<div class="toast notice" style="position:static;width:320px">
    <span class="toast-mark mac-severity mac-severity-error"></span>
    <p class="toast-summary">保存できませんでした</p>
    <p class="toast-detail">ディスクがいっぱいです。</p>
    <div class="toast-actions"><button class="mac-button toast-action">もう一度</button></div>
    <button class="mac-icon-button toast-close">${GLYPH}</button>
  </div>`,
  tooltip: `<div class="mac-float tooltip-box" data-shape="code" style="position:static;width:220px"><div class="tooltip-line-text">5 時間の枠</div><div class="tooltip-meter"><div class="tooltip-meter-track"><div class="tooltip-meter-fill" style="width:40%"></div></div></div></div>`,
  floats: `<div style="display:flex;gap:12px;align-items:start;padding:12px">
    <div class="mac-float" style="position:static"><div class="mac-list">${row("並")}</div></div>
    <div class="mac-float" data-shape="panel" style="position:static"><textarea class="mac-field" data-size="panel">入力</textarea></div>
    <div class="mac-float" data-shape="code" style="position:static"><code>const a = 1</code></div>
  </div>`,
  tabs: `<div class="devhub-tabs" role="tablist" style="position:static">
    <div class="mac-hit devhub-tab" role="tab" aria-selected="true"><span class="devhub-tab-icon">${GLYPH}</span><span class="devhub-tab-label">main.ts</span><button class="mac-icon-button devhub-tab-close" data-size="small">${GLYPH}</button></div>
    <div class="mac-hit devhub-tab" role="tab" aria-selected="false"><span class="devhub-tab-icon">${GLYPH}</span><span class="devhub-tab-label">README.md</span></div>
    <button class="mac-icon-button devhub-tabs-new">${GLYPH}</button>
  </div>
  <div style="display:flex;gap:4px;padding:8px"><button class="mac-inner-tab" aria-selected="true"><span class="mac-inner-tab-name">出力</span></button><button class="mac-inner-tab"><span class="mac-inner-tab-name">問題</span></button></div>`,
  statusBar: `<div class="status-bar" style="position:static"><div class="status-bar-items">
    <button class="status-bar-item"><span class="status-bar-icon">${GLYPH}</span><span>main</span></button>
    <div class="status-bar-item status-bar-choices mac-segmented" role="radiogroup"><button class="mac-button" data-size="small" role="radio" aria-checked="true">計画</button><button class="mac-button" data-size="small" role="radio" aria-checked="false">実行</button></div>
    <span class="status-bar-spacer"></span>
    <button class="status-bar-item" aria-checked="true"><span>UTF-8</span></button>
  </div></div>`,
  conversation: `<div class="conversation-readable" style="display:flex;flex-direction:column;gap:12px;padding:12px;background:var(--surface)">
    <div class="conversation-user-text">これを直して</div>
    <div class="conversation-tool-body"><pre>pnpm test</pre></div>
    <pre class="conversation-code"><code>const a = 1;</code></pre>
    <div class="mac-card conversation-request">
      <div class="conversation-request-title">Bash</div>
      <div class="conversation-request-scroll"><pre class="conversation-request-command">rm -rf build</pre></div>
      <div class="conversation-request-choices"><button class="mac-button conversation-request-choice"><span class="conversation-request-label">許可</span></button><button class="mac-button conversation-request-choice"><span class="conversation-request-label">拒否</span></button></div>
    </div>
    <div class="conversation-composer"><div class="conversation-composer-box"><textarea class="conversation-composer-input">続き</textarea></div></div>
  </div>`,
  orchestrator: `<div style="padding:12px;background:var(--surface)"><div class="orchestrator-node" style="position:static;width:200px"><div>primitives-2</div><span class="mac-flag">作業中</span></div></div>`,
  settings: `<div class="mac settings-window"><header class="settings-toolbar"><div class="settings-tabs"><button class="mac-hit settings-tab" aria-selected="true"><span class="settings-tab-glyph">${GLYPH}</span>一般</button><button class="mac-hit settings-tab"><span class="settings-tab-glyph">${GLYPH}</span>表示</button></div></header>
    <div class="settings-body"><section class="sf-group"><h2 class="sf-group-heading">表示</h2><div class="sf-box">
      <div class="sf-row"><div class="sf-name"><span class="sf-label">文字の大きさ</span></div><div class="sf-value"><input class="mac-field sf-narrow" value="13"></div></div>
      <div class="sf-row"><div class="sf-name"><span class="sf-label">タイトルバー</span></div><div class="sf-value"><input type="checkbox" class="mac-switch" role="switch" checked></div></div>
    </div></section></div></div>`,
};

/** The steps, in px (`tokens.css`); the pill is anything from 999 up. */
const STEPS = [0, 4, 6, 10];
const PILL = 999;

/** The surfaces in a scheme; the light ones are the ones measured. */
const page = (scheme: "light" | "dark") =>
  // Measured where each shape comes to rest, not partway through its entry.
  `<style>*{animation:none!important}</style>` +
  Object.entries(SURFACES)
    .map(
      ([name, html]) =>
        `<div class="mac"${scheme === "light" ? ` data-corners="${name}"` : ""} data-shot="${scheme}-${name}" style="color-scheme:${scheme};padding:12px;background:var(--chrome);color:var(--primary)">${html}</div>`,
    )
    .join("");

/** What a shape's corners do wrong, each as one line. */
export function cornerFaults(surface: string, shapes: readonly Cornered[]) {
  const faults: string[] = [];
  for (const shape of shapes) {
    const at = `${surface}: ${shape.name}`;
    shape.radii.forEach((radius, corner) => {
      if (radius >= PILL) return;
      if (!STEPS.includes(radius)) {
        faults.push(`${at} has a corner of ${String(radius)}, no step`);
        return;
      }
      const outer = shape.outer;
      if (outer === undefined) return;
      const around = outer.radii[corner]!;
      if (around >= PILL || around === 0) return;
      const [across, down] = outer.gaps[corner]!;
      // Its corner is in the container's corner: both ways nearer than
      // the container's curve reaches.
      if (across >= around || down >= around) return;
      if (radius > around) {
        faults.push(
          `${at} (${String(radius)}) is rounder than ${outer.name} (${String(around)})`,
        );
        return;
      }
      const inset = Math.min(across, down);
      if (inset <= 0) {
        if (radius === 0 && shape.ground && !outer.clipped)
          faults.push(
            `${at} is flush to ${outer.name}'s corner (${String(around)}) and square`,
          );
        return;
      }
      if (shape.row) return;
      const left = Math.max(
        4,
        ...STEPS.filter((step) => step <= around - inset),
      );
      if (radius > left)
        faults.push(
          `${at} (${String(radius)}) sits ${String(inset)} inside ${outer.name} (${String(around)}): at most ${String(left)}`,
        );
    });
  }
  return [...new Set(faults)];
}

describe("the corners of the main surfaces", () => {
  it(
    "are steps, never rounder than what holds them, and nest",
    { timeout: 150_000, ...needs(lacksLayout) },
    async () => {
      const laid = await layOut(
        "radius",
        SHEETS,
        [
          {
            name: "surfaces",
            variants: {
              light: `<div data-measure>${page("light")}</div>`,
              dark: `<div data-measure>${page("dark")}</div>`,
            },
          },
        ],
        "1",
        process.env["RADIUS_SHOTS"] === undefined
          ? undefined
          : join(LAYOUT_DIR, "radius"),
      );
      expect(laid.corners, laid.log).toBeDefined();
      const faults = Object.entries(laid.corners!).flatMap(([name, shapes]) =>
        cornerFaults(name, shapes),
      );
      expect(Object.keys(laid.corners!)).toEqual(Object.keys(SURFACES));
      expect(faults).toEqual([]);
    },
  );

  it("names what is wrong with a corner", () => {
    const shape = (
      radius: number,
      outer: number,
      inset: number,
      more: Partial<Cornered> = {},
    ): Cornered => ({
      name: "in",
      radii: [radius, radius, radius, radius],
      width: 10,
      height: 10,
      ground: true,
      row: false,
      outer: {
        name: "out",
        radii: [outer, outer, outer, outer],
        clipped: false,
        gaps: [
          [inset, inset],
          [inset, inset],
          [inset, inset],
          [inset, inset],
        ],
      },
      ...more,
    });
    expect(cornerFaults("s", [shape(6, 10, 4)])).toEqual([]);
    expect(cornerFaults("s", [shape(10, 10, 4)])).toHaveLength(1);
    expect(cornerFaults("s", [shape(10, 6, 2)])).toHaveLength(1);
    expect(cornerFaults("s", [shape(0, 10, 0)])).toHaveLength(1);
    expect(cornerFaults("s", [shape(5, 10, 12)])).toHaveLength(1);
    expect(cornerFaults("s", [shape(6, 6, 4, { row: true })])).toEqual([]);
    expect(cornerFaults("s", [shape(10, 10, 12)])).toEqual([]);
    expect(cornerFaults("s", [shape(999, 6, 1)])).toEqual([]);
  });
});
