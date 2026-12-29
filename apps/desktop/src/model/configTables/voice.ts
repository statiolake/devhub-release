import {
  ACCURATE_VOICE_MODEL,
  DEFAULT_VOICE_MODEL,
  VOICE_MODEL_IDS,
} from "../voiceInput.js";
import { setting, type ConfigTable } from "./declare.js";

/**
 * `[voice]`: dictation into the composer. The model it reads is downloaded
 * only when it is turned on and the person agrees
 * (`main/voice/voiceSetup.ts`), so it has a group of its own in the Settings
 * window (`settings/VoiceGroup.tsx`), not rows.
 */
export const VOICE = {
  name: "voice",
  keys: {
    enabled: setting(
      { type: "boolean" },
      {
        default: false,
        means:
          "音声入力。オンにすると、マスターが同意してからモデルをダウンロードする。",
        example: true,
      },
    ),
    model: setting(
      { type: "enum", values: VOICE_MODEL_IDS },
      {
        default: DEFAULT_VOICE_MODEL,
        refused: "invalid_voice_model",
        means: "音声認識のモデル。",
        example: ACCURATE_VOICE_MODEL,
      },
    ),
  },
} as const satisfies ConfigTable;
