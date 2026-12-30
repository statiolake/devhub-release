import { type InRegister } from "./settingsProblems.js";
import { isOneOf } from "./oneOf.js";
import { megabytes } from "./amounts.js";

/**
 * Which language the recogniser listens for (`docs/agent-gui.md`, "Voice
 * input"). `auto` lets Whisper decide from the first seconds.
 */
export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number];

/** In the order the composer's label cycles through them. */
export const VOICE_LANGUAGES = ["ja", "en", "auto"] as const;

export const DEFAULT_VOICE_LANGUAGE: VoiceLanguage = "ja";

/**
 * The speech models DevHub can download, by the id `[voice] model` names. What
 * each is — its file, its pinned URL and hash — is in `product.json`
 * (`whisperModels`).
 */
export type VoiceModelId = (typeof VOICE_MODEL_IDS)[number];

export const VOICE_MODEL_IDS = ["small", "large-v3-turbo"] as const;

export const DEFAULT_VOICE_MODEL: VoiceModelId = "small";

export const ACCURATE_VOICE_MODEL: VoiceModelId = "large-v3-turbo";

export function isVoiceModelId(value: unknown): value is VoiceModelId {
  return isOneOf(VOICE_MODEL_IDS, value);
}

/** Undefined: DevHub knows none of the name. */
export function chosenModel(setup: VoiceStanding): VoiceModel | undefined {
  return setup.models.find((model) => model.id === setup.model);
}

export function downloadPercent(
  received: number,
  total: number | undefined,
): number | undefined {
  if (total === undefined || total <= 0) return undefined;
  return Math.min(100, Math.floor((received / total) * 100));
}

/** `50%（233 MB / 466 MB）`; none where the size is not known. */
export function downloadFigures(
  received: number,
  total: number | undefined,
): string | undefined {
  const percent = downloadPercent(received, total);
  return percent === undefined || total === undefined
    ? undefined
    : `${String(percent)}%（${megabytes(received)} / ${megabytes(total)}）`;
}

export const NO_RECOGNISER =
  "この DevHub には音声認識プログラム（devhub-whisper）が含まれていません。python3 scripts/build_whisper.py でビルドするか DEVHUB_WHISPER_DIR を設定し、DevHub を再起動してください。";

const ASKED_FIRST = "ダウンロードを確認します";

export const RECOGNISED_HERE: InRegister = {
  message:
    "音声認識はこのマシン上だけで動き、音声が外部に送られることはありません。",
  note: "音声認識はこのマシン上だけで動き、音声が外部に送られることはない。",
};

/**
 * The short form of `setup`: one function, so what the composer is told
 * (`onStatus`) and what Settings shows cannot disagree.
 */
export function voiceStatusOf(setup: VoiceStanding): VoiceStatus {
  if (!setup.recogniser) return { kind: "unavailable", reason: NO_RECOGNISER };
  const model = chosenModel(setup);
  const state: VoiceModelState =
    setup.override !== undefined
      ? { kind: "ready" }
      : (model?.state ?? { kind: "absent" });
  if (!setup.enabled) {
    return {
      kind: "unavailable",
      reason: `音声入力はオフです。押すとオンになります（初回は音声認識モデルの${ASKED_FIRST}）。`,
      step: { kind: "enable" },
    };
  }
  switch (state.kind) {
    case "ready":
      return { kind: "ready" };
    case "absent":
      return {
        kind: "unavailable",
        reason: `音声認識モデル（${model?.label ?? setup.model}）はまだダウンロードされていません。押すと${ASKED_FIRST}。`,
        step: { kind: "download" },
      };
    case "downloading": {
      const figures = downloadFigures(state.received, state.total);
      return {
        kind: "unavailable",
        reason: `音声認識モデルをダウンロード中…${figures === undefined ? "" : ` ${figures}`}`,
        step: {
          kind: "downloading",
          received: state.received,
          total: state.total,
        },
      };
    }
    case "verifying":
      return {
        kind: "unavailable",
        reason: "ダウンロードした音声認識モデルを検証中…",
        step: { kind: "verifying" },
      };
    case "failed":
      return {
        kind: "unavailable",
        reason: `音声認識モデルをダウンロードできませんでした: ${state.reason} 押すと再試行します。`,
        step: { kind: "retry" },
      };
  }
}

export const VOICE_CONSENT_HEADING = "音声入力をオンにしますか？";

/** What is left of it needs nobody. */
export type VoiceModelComing = Extract<
  VoiceModelState,
  { kind: "downloading" | "verifying" }
>;

export function isComing(
  state: VoiceModelState | VoiceSetupStep | undefined,
): state is VoiceModelComing {
  return state?.kind === "downloading" || state?.kind === "verifying";
}

/**
 * Where one model is on this Mac: `absent` → (the person agrees) `downloading`
 * → `verifying` → `ready`. One that `failed` is retried from there, resuming
 * what had arrived.
 */
export type VoiceModelState =
  | { readonly kind: "absent" }
  | {
      readonly kind: "downloading";
      /** Bytes of the model on disk so far, a resumed part included. */
      readonly received: number;
      /** When the server said. */
      readonly total: number | undefined;
    }
  | { readonly kind: "verifying" }
  | { readonly kind: "ready" }
  | { readonly kind: "failed"; readonly reason: string };

export interface VoiceModel {
  readonly id: VoiceModelId;
  /** `Whisper small`. */
  readonly label: string;
  /** `ggml-small.bin`. */
  readonly file: string;
  /** The download's size as upstream states it: `466 MiB`. */
  readonly size: string;
  /** The host it is downloaded from: `huggingface.co`. */
  readonly host: string;
  readonly state: VoiceModelState;
}

export interface VoiceStanding {
  /** This build has the recogniser's programs at all. */
  readonly recogniser: boolean;
  /** `[voice] enabled`. */
  readonly enabled: boolean;
  /** `[voice] model`. */
  readonly model: VoiceModelId;
  readonly models: readonly VoiceModel[];
  /** As it is shown (`~` for the home directory). */
  readonly directory: string;
  /**
   * The path of a model DevHub was pointed at for development
   * (`DEVHUB_WHISPER_DIR`, or `dist/whisper` in a source run), used instead of
   * a download.
   */
  readonly override?: string;
}

/**
 * What a press of the microphone does while dictation cannot run yet: `enable`
 * and `download` ask first, `retry` downloads again what failed, `downloading`
 * and `verifying` wait.
 */
export type VoiceSetupStep =
  | { readonly kind: "enable" }
  | { readonly kind: "download" }
  | VoiceModelComing
  | { readonly kind: "retry" };

export type VoiceStatus =
  | { readonly kind: "ready" }
  | {
      readonly kind: "unavailable";
      readonly reason: string;
      /** Nothing for a build with no recogniser. */
      readonly step?: VoiceSetupStep;
    };
