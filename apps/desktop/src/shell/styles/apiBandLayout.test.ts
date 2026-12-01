/*
 * The API band over a Claude Agent's conversation (`ConversationPane`) is one
 * line at the top of its pane, the conversation having the rest. Laid out in
 * Electron: it is the cascade that decides, the pool's `> *` rule having once
 * given the band half the pane.
 */

import { describe, expect, it } from "vitest";
import { layOut, layoutCommand } from "./layoutPage";

const pane = (width: number) =>
  `<div class="surface-pool-entry" data-measure data-shot="pane-${width}" style="width:${width}px;height:300px">
    <div class="conversation-billing"><span class="billing-tag">API</span><span class="billing-note">On the API key until Claude's subscription resets</span></div>
    <div class="conversation-surface">transcript</div>
  </div>`;

describe.skipIf(layoutCommand === undefined)("API band layout", () => {
  it("is one line, wide or narrow, over a conversation with the rest", async () => {
    const { samples, log } = await layOut(
      "api-band",
      [
        "shell/styles/tokens.css",
        "shell/styles/shell.css",
        "shell/conversation/conversation.css",
      ],
      [{ name: "band", variants: { wide: pane(560), narrow: pane(160) } }],
      "1",
      process.env["API_BAND_SHOTS"],
    );
    expect(samples, log).toBeDefined();
    for (const { parts } of Object.values(samples![0]!.variants)) {
      const [band, conversation] = parts;
      expect(band!.height).toBeLessThan(30);
      expect(band!.height + conversation!.height).toBeCloseTo(300, 0);
    }
  }, 150_000);
});
