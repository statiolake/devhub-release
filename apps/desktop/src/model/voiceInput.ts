/**
 * Voice input's languages and models, and what its state means: which model is chosen,
 * whether dictation can run, and why not.
 */

import { isOneOf } from "./oneOf.js";
import { megabytes } from "./amounts.js";

/**
 * Which language the recogniser listens for. Japanese is the default: the
 * composer is mostly dictated in Japanese, English words inside it come out
 * fine in katakana or Latin either way, and naming the language spares the
 * recogniser a detection pass and the wrong guesses on a short utterance.
 * `auto` lets Whisper decide from the first seconds, for a person who
 * dictates whole messages in either; `en` is for English throughout.
 */
export type VoiceLanguage = (typeof VOICE_LANGUAGES)[number];

/** In the order the composer's label cycles through them, the default first. */
export const VOICE_LANGUAGES = ["ja", "en", "auto"] as const;

export const DEFAULT_VOICE_LANGUAGE: VoiceLanguage = "ja";

/**
 * The speech models DevHub can download, by the id `[voice] model` names.
 * (see `docs/agent-gui.md`, "Voice input"). What each is — its file, its
 * pinned URL and hash — is in `product.json` (`whisperModels`).
 */
export type VoiceModelId = (typeof VOICE_MODEL_IDS)[number];

export const VOICE_MODEL_IDS = ["small", "large-v3-turbo"] as const;

export const DEFAULT_VOICE_MODEL: VoiceModelId = "small";

/** The heavier, more accurate one. */
export const ACCURATE_VOICE_MODEL: VoiceModelId = "large-v3-turbo";

/** Whether `value` is one of `VOICE_MODEL_IDS`. */
export function isVoiceModelId(value: unknown): value is VoiceModelId {
  return isOneOf(VOICE_MODEL_IDS, value);
}

/** The one model `setup` is about: the one `[voice] model` names. */
export function chosenModel(setup: VoiceStanding): VoiceModel | undefined {
  return setup.models.find((model) => model.id === setup.model);
}

/** `received` bytes of `total`, as a percent the person reads. */
export function downloadPercent(
  received: number,
  total: number | undefined,
): number | undefined {
  if (total === undefined || total <= 0) return undefined;
  return Math.min(100, Math.floor((received / total) * 100));
}

/** How far a download is, in figures (`50%（233 MB / 466 MB）`); none where its size is not known. */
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

/**
 * The short form of `setup` the composer draws: available, or why not and
 * what a press does about it. One function, here, so what the composer is
 * told (`onStatus`) and what Settings shows cannot disagree.
 */
export function voiceStatusOf(setup: VoiceStanding): VoiceStatus {
  if (!setup.recogniser) return { available: false, reason: NO_RECOGNISER };
  const model = chosenModel(setup);
  const state: VoiceModelState =
    setup.override !== undefined
      ? { kind: "ready" }
      : (model?.state ?? { kind: "absent" });
  if (!setup.enabled) {
    return {
      available: false,
      reason:
        "音声入力はオフです。押すとオンになります（初回は音声認識モデルのダウンロードを確認します）。",
      step: { kind: "enable" },
    };
  }
  switch (state.kind) {
    case "ready":
      return { available: true };
    case "absent":
      return {
        available: false,
        reason: `音声認識モデル（${model?.label ?? setup.model}）はまだダウンロードされていません。押すとダウンロードを確認します。`,
        step: { kind: "download" },
      };
    case "downloading": {
      const figures = downloadFigures(state.received, state.total);
      return {
        available: false,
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
        available: false,
        reason: "ダウンロードした音声認識モデルを検証中…",
        step: { kind: "verifying" },
      };
    case "failed":
      return {
        available: false,
        reason: `音声認識モデルをダウンロードできませんでした: ${state.reason} 押すと再試行します。`,
        step: { kind: "retry" },
      };
  }
}

/** What turning voice input on asks. */
export const VOICE_CONSENT_HEADING = "音声入力をオンにしますか？";

/** A model on its way: what is left of it needs nobody. */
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
 * Where one model is on this Mac.
 *
 * `absent` → (the person agrees) `downloading` → `verifying` → `ready`; a
 * download that fails is `failed`, with the sentence that says why, and is
 * retried from there (resuming what had arrived). Deleting a model is
 * `absent` again.
 */
export type VoiceModelState =
  | { readonly kind: "absent" }
  | {
      readonly kind: "downloading";
      /** Bytes of the model on disk so far, a resumed part included. */
      readonly received: number;
      /** Bytes in all, when the server said. */
      readonly total: number | undefined;
    }
  | { readonly kind: "verifying" }
  | { readonly kind: "ready" }
  | { readonly kind: "failed"; readonly reason: string };

/** One model, as the confirmation and Settings describe it. */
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

/**
 * Voice input on this Mac: whether it is on, which model it uses, and where
 * each model is. Settings draws it; the composer is told the short form
 * (`VoiceStatus`).
 */
export interface VoiceStanding {
  /** Whether this build has the recogniser's programs at all. */
  readonly recogniser: boolean;
  /** `[voice] enabled`. */
  readonly enabled: boolean;
  /** `[voice] model`. */
  readonly model: VoiceModelId;
  readonly models: readonly VoiceModel[];
  /** Where models are kept, as it is shown: `~/Library/…/devhub/whisper`. */
  readonly directory: string;
  /**
   * A model DevHub was pointed at for development (`DEVHUB_WHISPER_DIR`,
   * or `dist/whisper` in a source run, with a model in it), used instead of
   * a download. Its path, when there is one.
   */
  readonly override?: string;
}

/**
 * What a press of the microphone does while dictation cannot run yet:
 * `enable` and `download` ask first (the confirmation), `retry` downloads
 * again what failed, and `downloading` and `verifying` wait.
 */
export type VoiceSetupStep =
  | { readonly kind: "enable" }
  | { readonly kind: "download" }
  | VoiceModelComing
  | { readonly kind: "retry" };

/** Whether dictation can work in this DevHub, and why not when it cannot. */
export type VoiceStatus =
  | { readonly available: true }
  | {
      readonly available: false;
      readonly reason: string;
      /** What a press does about it; nothing for a build with no recogniser. */
      readonly step?: VoiceSetupStep;
    };
