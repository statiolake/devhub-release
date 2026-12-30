/**
 * The page's copy of the hosts' LSP traces, and the level it asks of them
 * (`docs/language-servers.md` "The LSP trace"). Off, the copy stays as it is
 * and nothing is added.
 */

import type { PageHosts } from "../hosts";
import { Listeners } from "../../../model/listeners";
import {
  LSP_TRACE_ENTRIES,
  type LspTraceEntry,
  type LspTraceStream,
} from "../../../ipc/extensionHost";

export interface TraceStream extends LspTraceStream {
  readonly key: string;
  /** The host's name: `ui`, `machine+toolchain`. */
  readonly host: string;
}

/**
 * `had` with each line of `again` (by its `seq`) in place of the one it counts
 * again.
 */
function counted(
  had: readonly LspTraceEntry[],
  again: readonly LspTraceEntry[],
): readonly LspTraceEntry[] {
  if (again.length === 0 || had.length === 0) return had;
  const first = had[0]!.seq;
  const out = [...had];
  for (const entry of again) {
    const index = entry.seq - first;
    const at =
      out[index]?.seq === entry.seq
        ? index
        : out.findIndex((one) => one.seq === entry.seq);
    if (at >= 0) out[at] = entry;
  }
  return out;
}

export type TraceHosts = Pick<
  PageHosts,
  "traceLevel" | "traceRead" | "traceClear"
>;

export function streamKey(host: string, server: string, root: string): string {
  return `${host}\u0000${server}\u0000${root}`;
}

export class LspTraceStore {
  readonly #hosts: TraceHosts;
  readonly #report: (failure: unknown) => void;
  readonly #streams = new Map<string, TraceStream>();
  readonly #listeners = new Listeners<() => void>();
  #list: readonly TraceStream[] | undefined;
  #version = 0;
  /** Each host's ends so far: a stream is one end's. */
  readonly #ends = new Map<string, number>();
  #viewers = 0;
  #setting = false;
  #full: readonly string[] = [];
  #on = false;
  #asked: LspTraceStore["asked"] = {
    server: undefined,
    at: 0,
  };

  constructor(hosts: TraceHosts, report: (failure: unknown) => void) {
    this.#hosts = hosts;
    this.#report = report;
  }

  get on(): boolean {
    return this.#on;
  }

  get version(): number {
    return this.#version;
  }

  get full(): readonly string[] {
    return this.#full;
  }

  /** In the order they were first seen; the same list until one changes. */
  streams(): readonly TraceStream[] {
    this.#list ??= [...this.#streams.values()];
    return this.#list;
  }

  subscribe(listener: () => void): () => void {
    return this.#listeners.add(listener);
  }

  /** A view is open until the returned function is called. */
  open(): () => void {
    this.#viewers++;
    this.#apply();
    let open = true;
    return () => {
      if (!open) return;
      open = false;
      this.#viewers--;
      this.#apply();
    };
  }

  /** `editor.lsp_trace`. */
  setSetting(on: boolean): void {
    if (on === this.#setting) return;
    this.#setting = on;
    this.#apply();
  }

  /** The methods whose payloads the hosts keep whole. */
  setFull(methods: readonly string[]): void {
    const full = [...new Set(methods.filter((one) => one !== ""))].sort();
    if (full.join("\n") === this.#full.join("\n")) return;
    this.#full = full;
    this.#apply(true);
  }

  /** `:lsp trace {name}`; `undefined`: every server. */
  ask(server: string | undefined): void {
    this.#asked = { server, at: this.#asked.at + 1 };
    this.#changed();
  }

  /** The last `ask`; `at` tells one from the next. */
  get asked(): { readonly server: string | undefined; readonly at: number } {
    return this.#asked;
  }

  clear(): void {
    this.#hosts.traceClear();
    for (const [key, stream] of this.#streams)
      this.#streams.set(key, { ...stream, entries: [] });
    this.#changed();
  }

  #endOf(host: string): number {
    return this.#ends.get(host) ?? 0;
  }

  /**
   * A host started again counts its lines afresh, so what the copy had of the
   * one before stays a stream of its own (a crash's record stays to be read).
   */
  connected(host: string): void {
    this.#ends.set(host, this.#endOf(host) + 1);
    if (this.#on) this.#read(host);
  }

  entries(host: string, streams: readonly LspTraceStream[]): void {
    for (const one of streams) this.#append(host, one, false);
    this.#changed();
  }

  #apply(force = false): void {
    const on = this.#viewers > 0 || this.#setting;
    if (on === this.#on && !force) return;
    const turnedOn = on && !this.#on;
    this.#on = on;
    this.#hosts.traceLevel({ on, full: on ? this.#full : [] });
    if (turnedOn) this.#read(undefined);
    this.#changed();
  }

  #read(host: string | undefined): void {
    this.#hosts.traceRead(host, this.#report).then((answers) => {
      for (const answer of answers)
        for (const one of answer.streams) this.#append(answer.host, one, true);
      this.#changed();
    }, this.#report);
  }

  /**
   * `whole`: the host's whole record, which replaces the copy's lines up to its
   * last.
   */
  #append(host: string, one: LspTraceStream, whole: boolean): void {
    const key = `${streamKey(host, one.server, one.root)}\u0000${String(this.#endOf(host))}`;
    const known = this.#streams.get(key);
    const had = known?.entries ?? [];
    const last = had.at(-1)?.seq ?? 0;
    const added = one.entries.filter((entry) => entry.seq > last);
    let entries: readonly LspTraceEntry[];
    if (whole) {
      // What came after the record's last line crossed it on the way, and is
      // kept.
      const end = one.entries.at(-1)?.seq ?? 0;
      entries = [...one.entries, ...had.filter((entry) => entry.seq > end)];
    } else {
      const again = one.entries.filter((entry) => entry.seq <= last);
      if (added.length === 0 && again.length === 0 && known !== undefined)
        return;
      entries = [...counted(had, again), ...added];
    }
    if (entries.length > LSP_TRACE_ENTRIES)
      entries = entries.slice(entries.length - LSP_TRACE_ENTRIES);
    const init = one.init ?? known?.init;
    this.#streams.set(key, {
      key,
      host,
      server: one.server,
      root: one.root,
      entries,
      ...(init === undefined ? {} : { init }),
    });
  }

  #changed(): void {
    this.#list = undefined;
    this.#version++;
    this.#listeners.tell();
  }
}
