// @vitest-environment jsdom

/**
 * Dictation in the Orchestrator's answer to an escalation: the conversation's
 * own microphone (`FieldDictation.tsx`), on the Agents page's bridge. It is
 * drawn beside Send, puts the words in at the caret unsent and into the kept
 * draft, takes ⌘⇧M in the field, and a press on it or on its waveform is
 * neither a press on the field nor the end of the recording. Esc throws a
 * recording away and stays in the escalation.
 *
 * jsdom has no microphone and no Web Audio, so both are stood in for, as in
 * `conversation/dictation.test.tsx`.
 */

import { taskId, escalationId } from "../../model/orchestrationIds";
import "@testing-library/jest-dom/vitest";
import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSnapshotWire } from "../../ipc/appShell";
import {
  EMPTY_BOARD,
  type OrchestratorBoardWire,
} from "../../ipc/orchestratorBoard";
import type { VoiceApi } from "../../ipc/voice";
import { AgentsValueProvider } from "./AgentsContext";
import { draftHere } from "../draftBook";
import { forgetOrchestratorMemory } from "./orchestratorMemory";
import { askingTask, questionWire } from "./task.fixture";
import { OrchestratorBoard } from "./OrchestratorScreen";
import { agentsValue } from "./agents.fixture";
import { hostPlatform } from "../../model/keyNotation";

/** The platform's `field:submit` chord: Command on the Mac, Control off it. */
const SUBMIT = hostPlatform() === "mac" ? { metaKey: true } : { ctrlKey: true };

interface FakeProcessor {
  onaudioprocess: ((event: unknown) => void) | null;
}

let processor: FakeProcessor | undefined;
let tracksStopped = 0;
const stream = { getTracks: () => [{ stop: () => void tracksStopped++ }] };

function installAudio() {
  processor = undefined;
  tracksStopped = 0;
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: vi.fn(() => Promise.resolve(stream)),
      enumerateDevices: vi.fn(() => Promise.resolve([])),
    },
  });
  class FakeAudioContext {
    readonly sampleRate = 48_000;
    readonly destination = {};
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    createScriptProcessor() {
      const made = { onaudioprocess: null, connect() {}, disconnect() {} };
      processor = made;
      return made;
    }
    createAnalyser() {
      return {
        fftSize: 2048,
        smoothingTimeConstant: 0.8,
        getFloatTimeDomainData(into: Float32Array) {
          into.fill(0.1);
        },
      };
    }
    close() {
      return Promise.resolve();
    }
  }
  vi.stubGlobal("AudioContext", FakeAudioContext);
  // jsdom lays nothing out, so there is nothing for a node's popover to
  // watch its pane's size by.
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
}

function hear(samples: number) {
  act(() =>
    processor!.onaudioprocess!({
      inputBuffer: {
        getChannelData: () => new Float32Array(samples).fill(0.2),
      },
    }),
  );
}

type UpdateListener = Parameters<VoiceApi["onUpdate"]>[0];
type StatusListener = Parameters<VoiceApi["onStatus"]>[0];
let updateListener: UpdateListener | undefined;

function update(committed: string, tentative = "") {
  act(() => updateListener?.({ session: 7, update: { committed, tentative } }));
}

function fakeVoice(): VoiceApi {
  updateListener = undefined;
  return {
    onStatus: vi.fn((listener: StatusListener) => {
      listener({ available: true });
      return () => undefined;
    }),
    setUp: vi.fn(() => Promise.resolve(true)),
    requestMicrophone: vi.fn(() => Promise.resolve(true)),
    warm: vi.fn(() => Promise.resolve()),
    begin: vi.fn(() => Promise.resolve(7)),
    audio: vi.fn(),
    end: vi.fn(() => Promise.resolve("直して")),
    cancel: vi.fn(),
    onUpdate: vi.fn((listener: UpdateListener) => {
      updateListener = listener;
      return () => {
        updateListener = undefined;
      };
    }),
  };
}

const answerEscalation = vi.fn(() => Promise.resolve());

function bridge(voice: VoiceApi | undefined) {
  window.devhub = {
    onSnapshot: () => () => undefined,
    saveDraft: () => Promise.resolve(true),
    onDraftElsewhere: () => () => undefined,
    onDraftPictures: () => () => undefined,
    getDraftPictures: () => Promise.resolve([]),
    addDraftPicture: () => Promise.resolve(null),
    dropDraftPicture: () => Promise.resolve(),
    answerEscalation,
    setOrchestratorPaused: vi.fn(() => Promise.resolve()),
    openLink: vi.fn(() => Promise.resolve()),
    conversation: { resolvePaths: () => Promise.resolve([]) },
    resolveEscalationPaths: () => Promise.resolve([]),
    readEscalationEmbed: () => Promise.resolve(null),
    escalationEmbedSignature: () => Promise.resolve(null),
    ...(voice === undefined ? {} : { voice }),
  } as unknown as typeof window.devhub;
}

const NOW = Date.now();

const BOARD: OrchestratorBoardWire = {
  ...EMPTY_BOARD,
  revision: 1,
  orchestratorAgentId: "orch",
  tasks: [
    askingTask(taskId(1), {
      title: "本番マイグレーションの実行承認",
      escalations: [
        questionWire({
          title: "本番マイグレーションの実行承認",
          question: {
            markdown: "列を追加します。",
            at: NOW - 120_000,
            options: ["実行する", "保留"],
          },
        }),
      ],
    }),
  ],
};

/** The board, with escalation #1 open over it. */
function open(voice: VoiceApi | undefined): HTMLTextAreaElement {
  bridge(voice);
  window.matchMedia = ((query: string) => ({
    matches: query.includes("prefers-reduced-motion: reduce"),
    media: query,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })) as unknown as typeof window.matchMedia;
  const view = (orchestratorView?: object) => (
    <AgentsValueProvider
      value={agentsValue({
        board: BOARD,
        dispatch: vi.fn().mockResolvedValue(undefined),
        reportFailure: vi.fn(),
      })}
    >
      <OrchestratorBoard
        snapshot={
          { workspaces: [], orchestratorView } as unknown as AppSnapshotWire
        }
      />
    </AgentsValueProvider>
  );
  const { rerender } = render(view());
  // Its full page, as a link to the question opens it.
  rerender(view({ view: { kind: "task", id: 1 }, arrived: "open" }));
  return answer();
}

function answer(): HTMLTextAreaElement {
  return screen.getByRole("textbox", { name: "!1 への回答" });
}

describe("dictating an answer to an escalation", () => {
  beforeEach(() => {
    forgetOrchestratorMemory();
    installAudio();
  });
  afterEach(() => {
    cleanup();
    forgetOrchestratorMemory();
    window.sessionStorage.clear();
    vi.clearAllMocks();
    vi.unstubAllGlobals();
    delete (window as { matchMedia?: unknown }).matchMedia;
  });

  it("draws the conversation's microphone beside Send, and none where the page cannot dictate", () => {
    open(fakeVoice());
    const box = answer().closest(".conversation-composer-box")!;
    const mic = screen.getByRole("button", { name: "音声入力" });
    expect(box).toContainElement(mic);
    expect(mic).toHaveClass("conversation-dictation");
    expect(
      screen.getByRole("button", { name: "音声入力の言語: 日本語" }),
    ).toBeInTheDocument();
    cleanup();
    forgetOrchestratorMemory();
    open(undefined);
    expect(screen.queryByRole("button", { name: "音声入力" })).toBeNull();
  });

  it("puts the words in at the caret, unsent, and keeps them in the draft", async () => {
    const voice = fakeVoice();
    open(voice);
    fireEvent.change(answer(), { target: { value: "これを今" } });
    answer().setSelectionRange(3, 3);
    fireEvent.click(screen.getByRole("button", { name: "音声入力" }));
    await screen.findByRole("button", { name: "音声入力を停止" });
    expect(voice.begin).toHaveBeenCalledWith("ja");
    expect(document.querySelector(".conversation-dictation-wave")).not.toBe(
      null,
    );
    update("", "直");
    expect(screen.getByText("直")).toBeInTheDocument();
    hear(4800);
    fireEvent.click(screen.getByRole("button", { name: "音声入力を停止" }));
    await waitFor(() => expect(answer().value).toBe("これを直して今"));
    expect(
      draftHere({
        kind: "escalation",
        escalation: escalationId(1),
        task: taskId(1),
      }).words,
    ).toBe("これを直して今");
    expect(answerEscalation).not.toHaveBeenCalled();
    expect(tracksStopped).toBe(1);
    // Sent as anything typed: ⌘Return, and back to the board.
    fireEvent.keyDown(answer(), { key: "Enter", ...SUBMIT });
    expect(answerEscalation).toHaveBeenCalledWith(
      1,
      "これを直して今",
      undefined,
      [],
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(document.querySelector(".orchestrator-reading")).toBeNull();
  });

  it("takes a press on the microphone or the waveform for neither a press on the field nor a stop", async () => {
    const voice = fakeVoice();
    open(voice);
    fireEvent.change(answer(), { target: { value: "これを今" } });
    answer().focus();
    answer().setSelectionRange(3, 3);
    expect(
      fireEvent.mouseDown(screen.getByRole("button", { name: "音声入力" })),
    ).toBe(true);
    expect(answer().selectionStart).toBe(3);
    fireEvent.click(screen.getByRole("button", { name: "音声入力" }));
    await screen.findByRole("button", { name: "音声入力を停止" });
    expect(
      fireEvent.mouseDown(
        screen.getByRole("button", { name: "音声入力を停止" }),
      ),
    ).toBe(true);
    const wave = document.querySelector(".conversation-dictation-wave")!;
    fireEvent.mouseDown(wave.parentElement!);
    expect(document.activeElement).toBe(answer());
    expect(
      screen.getByRole("button", { name: "音声入力を停止" }),
    ).toHaveAttribute("data-phase", "recording");
    expect(voice.cancel).not.toHaveBeenCalled();
    hear(4800);
    fireEvent.click(screen.getByRole("button", { name: "音声入力を停止" }));
    await waitFor(() => expect(answer().value).toBe("これを直して今"));
  });

  it("starts and stops on ⌘⇧M in the field", async () => {
    open(fakeVoice());
    const shortcut = { code: "KeyM", key: "M", ...SUBMIT, shiftKey: true };
    fireEvent.keyDown(answer(), shortcut);
    await screen.findByRole("button", { name: "音声入力を停止" });
    hear(4800);
    fireEvent.keyDown(answer(), shortcut);
    await waitFor(() => expect(answer().value).toBe("直して"));
  });

  it("throws a recording away on Esc and stays in the escalation; Esc again goes back", async () => {
    const voice = fakeVoice();
    open(voice);
    fireEvent.click(screen.getByRole("button", { name: "音声入力" }));
    await screen.findByRole("button", { name: "音声入力を停止" });
    hear(4800);
    fireEvent.keyDown(answer(), { key: "Escape" });
    expect(voice.cancel).toHaveBeenCalledWith(7);
    expect(voice.end).not.toHaveBeenCalled();
    expect(tracksStopped).toBe(1);
    expect(document.querySelector(".orchestrator-reading")).not.toBeNull();
    expect(answer().value).toBe("");
    fireEvent.keyDown(answer(), { key: "Escape" });
    await waitFor(() =>
      expect(document.querySelector(".orchestrator-reading")).toBeNull(),
    );
  });
});
