/**
 * The latency guard's document (`docs/decisions/window.md`, "The latency
 * guard").
 *
 * The conversations are the real surface, fed through the real fold and
 * published once a frame as the Agents page publishes it
 * (`useConversation.ts`). `?pipeline=off` takes the render workers away, which
 * is how the guard is shown to catch it.
 *
 * The terminal is a stand-in: a canvas whose key goes to a worker
 * (`echoWorker.ts`) and comes back as a row painted in the next frame, as a
 * terminal's output is.
 */

import { StrictMode, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import {
  monaco,
  ignoreMonacoCancellations,
} from "../../src/editor/monaco/load";
import { TranscriptFold } from "../../src/model/transcriptFold";
import type {
  ConversationEvent,
  Transcript,
} from "../../src/model/conversation";
import { ConversationSurface } from "../../src/shell/conversation/ConversationSurface";
import {
  type ConversationActions,
  NO_DRAFT,
  NO_PICTURES,
} from "../../src/shell/conversation/ConversationContext";
import { NO_ISSUE_PLACE } from "../../src/shell/conversation/issueLinks";
import {
  InPlaceRenderService,
  RenderContext,
  documentRenderService,
} from "../../src/shell/conversation/render/renderService";
import { longTranscript } from "../../src/shell/conversation/transcripts.fixture";
import { type Load, Stream } from "./stream";
import "../../src/shell/styles/tokens.css";

const params = new URLSearchParams(location.search);
const conversations = Number(params.get("n") ?? "3");
const history = Number(params.get("history") ?? "1500");
const pipeline = params.get("pipeline") ?? "on";
const workers = pipeline === "on";
const load: Load = params.get("load") === "spike" ? "spike" : "big";
const service = workers ? documentRenderService() : new InPlaceRenderService();

const stats = {
  term: [] as number[],
  monaco: [] as number[],
  events: 0,
  commits: 0,
  /** Streamed to their end, by conversation. */
  answered: [] as number[],
  streaming: false,
  /** When each began, by the clock both processes read, and its length, in ms. */
  longTasks: [] as { readonly at: number; readonly ms: number }[],
};
new PerformanceObserver((list) => {
  if (!stats.streaming) return;
  for (const entry of list.getEntries())
    stats.longTasks.push({
      at: performance.timeOrigin + entry.startTime,
      ms: entry.duration,
    });
}).observe({ type: "longtask" });
const latency = {
  stats,
  stream: (on: boolean) => {
    stats.streaming = on;
  },
  focusTerminal: () => document.getElementById("term")?.focus(),
  focusMonaco: () => focusMonaco(),
  drawn: () => ({
    katex: document.querySelectorAll(".katex").length,
    coloured: document.querySelectorAll("pre span[style]").length,
    diagrams: document.querySelectorAll(".conversation-diagram-picture img")
      .length,
    diagramsFailed: document.querySelectorAll(".conversation-diagram-error")
      .length,
  }),
};
const failures: string[] = [];
// Read by `latency-under-electron.mjs`.
Object.assign(window, { latency, failures });
window.addEventListener("error", (event) => {
  failures.push(String(event.error?.stack ?? event.message));
});
window.addEventListener("unhandledrejection", (event) => {
  failures.push(String(event.reason?.stack ?? event.reason));
});
ignoreMonacoCancellations(window);

const ok = () => Promise.resolve();
/**
 * None is taken. Each is the same function every time it is read, as the
 * Agents' are (memoised on the Agent, `ConversationPane.tsx`): one made anew on
 * each read changes the surface's file links every frame, and React looks
 * through every entry of all three transcripts for their readers.
 */
const made = new Map<PropertyKey, unknown>();
const actions = new Proxy(
  {},
  {
    get: (_target, name) => {
      if (!made.has(name)) made.set(name, action(name));
      return made.get(name);
    },
  },
) as ConversationActions;

function action(name: PropertyKey): unknown {
  if (name === "then" || name === "voice" || name === "filesGone")
    return undefined;
  if (name === "draftPictures") return NO_PICTURES;
  if (name === "draft") return () => NO_DRAFT;
  if (name === "resolvePaths")
    return (_cwd: string | undefined, paths: readonly string[]) =>
      Promise.resolve(paths.map(() => null));
  if (name === "readEmbedFile" || name === "embedSignature")
    return () => Promise.resolve(null);
  if (name === "saveSlideImages") return () => Promise.resolve([]);
  if (name === "cliDefaults") return () => Promise.resolve(undefined);
  if (name === "reportFailure")
    return (error: unknown) => failures.push(String(error));
  if (name === "openResume" || name === "openMcp") return () => undefined;
  return ok;
}

/** Its fold is fed every 20 ms, and published once a frame. */
function Conversation({ index }: { readonly index: number }) {
  const [transcript, setTranscript] = useState<Transcript>(() =>
    longTranscript(history),
  );
  useEffect(() => {
    const stream = new Stream(`s${String(index)}-`, 30, load);
    const fold = new TranscriptFold(transcript);
    let frame: number | undefined;
    const tick = setInterval(() => {
      if (!stats.streaming) return;
      const events: ConversationEvent[] = stream.next();
      for (const event of events) fold.apply(event);
      stats.events += events.length;
      stats.answered[index] = stream.answered;
      frame ??= requestAnimationFrame(() => {
        frame = undefined;
        stats.commits += 1;
        const next = fold.snapshot();
        setTranscript(next);
      });
    }, 20);
    return () => {
      clearInterval(tick);
      if (frame !== undefined) cancelAnimationFrame(frame);
    };
    // The fold starts from the first transcript, once.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <div
      style={{
        flex: 1,
        minWidth: 0,
        height: "100%",
        position: "relative",
        display: "flex",
        flexDirection: "column",
      }}
    >
      <ConversationSurface
        transcript={transcript}
        actions={actions}
        hidden={false}
        label={`Agent ${String(index + 1)}`}
        savedDraft=""
        issues={NO_ISSUE_PLACE}
      />
    </div>
  );
}

function Terminal() {
  useEffect(() => {
    const canvas = document.getElementById("term") as HTMLCanvasElement;
    const context = canvas.getContext("2d", { alpha: false });
    if (context === null) throw new Error("the terminal has no 2D context");
    const rows = Array.from({ length: 24 }, (_, i) => `$ line ${String(i)}`);
    const echo = new Worker(new URL("./echoWorker.ts", import.meta.url), {
      type: "module",
    });
    const waiting: number[] = [];
    let dirty = true;
    echo.addEventListener(
      "message",
      (event: MessageEvent<{ row: string; t0: number }>) => {
        rows.push(event.data.row);
        rows.shift();
        waiting.push(event.data.t0);
        dirty = true;
      },
    );
    canvas.addEventListener("keydown", (event) => {
      event.preventDefault();
      echo.postMessage({ key: event.key, t0: event.timeStamp });
    });
    let running = true;
    const paint = () => {
      if (!running) return;
      if (dirty) {
        dirty = false;
        context.fillStyle = "#111";
        context.fillRect(0, 0, canvas.width, canvas.height);
        context.fillStyle = "#ddd";
        context.font = "13px monospace";
        rows.forEach((row, i) => {
          context.fillText(row, 4, 14 + i * 15);
        });
        const now = performance.now();
        for (const t0 of waiting.splice(0)) stats.term.push(now - t0);
      }
      requestAnimationFrame(paint);
    };
    requestAnimationFrame(paint);
    return () => {
      running = false;
      echo.terminate();
    };
  }, []);
  return (
    <canvas
      id="term"
      tabIndex={0}
      width={560}
      height={370}
      style={{ display: "block", outline: "none" }}
    />
  );
}

let focusMonaco: () => void = () => undefined;

function Editor() {
  useEffect(() => {
    const host = document.getElementById("monaco");
    if (host === null) throw new Error("no Monaco host");
    const editor = monaco.editor.create(host, {
      value: Array.from(
        { length: 200 },
        (_, i) =>
          `export const value${String(i)} = compute(${String(i)}, "text");`,
      ).join("\n"),
      language: "typescript",
      automaticLayout: false,
      minimap: { enabled: false },
    });
    let t0: number | undefined;
    host.addEventListener(
      "keydown",
      (event) => {
        t0 = event.timeStamp;
      },
      true,
    );
    const changed = editor.onDidChangeModelContent(() => {
      const start = t0;
      t0 = undefined;
      if (start !== undefined)
        requestAnimationFrame(() => {
          stats.monaco.push(performance.now() - start);
        });
    });
    focusMonaco = () => {
      editor.focus();
    };
    return () => {
      changed.dispose();
      editor.dispose();
    };
  }, []);
  return <div id="monaco" style={{ width: 560, height: 400 }} />;
}

function Document() {
  return (
    <RenderContext.Provider value={service}>
      <div
        style={{
          display: "grid",
          gridTemplateColumns: "560px 1fr",
          height: "100vh",
        }}
      >
        <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
          <Terminal />
          <Editor />
        </div>
        <div style={{ display: "flex", height: "100vh", gap: 1, minWidth: 0 }}>
          {Array.from({ length: conversations }, (_, i) => (
            <Conversation key={i} index={i} />
          ))}
        </div>
      </div>
    </RenderContext.Provider>
  );
}

const root = document.getElementById("root");
if (root === null) throw new Error("the latency page has no #root");
createRoot(root).render(
  <StrictMode>
    <Document />
  </StrictMode>,
);
