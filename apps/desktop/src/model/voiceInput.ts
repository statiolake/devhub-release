/**
 * Voice input's languages and models, and what its state means: which model is chosen,
 * whether dictation can run, and why not.
 */

import type {
  VoiceModelState,
  VoiceModelWire,
  VoiceSetupWire,
  VoiceStatus,
} from "../ipc/voice.js";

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
 * `small` is the default; `large-v3-turbo` is the heavier, more accurate one
 * (see `docs/agent-gui.md`, "Voice input"). What each is — its file, its
 * pinned URL and hash — is in `product.json` (`whisperModels`).
 */
export type VoiceModelId = (typeof VOICE_MODEL_IDS)[number];

export const VOICE_MODEL_IDS = ["small", "large-v3-turbo"] as const;

export const DEFAULT_VOICE_MODEL: VoiceModelId = "small";

/** Whether `value` is one of `VOICE_MODEL_IDS`. */
export function isVoiceModelId(value: unknown): value is VoiceModelId {
  return (VOICE_MODEL_IDS as readonly unknown[]).includes(value);
}

/** The one model `setup` is about: the one `[voice] model` names. */
export function chosenModel(setup: VoiceSetupWire): VoiceModelWire | undefined {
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

export const NO_RECOGNISER =
  "この DevHub には音声認識プログラム（devhub-whisper）が含まれていません。python3 scripts/build_whisper.py でビルドするか DEVHUB_WHISPER_DIR を設定し、DevHub を再起動してください。";

/**
 * The short form of `setup` the composer draws: available, or why not and
 * what a press does about it. One function, here, so what the composer is
 * told (`onStatus`) and what Settings shows cannot disagree.
 */
export function voiceStatusOf(setup: VoiceSetupWire): VoiceStatus {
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
      const percent = downloadPercent(state.received, state.total);
      return {
        available: false,
        reason: `音声認識モデルをダウンロード中…${percent === undefined ? "" : ` ${String(percent)}%`}`,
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
