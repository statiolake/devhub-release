/*
 * An Agent's pill with what it runs on (#258), laid out by DevHub's own
 * Electron at many widths: a fact is whole or not there at all — the effort
 * goes first, then the model, and only then is the name cut — and the
 * state's words (停止中 · 再開可能) stay whole. Captures the pills light and
 * dark into `.spike/layout`.
 */
import { join } from "node:path";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { PlaceChip, PlaceChipFacts } from "../components/PlaceChip";
import { LAYOUT_DIR, layOut, layoutCommand } from "../styles/layoutPage";
import { runsFacts } from "./OrchestratorScreen";

const SHEETS = ["shell/styles/tokens.css", "shell/styles/macos.css"];

const NAME = "payments-migration";
const FACTS = runsFacts({ model: "Opus 4.5", effort: "high" });

function pill(stopped: boolean, size?: "small"): string {
  return renderToStaticMarkup(
    <PlaceChip
      kind="agent"
      size={size}
      status={stopped ? undefined : "working"}
      onPress={() => undefined}
    >
      <span className="mac-place-chip-name">{NAME}</span>
      {size === "small" ? null : <PlaceChipFacts facts={FACTS} />}
      {stopped ? (
        <span className="mac-place-chip-sub">停止中 · 再開可能</span>
      ) : null}
    </PlaceChip>,
  );
}

/** The pill in a line `width` wide, the element of class `measured` measured. */
function line(width: number, html: string, measured: string): string {
  return `<div style="width:${width}px;display:flex">${html.replace(
    `class="${measured}"`,
    `class="${measured}" data-measure=""`,
  )}</div>`;
}

/** Wide enough for everything, then every 10px down to a cut name. */
const WIDE = 400;
const WIDTHS = [WIDE, ...Array.from({ length: 26 }, (_, at) => 330 - at * 10)];

const KINDS = [
  { name: "live", stopped: false },
  { name: "stopped", stopped: true },
] as const;

describe.skipIf(layoutCommand === undefined)(
  "an Agent's pill, laid out",
  () => {
    it("shows each fact whole or not at all: the effort goes first, then the model, then the name is cut", async () => {
      const { samples, log } = await layOut(
        "agent-pill",
        SHEETS,
        [
          ...KINDS.flatMap(({ name, stopped }) => [
            {
              name: `${name} chip`,
              variants: Object.fromEntries(
                WIDTHS.map((width) => [
                  String(width),
                  line(width, pill(stopped), "mac-place-chip"),
                ]),
              ),
            },
            {
              name: `${name} facts`,
              variants: Object.fromEntries(
                WIDTHS.map((width) => [
                  String(width),
                  line(width, pill(stopped), "mac-place-chip-facts"),
                ]),
              ),
            },
          ]),
          {
            name: "shots",
            variants: Object.fromEntries(
              (["light", "dark"] as const).map((scheme) => [
                scheme,
                `<div data-shot="${scheme}" style="color-scheme:${scheme};background:var(--chrome);padding:16px;width:fit-content"><div data-measure="" style="display:grid;gap:8px;justify-items:start;width:420px">${[
                  `<div style="display:flex">${pill(false)}</div>`,
                  `<div style="display:flex">${pill(true)}</div>`,
                  ...[230, 200, 170, 140].map(
                    (width) =>
                      `<div style="width:${width}px;display:flex">${pill(false)}</div>`,
                  ),
                  ...[330, 290, 250, 210].map(
                    (width) =>
                      `<div style="width:${width}px;display:flex">${pill(true)}</div>`,
                  ),
                  `<div style="display:flex">${pill(false, "small")}</div>`,
                ].join("")}</div></div>`,
              ]),
            ),
          },
        ],
        "2",
        join(LAYOUT_DIR, "agent-pill"),
      );
      expect(samples, log).toBeDefined();
      for (const { name, stopped } of KINDS) {
        const chips = samples!.find((one) => one.name === `${name} chip`)!;
        const facts = samples!.find((one) => one.name === `${name} facts`)!;
        // The mark, the name, the facts, (the state's words).
        const whole = chips.variants[String(WIDE)]!.parts;
        const wholeFacts = facts.variants[String(WIDE)]!.parts;
        const seen: string[] = [];
        for (const width of WIDTHS) {
          const where = `${name} at ${width}px`;
          const chip = chips.variants[String(width)]!;
          const box = facts.variants[String(width)]!;
          expect(chip.height, where).toBe(20);
          expect(chip.width, where).toBeLessThanOrEqual(width);
          const [, nameBox, , words] = chip.parts;
          // The first line's own item, then the facts. A fact is on that
          // line — whole inside the facts' box — or on a clipped one: never cut.
          const [first, ...parts] = box.parts;
          expect(box.height, where).toBeCloseTo(first!.height, 0);
          const shown = parts.map((fact, at) => {
            expect(fact.width, where).toBeCloseTo(wholeFacts[at + 1]!.width, 0);
            const visible = Math.abs(fact.top - first!.top) < box.height / 2;
            if (visible) {
              const before = parts
                .slice(0, at)
                .reduce((sum, one) => sum + one.width, 0);
              expect(before + fact.width, where).toBeLessThanOrEqual(
                box.width + 0.5,
              );
            } else {
              expect(fact.top - first!.top, where).toBeGreaterThanOrEqual(
                box.height - 0.5,
              );
            }
            return visible;
          });
          const [model, effort] = shown;
          // The effort never without the model; no fact while the name is cut.
          if (effort) expect(model, where).toBe(true);
          const nameWhole = nameBox!.width >= whole[1]!.width - 0.5;
          if (model) expect(nameWhole, where).toBe(true);
          // The state's words never give way.
          if (stopped)
            expect(words!.width, where).toBeCloseTo(whole[3]!.width, 0);
          seen.push(
            `${model ? "m" : ""}${effort ? "e" : ""}${nameWhole ? "" : "…"}`,
          );
        }
        // Every stage is passed through, in order, as the line narrows.
        expect([...new Set(seen)], name).toEqual(["me", "m", "", "…"]);
      }
    }, 90_000);
  },
);
