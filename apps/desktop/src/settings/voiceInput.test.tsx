// @vitest-environment jsdom

/**
 * General → 音声入力: the switch asks before it downloads, キャンセル leaves
 * voice input off, and turning it off offers to delete the model.
 */

import { Refusal } from "../model/refusal";
import type { VoiceModelState, VoiceStanding } from "../model/voiceInput";
import "@testing-library/jest-dom/vitest";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { VoiceSetupApi } from "../ipc/voice";
import { SettingsApp } from "./SettingsApp";
import { testClient, testConfig } from "./settings.testKit";

afterEach(() => {
  cleanup();
});

function setupWire(
  enabled: boolean,
  small: VoiceModelState = { kind: "absent" },
): VoiceStanding {
  return {
    recogniser: true,
    enabled,
    model: "small",
    directory: "~/Library/Application Support/DevHub/editor/devhub/whisper",
    models: [
      {
        id: "small",
        label: "Whisper small",
        file: "ggml-small.bin",
        size: "466 MiB",
        host: "huggingface.co",
        state: small,
      },
      {
        id: "large-v3-turbo",
        label: "Whisper large-v3-turbo (q5_0)",
        file: "ggml-large-v3-turbo-q5_0.bin",
        size: "547 MiB",
        host: "huggingface.co",
        state: { kind: "absent" },
      },
    ],
  };
}

function fakeVoice(initial: VoiceStanding): VoiceSetupApi {
  let listener: ((setup: VoiceStanding) => void) | undefined;
  const becomes = (setup: VoiceStanding) => {
    listener?.(setup);
    return Promise.resolve();
  };
  return {
    onSetup: vi.fn((next: (setup: VoiceStanding) => void) => {
      listener = next;
      queueMicrotask(() => listener?.(initial));
      return () => {
        listener = undefined;
      };
    }),
    // As main answers: what is asked first, unless agreed to or here.
    enable: vi.fn((model, agreed) => {
      const { state, ...asked } = initial.models.find(
        (one) => one.id === model,
      )!;
      if (agreed || state.kind === "ready")
        return becomes(
          setupWire(true, { kind: "downloading", received: 0, total: 100 }),
        ).then(() => true as const);
      return Promise.resolve({
        asks: {
          id: asked.id,
          label: asked.label,
          file: asked.file,
          size: asked.size,
          host: asked.host,
          directory: initial.directory,
        },
      });
    }),
    disable: vi.fn(() => becomes(setupWire(false))),
    deleteModel: vi.fn(() => becomes(setupWire(false))),
    retry: vi.fn(() => becomes(initial)),
    cancelDownload: vi.fn(() => becomes(setupWire(false))),
  };
}

async function open(setup: VoiceStanding) {
  const voice = fakeVoice(setup);
  const { client } = testClient(testConfig());
  render(<SettingsApp client={{ ...client, voice }} />);
  const toggle = await screen.findByRole("switch", { name: "音声入力" });
  return { voice, toggle };
}

describe("a DevHub with no recogniser", () => {
  const without = (enabled: boolean) => ({
    ...setupWire(enabled),
    recogniser: false,
  });

  it("offers nothing to turn on or to download", async () => {
    const { toggle } = await open(without(false));
    expect(toggle).toBeDisabled();
    expect(
      screen.queryByRole("combobox", { name: "音声認識モデル" }),
    ).toBeNull();
    expect(screen.queryByRole("button", { name: /ダウンロード/u })).toBeNull();
  });

  it("lets what is on be turned off, and says why it was not", async () => {
    const { voice, toggle } = await open(without(true));
    expect(toggle).toBeEnabled();
    vi.mocked(voice.disable).mockRejectedValueOnce(
      new Refusal("書き込めませんでした。"),
    );
    fireEvent.click(toggle);
    fireEvent.click(
      await screen.findByRole("button", { name: /^オフにする/u }),
    );
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "書き込めませんでした。",
    );
  });
});

describe("turning voice input on", () => {
  it("is off by default", async () => {
    const { toggle } = await open(setupWire(false));
    expect(toggle).not.toBeChecked();
  });

  it("asks first, stating the model, its size, the host, where it goes and that audio stays on the Mac", async () => {
    const { toggle, voice } = await open(setupWire(false));
    fireEvent.click(toggle);
    const sheet = await screen.findByRole("alertdialog");
    expect(
      within(sheet).getByText("音声入力をオンにしますか？"),
    ).toBeInTheDocument();
    expect(sheet).toHaveTextContent("Whisper small（ggml-small.bin）");
    expect(sheet).toHaveTextContent("約 466 MiB");
    expect(sheet).toHaveTextContent("huggingface.co");
    expect(sheet).toHaveTextContent(
      "~/Library/Application Support/DevHub/editor/devhub/whisper",
    );
    expect(sheet).toHaveTextContent("音声が外部に送られることはありません");
    expect(voice.enable).not.toHaveBeenCalledWith("small", true);
  });

  it("leaves it off on キャンセル", async () => {
    const { toggle, voice } = await open(setupWire(false));
    fireEvent.click(toggle);
    const sheet = await screen.findByRole("alertdialog");
    fireEvent.click(within(sheet).getByRole("button", { name: "キャンセル" }));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(voice.enable).not.toHaveBeenCalledWith("small", true);
    expect(toggle).not.toBeChecked();
  });

  it("turns it on and shows the download on ダウンロード", async () => {
    const { toggle, voice } = await open(setupWire(false));
    fireEvent.click(toggle);
    const sheet = await screen.findByRole("alertdialog");
    fireEvent.click(
      within(sheet).getByRole("button", { name: "ダウンロード" }),
    );
    await vi.waitFor(() => {
      expect(voice.enable).toHaveBeenCalledWith("small", true);
    });
    expect(await screen.findByText(/0%/)).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "キャンセル" }),
    ).toBeInTheDocument();
  });

  it("turns on without asking when the model is already here", async () => {
    const { toggle, voice } = await open(setupWire(false, { kind: "ready" }));
    fireEvent.click(toggle);
    await vi.waitFor(() => {
      expect(voice.enable).toHaveBeenCalledWith("small", false);
    });
    expect(screen.queryByRole("alertdialog")).toBeNull();
  });

  it("offers a retry when the download failed", async () => {
    const { voice } = await open(
      setupWire(true, { kind: "failed", reason: "接続が切れました。" }),
    );
    expect(await screen.findByText(/接続が切れました。/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "再試行" }));
    await vi.waitFor(() => {
      expect(voice.retry).toHaveBeenCalled();
    });
  });
});

describe("turning voice input off", () => {
  it("offers to delete the model, and deletes it only when that is chosen", async () => {
    const { toggle, voice } = await open(setupWire(true, { kind: "ready" }));
    fireEvent.click(toggle);
    const sheet = await screen.findByRole("alertdialog");
    expect(sheet).toHaveTextContent("オフにする（モデルは残す）");
    fireEvent.click(
      within(sheet).getByRole("button", { name: "オフにしてモデルを削除" }),
    );
    await vi.waitFor(() => {
      expect(voice.disable).toHaveBeenCalledWith(true);
    });
  });

  it("asks before deleting a downloaded model", async () => {
    const { voice } = await open(setupWire(true, { kind: "ready" }));
    fireEvent.click(await screen.findByRole("button", { name: "削除…" }));
    const sheet = await screen.findByRole("alertdialog");
    expect(voice.deleteModel).not.toHaveBeenCalled();
    fireEvent.click(within(sheet).getByRole("button", { name: "削除" }));
    await vi.waitFor(() => {
      expect(voice.deleteModel).toHaveBeenCalledWith("small");
    });
  });
});
