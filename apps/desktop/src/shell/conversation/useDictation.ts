/**
 * The microphone half of dictation (`docs/agent-gui.md`, "Voice input").
 *
 * The microphone is released the moment the recording ends — the menu bar's
 * orange dot goes out then, not when the last words come back.
 *
 * The recognition session (`begin`), the microphone permission and the device
 * are asked for together, and what the microphone hears before main has
 * answered `begin` is kept, and sent once it has.
 *
 * The samples are read with a `ScriptProcessorNode`. It is deprecated in favour
 * of the `AudioWorklet`, which needs a module loaded by URL into the audio
 * thread; for a callback that only copies and forwards, the main-thread
 * callback is the same result with nothing to load, and Chromium still ships
 * it. Its buffer is 2048 frames (~43 ms at 48 kHz), so what is sent lags the
 * voice by a few tens of milliseconds at most.
 *
 * Echo cancellation and noise suppression are asked for: the composer is used
 * with the speakers on and a fan running, and Whisper is better on what the
 * browser's own processing leaves than on the raw signal. Auto gain is not: it
 * pumps the level in pauses, which Whisper hears as words.
 */

import { afterPaint } from "./nextTask";
import { limitLength } from "../../model/amounts";
import { isComing } from "../../model/voiceInput";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  VOICE_MAX_SECONDS,
  VOICE_SAMPLE_RATE,
  type VoiceApi,
} from "../../ipc/voice";
import type {
  VoiceLanguage,
  VoiceSetupStep,
  VoiceStatus,
} from "../../model/voiceInput";
import {
  concatenate,
  dictationFailure,
  dictationUnavailable,
  markDictated,
  MICROPHONE_OPEN_MS,
  pcm16,
  StreamingDownsampler,
} from "./dictation";
import { failureWords } from "../failure";
import { whenIdle } from "../whenIdle";

export type DictationPhase =
  /** No recogniser in this build, or no bridge: a press says why. */
  | "unavailable"
  /**
   * Voice input is off, or its model is not here yet: a press takes the next
   * step (`Dictation.step`).
   */
  | "setup"
  | "idle"
  /** Pressed: the microphone is opening (the permission prompt, the device). */
  | "starting"
  | "recording"
  /** Recording ended; main is transcribing the last words. */
  | "transcribing";

const SEND_EVERY_SECONDS = 0.25;

/** One press: the session main opens for it, once main has answered. */
interface Attempt {
  cancelled: boolean;
  readonly session: Promise<number>;
  id: number | undefined;
}

interface Recording {
  readonly attempt: Attempt;
  readonly stream: MediaStream;
  readonly context: AudioContext;
  /** Sends what is collected and not yet sent, once the session is known. */
  readonly flush: () => void;
  readonly stop: () => void;
}

/**
 * What a press is still waiting on before it is fully live: the microphone
 * opening ("starting"), or — the microphone already recording into a buffer
 * — the recogniser starting in main (its model loading, its first answer).
 */
export type DictationWait = "microphone" | "recogniser";

export interface Dictation {
  readonly phase: DictationPhase;
  /** `undefined` once all is live. */
  readonly waitingFor: DictationWait | undefined;
  /** Why dictation is unavailable, when it is. */
  readonly reason: string | undefined;
  /** While `setup`: what a press does about it (`VoiceStatus.step`). */
  readonly step: VoiceSetupStep | undefined;
  /**
   * Whether this composer's press set voice input up (or asked how it is
   * going), so it shows the download's progress and, if it fails, a retry.
   */
  readonly settingUp: boolean;
  /** Of a download that failed. */
  readonly retry: () => void;
  /** The microphone's level, to draw, while recording. */
  readonly analyser: AnalyserNode | undefined;
  /** The words that may still change (`VoiceUpdate`). */
  readonly tentative: string;
  /** Start a recording, end the one running, or give up on one opening. */
  readonly toggle: () => void;
  /** Throw away what is not committed and end the recording. `false` when there was none. */
  readonly cancel: () => boolean;
  /** The microphone may be used soon: have main load the recogniser, and the page its audio. */
  readonly warm: () => void;
}

/** Undefined where the page may not use it. */
export function storage(): Storage | undefined {
  try {
    return window.localStorage;
  } catch {
    return undefined;
  }
}

let audioPrimed = false;

/**
 * Chromium's audio service and its list of devices, brought up once per page,
 * ahead of the first press, which would else pay for them (a few hundred
 * milliseconds, measured under Electron): a first `AudioContext` blocks the
 * page while the service starts, and a first `getUserMedia` waits on the device
 * list. Neither opens the microphone.
 */
function primeAudio(): void {
  if (audioPrimed) return;
  audioPrimed = true;
  whenIdle(() => {
    try {
      void new AudioContext().close().catch(() => undefined);
    } catch {
      // No audio here: the press says so.
    }
    void navigator.mediaDevices?.enumerateDevices?.().catch(() => undefined);
  }, 1_000);
}

class MicrophoneTimeout extends Error {
  constructor() {
    super(
      `the microphone did not open within ${limitLength(MICROPHONE_OPEN_MS, "en")}`,
    );
    this.name = "MicrophoneTimeout";
  }
}

function closeMicrophone(stream: MediaStream): void {
  for (const track of stream.getTracks()) track.stop();
}

function openMicrophone(): Promise<MediaStream> {
  const opening = navigator.mediaDevices.getUserMedia({
    audio: {
      channelCount: 1,
      echoCancellation: true,
      noiseSuppression: true,
      autoGainControl: false,
    },
  });
  return new Promise((resolve, reject) => {
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new MicrophoneTimeout());
    }, MICROPHONE_OPEN_MS);
    opening.then(
      (stream) => {
        clearTimeout(timer);
        // Opened after it was given up on: closed again at once.
        if (late) closeMicrophone(stream);
        else resolve(stream);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * What main last said of each bridge's voice input: a composer drawn after
 * another starts from it, and does not show for a moment what it cannot do.
 */
const lastStatus = new WeakMap<VoiceApi, VoiceStatus>();

export const isWithoutVoice = (
  phase: DictationPhase,
): phase is "setup" | "unavailable" =>
  phase === "setup" || phase === "unavailable";

const restingPhase = (status: VoiceStatus): DictationPhase =>
  status.kind === "ready"
    ? "idle"
    : status.step === undefined
      ? "unavailable"
      : "setup";

export function useDictation(options: {
  readonly voice: VoiceApi | undefined;
  readonly language: VoiceLanguage;
  /** A recording has started: the words that follow go where the caret is now. */
  readonly onBegin: () => void;
  /** More committed words, in order: only what is new since the last call. */
  readonly onWords: (words: string) => void;
  readonly reportFailure: (error: unknown) => void;
}): Dictation {
  const { voice, language } = options;
  const [known] = useState<VoiceStatus>(() =>
    voice === undefined
      ? // With no recogniser to say why, the notice's title says it all.
        { kind: "unavailable", reason: "" }
      : (lastStatus.get(voice) ?? { kind: "ready" }),
  );
  const [phase, setPhase] = useState<DictationPhase>(restingPhase(known));
  const [reason, setReason] = useState<string | undefined>(
    known.kind === "ready" ? undefined : known.reason,
  );
  const [step, setStep] = useState<VoiceSetupStep | undefined>(
    known.kind === "ready" ? undefined : known.step,
  );
  const [settingUp, setSettingUp] = useState(false);
  const [analyser, setAnalyser] = useState<AnalyserNode | undefined>(undefined);
  const [tentative, setTentative] = useState("");
  const [recogniserLive, setRecogniserLive] = useState(false);
  /** The press being answered: opening, recording or transcribing. */
  const attempt = useRef<Attempt | undefined>(undefined);
  const recording = useRef<Recording | undefined>(undefined);
  /** The session whose words are being handed over, and how much of its committed text has been. */
  const delivery = useRef<{ session: number; delivered: number } | undefined>(
    undefined,
  );
  /** When main was last asked to warm up: hovering the button asks at most once a minute. */
  const warmed = useRef(-Infinity);
  // The latest callbacks, so a recording that ends after a re-render hands
  // its words to the composer as it is now.
  const latest = useRef(options);
  latest.current = options;

  useEffect(() => {
    if (voice === undefined) return;
    // A recording under way is left to finish: main answers it.
    const settled = (current: DictationPhase) =>
      current === "idle" || isWithoutVoice(current);
    return voice.onStatus((status) => {
      lastStatus.set(voice, status);
      setPhase((current) =>
        settled(current) ? restingPhase(status) : current,
      );
      if (status.kind === "ready") {
        setReason(undefined);
        setStep(undefined);
        setSettingUp(false);
        return;
      }
      setReason(status.reason);
      setStep(status.step);
    });
  }, [voice]);

  const setUp = useCallback(() => {
    if (voice === undefined) return;
    if (isComing(step)) {
      setSettingUp(true);
      return;
    }
    void voice.setUp().then(
      (on) => {
        if (on) setSettingUp(true);
      },
      (error: unknown) => {
        latest.current.reportFailure(dictationUnavailable(failureWords(error)));
      },
    );
  }, [step, voice]);

  const deliver = useCallback((session: number, committed: string) => {
    const current = delivery.current;
    if (current?.session !== session) return;
    if (committed.length <= current.delivered) return;
    const fresh = committed.slice(current.delivered).trimStart();
    current.delivered = committed.length;
    if (fresh !== "") latest.current.onWords(fresh);
  }, []);

  useEffect(() => {
    if (voice === undefined) return;
    return voice.onUpdate(({ session, update }) => {
      if (delivery.current?.session !== session) return;
      deliver(session, update.committed);
      setTentative(update.tentative);
    });
  }, [deliver, voice]);

  const release = useCallback((): Recording | undefined => {
    const current = recording.current;
    recording.current = undefined;
    if (current === undefined) return undefined;
    current.flush();
    current.stop();
    closeMicrophone(current.stream);
    void current.context.close().catch(() => undefined);
    setAnalyser(undefined);
    return current;
  }, []);

  const abandon = useCallback(
    (given: Attempt) => {
      given.cancelled = true;
      if (attempt.current === given) attempt.current = undefined;
      if (recording.current?.attempt === given) release();
      if (given.id !== undefined) voice?.cancel(given.id);
      if (delivery.current?.session === given.id) delivery.current = undefined;
    },
    [release, voice],
  );

  // A composer that goes away does not leave the microphone open.
  useEffect(
    () => () => {
      const current = attempt.current;
      if (current !== undefined) abandon(current);
      delivery.current = undefined;
    },
    [abandon],
  );

  const fail = useCallback(
    (stage: Parameters<typeof dictationFailure>[0], error: unknown) => {
      setPhase("idle");
      setTentative("");
      latest.current.reportFailure(dictationFailure(stage, error));
    },
    [],
  );

  const finish = useCallback(() => {
    const done = release();
    if (done === undefined || voice === undefined) return;
    const given = done.attempt;
    setPhase("transcribing");
    const ended = async (): Promise<string | undefined> => {
      // Refused, or given up on: said where that was found.
      const begun = await given.session.catch(() => undefined);
      if (begun === undefined || given.cancelled) return undefined;
      done.flush();
      return voice.end(begun);
    };
    void ended().then(
      (said) => {
        if (said === undefined || given.cancelled) return;
        if (attempt.current === given) attempt.current = undefined;
        setPhase("idle");
        setTentative("");
        deliver(given.id!, said);
        delivery.current = undefined;
      },
      (error: unknown) => {
        // The composer went away: nobody waits for the words.
        if (given.cancelled) return;
        if (attempt.current === given) attempt.current = undefined;
        delivery.current = undefined;
        fail("transcribe", error);
      },
    );
  }, [deliver, fail, release, voice]);

  const warm = useCallback(() => {
    if (voice === undefined || isWithoutVoice(phase)) return;
    primeAudio();
    if (Date.now() - warmed.current < 60_000) return;
    warmed.current = Date.now();
    // Nobody waits on this one; a press asks again and waits.
    void voice.warm().catch(() => undefined);
  }, [phase, voice]);

  const start = useCallback(async () => {
    if (voice === undefined) return;
    const given: Attempt = {
      cancelled: false,
      session: voice.begin(language),
      id: undefined,
    };
    attempt.current = given;
    setPhase("starting");
    setTentative("");
    setRecogniserLive(false);
    latest.current.onBegin();
    warmed.current = Date.now();
    const recogniser = voice.warm();
    markDictated(storage());

    const unable = (error: unknown) => {
      if (given.cancelled) return;
      abandon(given);
      fail("transcribe", error);
    };

    void Promise.all([given.session, recogniser]).then(() => {
      if (!given.cancelled) setRecogniserLive(true);
    }, unable);

    void given.session.then((begun) => {
      if (given.cancelled) {
        voice.cancel(begun);
        return;
      }
      given.id = begun;
      delivery.current = { session: begun, delivered: 0 };
      // What was heard while main answered goes now.
      if (recording.current?.attempt === given) recording.current.flush();
    }, unable);

    let permitted: boolean;
    try {
      permitted = await voice.requestMicrophone();
    } catch (error: unknown) {
      unable(error);
      return;
    }
    if (given.cancelled) return;
    if (!permitted) {
      abandon(given);
      fail("permission", undefined);
      return;
    }
    const opening = openMicrophone();
    // The press is drawn first: a page's first context blocks it
    // (`primeAudio`).
    await new Promise<void>(afterPaint);
    if (given.cancelled) {
      void opening.then(closeMicrophone, () => undefined);
      return;
    }
    const context = new AudioContext();
    let stream: MediaStream;
    try {
      stream = await opening;
    } catch (error: unknown) {
      void context.close().catch(() => undefined);
      if (given.cancelled) return;
      abandon(given);
      fail("open", error);
      return;
    }
    if (given.cancelled) {
      closeMicrophone(stream);
      void context.close().catch(() => undefined);
      return;
    }

    const source = context.createMediaStreamSource(stream);
    const processor = context.createScriptProcessor(2048, 1, 1);
    const level = context.createAnalyser();
    level.fftSize = 1024;
    level.smoothingTimeConstant = 0;
    const downsampler = new StreamingDownsampler(context.sampleRate);
    let pending: Float32Array[] = [];
    let pendingLength = 0;
    let sent = 0;
    const flush = () => {
      if (pendingLength === 0 || given.id === undefined) return;
      const samples = concatenate(pending);
      pending = [];
      pendingLength = 0;
      sent += samples.length;
      voice.audio(given.id, pcm16(samples));
    };
    const limit = VOICE_MAX_SECONDS * VOICE_SAMPLE_RATE;
    processor.onaudioprocess = (event) => {
      const chunk = new Float32Array(event.inputBuffer.getChannelData(0));
      const samples = downsampler.push(chunk);
      pending.push(samples);
      pendingLength += samples.length;
      if (pendingLength >= SEND_EVERY_SECONDS * VOICE_SAMPLE_RATE) flush();
      // Main keeps no more; the recording is ended here, and kept, instead.
      if (sent + pendingLength >= limit) finish();
    };
    source.connect(processor);
    source.connect(level);
    // A processor that goes nowhere is not run; its output is silence.
    processor.connect(context.destination);
    recording.current = {
      attempt: given,
      stream,
      context,
      flush,
      stop: () => {
        processor.onaudioprocess = null;
        source.disconnect();
        processor.disconnect();
      },
    };
    setAnalyser(level);
    setPhase("recording");
  }, [abandon, fail, finish, language, voice]);

  const cancel = useCallback((): boolean => {
    const given = attempt.current;
    if (given === undefined || phase === "transcribing") return false;
    abandon(given);
    delivery.current = undefined;
    setTentative("");
    setPhase("idle");
    return true;
  }, [abandon, phase]);

  const toggle = useCallback(() => {
    if (phase === "setup") setUp();
    else if (phase === "unavailable") {
      latest.current.reportFailure(dictationUnavailable(reason ?? ""));
    } else if (phase === "idle") {
      void start().catch((error: unknown) => {
        const given = attempt.current;
        if (given !== undefined) abandon(given);
        setPhase("idle");
        latest.current.reportFailure(error);
      });
    } else if (phase === "starting") cancel();
    else if (phase === "recording") finish();
  }, [abandon, cancel, finish, phase, reason, setUp, start]);

  const waitingFor: DictationWait | undefined =
    phase === "starting"
      ? "microphone"
      : phase === "recording" && !recogniserLive
        ? "recogniser"
        : undefined;
  return {
    phase,
    waitingFor,
    reason,
    step,
    settingUp,
    retry: setUp,
    analyser,
    tentative,
    toggle,
    cancel,
    warm,
  };
}
