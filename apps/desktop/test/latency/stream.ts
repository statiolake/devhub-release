/**
 * A heavy GUI Agent's stream, folded by the real fold: per turn the person's
 * message, an answer streamed as text deltas (prose with inline and display
 * math, code in three languages, a table, a list, a link, and every third
 * answer a Mermaid diagram), a tool call with its output, and a turn end.
 * From the spike that measured the window's one document
 * (`docs/decisions/window.md`).
 */

import type { ConversationEvent } from "../../src/model/conversation";
import {
  assistant,
  delta,
  entryEvent,
  tool,
  turnEnd,
  user,
} from "../../src/shell/conversation/transcripts.fixture";

const TS = `\`\`\`ts
export async function loadAll(paths: readonly string[]): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>();
  for (const path of paths) {
    const data = await readFile(path);
    if (data.length > LIMIT) throw new Error(\`\${path} is too large: \${data.length}\`);
    out.set(path, data);
  }
  return out;
}
\`\`\``;
const PY = `\`\`\`python
def fold(events, state=None):
    state = dict(state or {})
    for event in events:
        if event["type"] == "delta":
            state[event["entry"]] = state.get(event["entry"], "") + event["text"]
        elif event["type"] == "entry":
            state[event["entry"]["id"]] = event["entry"]
    return state
\`\`\``;
const RS = `\`\`\`rust
fn settle(markdown: &str) -> usize {
    let mut settled = 0;
    let mut open: Option<char> = None;
    for (i, line) in markdown.split_inclusive('\\n').enumerate() {
        if line.trim().is_empty() && open.is_none() { settled = i; }
        if line.starts_with("\`\`\`") { open = if open.is_some() { None } else { Some('\`') }; }
    }
    settled
}
\`\`\``;
const MERMAID = (n: number): string => `\`\`\`mermaid
flowchart LR
  A${String(n)}[Parse] --> B${String(n)}[Fold]
  B${String(n)} --> C${String(n)}{Settled?}
  C${String(n)} -->|yes| D${String(n)}[Highlight]
  C${String(n)} -->|no| E${String(n)}[Tail]
  D${String(n)} --> F${String(n)}[Commit]
  E${String(n)} --> F${String(n)}
  F${String(n)} --> G${String(n)}[Paint]
\`\`\``;

/**
 * What `load=big` adds to each answer: a long code block and a long table,
 * as an Agent writes a whole file or a results table into its answer. One
 * such block costs its parse and colouring at once when it settles.
 */
function big(turn: number): string[] {
  const n = String(turn);
  const code = Array.from(
    { length: 160 },
    (_, i) =>
      `  if (entry${String(i)}.kind === "delta" && entry${String(i)}.text.length > ${String(i * 7)}) total += await settle(entry${String(i)}, { at: ${String(i)}, turn: ${n} });`,
  );
  const rows = Array.from(
    { length: 60 },
    (_, i) =>
      `| \`src/module${String(i)}.ts\` | ${String((i * 37) % 101)}.${String(i % 10)} | **${String((i * 13) % 97)}** | $x_{${String(i)}}^2$ | [log](https://example.com/run/${n}/${String(i)}) |`,
  );
  return [
    `\`\`\`ts\nexport async function fold${n}(entries: readonly Entry[]): Promise<number> {\n  let total = 0;\n${code.join("\n")}\n  return total;\n}\n\`\`\``,
    `| file | before (ms) | after (ms) | cost | run |\n| --- | ---: | ---: | --- | --- |\n${rows.join("\n")}\n`,
  ];
}

function answer(turn: number, load: Load): string {
  const n = String(turn);
  const parts = [
    `## Step ${n}: what changed\n\nThe fold keeps a map of entries, and the cost of each delta is $O(1)$ in the number of entries, while drawing is $O(k)$ for the $k$ blocks that changed. With $n = ${n}$ turns the transcript holds about $4n$ entries.\n`,
    `$$\n\\sum_{i=1}^{n} \\frac{1}{i^2} = \\frac{\\pi^2}{6} - \\int_{n}^{\\infty} \\frac{\\lfloor x \\rfloor}{x^3}\\,dx \\quad (n = ${n})\n$$\n`,
    TS,
    `| module | before (ms) | after (ms) |\n| --- | ---: | ---: |\n| parse | ${String(turn % 9)}.4 | 0.${String(turn % 7)} |\n| highlight | 12.${String(turn % 5)} | 0 |\n| katex | 3.1 | 0 |\n`,
    `- the **settled prefix** is kept\n- the *tail* is parsed again\n- \`content-visibility\` skips chunks off screen\n- see https://example.com/docs/step/${n} and src/model/conversation.ts\n`,
    PY,
    `Inline math such as $\\alpha_i = \\beta_i^2 + \\gamma$ and $e^{i\\pi} + 1 = 0$ appears in prose, and so does \`inline code\`.\n`,
    RS,
  ];
  // The first answer has one, before its long blocks, so a short run
  // draws one too.
  if (turn % 3 === 1) parts.push(MERMAID(turn));
  if (load === "big") parts.push(...big(turn));
  parts.push(`That is step ${n}.`);
  return parts.join("\n\n");
}

/** `spike`: the spike's answer; `big`: with a long code block and table. */
export type Load = "spike" | "big";

export class Stream {
  private turn = 0;
  private text = "";
  private at = 0;
  private id = "";

  constructor(
    private readonly prefix: string,
    private readonly chunk: number,
    private readonly load: Load = "spike",
  ) {}

  /** The answers streamed to their end. */
  get answered(): number {
    return this.id === "" ? this.turn : this.turn - 1;
  }

  /** The events of one tick: the next delta, or a turn's boundary. */
  next(): ConversationEvent[] {
    if (this.id === "") {
      this.turn += 1;
      const turn = String(this.turn);
      this.id = `${this.prefix}a${turn}`;
      this.text = answer(this.turn, this.load);
      this.at = 0;
      return [
        entryEvent(user(`${this.prefix}u${turn}`, `Please do step ${turn}.`)),
        entryEvent(assistant(this.id, "", { streaming: true })),
      ];
    }
    if (this.at < this.text.length) {
      const piece = this.text.slice(this.at, this.at + this.chunk);
      this.at += this.chunk;
      return [delta(this.id, piece)];
    }
    const done = this.id;
    const turn = String(this.turn);
    this.id = "";
    return [
      entryEvent(assistant(done, this.text)),
      entryEvent(
        tool(`${this.prefix}t${turn}`, `Bash: npm test -- step${turn}`, {
          input: { command: `npm test -- step${turn}` },
          output: [
            {
              kind: "command",
              exitCode: 0,
              output: `PASS step${turn}\nTests: 12 passed`,
              stderr: undefined,
              interrupted: false,
            },
          ],
        }),
      ),
      entryEvent(turnEnd(`${this.prefix}e${turn}`)),
    ];
  }
}
