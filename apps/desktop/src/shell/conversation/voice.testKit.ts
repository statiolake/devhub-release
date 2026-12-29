/**
 * The microphone, Web Audio and main's recogniser, stood in for: jsdom has
 * none. What a test reads of them, or holds back, is `mic`'s.
 */

import { act } from "@testing-library/react";
import { vi } from "vitest";
import type { VoiceApi } from "../../ipc/voice";

interface FakeProcessor {
  onaudioprocess: ((event: unknown) => void) | null;
}

interface FakeStream {
  getTracks(): { stop: () => void }[];
}

export const mic = {
  processor: undefined as FakeProcessor | undefined,
  tracksStopped: 0,
  contextsOpen: 0,
  /** What `getUserMedia` answers; a test may hold it back. */
  open: (): Promise<unknown> => Promise.reject(new Error("no installAudio")),
  /**
   * This test's microphone. Each test has its own, so a recording an earlier
   * test left starting — whose microphone opens, and is stopped, only after
   * that test unmounted — is not counted against this one.
   */
  stream: undefined as FakeStream | undefined,
};

export function installAudio() {
  mic.processor = undefined;
  mic.tracksStopped = 0;
  mic.contextsOpen = 0;
  const mine = {
    getTracks: () => [
      {
        stop: () => {
          if (mic.stream === mine) mic.tracksStopped += 1;
        },
      },
    ],
  };
  mic.stream = mine;
  mic.open = () => Promise.resolve(mine);
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: {
      getUserMedia: vi.fn(() => mic.open()),
      enumerateDevices: vi.fn(() => Promise.resolve([])),
    },
  });
  class FakeAudioContext {
    readonly sampleRate = 48_000;
    readonly destination = {};
    constructor() {
      mic.contextsOpen += 1;
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    createScriptProcessor() {
      const made = { onaudioprocess: null, connect() {}, disconnect() {} };
      mic.processor = made;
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
      mic.contextsOpen -= 1;
      return Promise.resolve();
    }
  }
  vi.stubGlobal("AudioContext", FakeAudioContext);
  // jsdom draws nothing; the waveform's own tests stand in a context.
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
}

/** One chunk from the microphone, as the audio thread would hand it over. */
export function hear(samples: number) {
  act(() =>
    mic.processor!.onaudioprocess!({
      inputBuffer: {
        getChannelData: () => new Float32Array(samples).fill(0.2),
      },
    }),
  );
}

type UpdateListener = Parameters<VoiceApi["onUpdate"]>[0];
type StatusListener = Parameters<VoiceApi["onStatus"]>[0];
let updateListener: UpdateListener | undefined;

/** Main's answer to the running dictation, as it would send it. */
export function update(committed: string, tentative = "") {
  act(() => updateListener?.({ session: 7, update: { committed, tentative } }));
}

export function fakeVoice(overrides: Partial<VoiceApi> = {}): VoiceApi {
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
    ...overrides,
  };
}
