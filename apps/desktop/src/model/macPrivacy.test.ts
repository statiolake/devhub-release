import { privacyPath } from "./privacyPanes.js";
import { describe, expect, it } from "vitest";
import {
  guardedPlace,
  isOperationNotPermitted,
  privacyNoticeKey,
  privacyNoticeWords,
  privacyRefusal,
} from "./macPrivacy.js";

const HOME = "/Users/user";
const MAC = { platform: "darwin", home: HOME };

function errno(code: string, path?: string): NodeJS.ErrnoException {
  const error: NodeJS.ErrnoException = new Error(
    `${code}: failed, open '${path ?? ""}'`,
  );
  error.code = code;
  if (path !== undefined) error.path = path;
  return error;
}

describe("privacyRefusal", () => {
  it("is EPERM in a guarded place, on a Mac", () => {
    expect(
      privacyRefusal(errno("EPERM", `${HOME}/Downloads/report.pdf`), MAC),
    ).toEqual({
      place: `${HOME}/Downloads`,
      name: "「ダウンロード」フォルダ",
      shown: "~/Downloads",
      pane: "files_and_folders",
      toggle: "ダウンロードフォルダ",
    });
    expect(
      privacyRefusal(errno("EPERM", `${HOME}/Documents`), MAC)?.place,
    ).toBe(`${HOME}/Documents`);
    expect(
      privacyRefusal(errno("EPERM", `${HOME}/Desktop/a/b`), MAC)?.place,
    ).toBe(`${HOME}/Desktop`);
  });

  it("is not EACCES: an ordinary permission is the owner's, not the privacy settings'", () => {
    expect(
      privacyRefusal(errno("EACCES", `${HOME}/Downloads/x`), MAC),
    ).toBeUndefined();
    expect(
      privacyRefusal("head: /Users/user/Downloads/x: Permission denied", {
        ...MAC,
        path: `${HOME}/Downloads/x`,
      }),
    ).toBeUndefined();
  });

  it("is not EPERM outside the guarded places", () => {
    expect(
      privacyRefusal(errno("EPERM", `${HOME}/src/app/main.ts`), MAC),
    ).toBeUndefined();
    expect(privacyRefusal(errno("EPERM", "/etc/hosts"), MAC)).toBeUndefined();
    // A sibling whose name starts the same is not inside.
    expect(
      privacyRefusal(errno("EPERM", `${HOME}/Downloads-old/x`), MAC),
    ).toBeUndefined();
  });

  it("is never claimed off the Mac", () => {
    for (const platform of ["linux", "win32"])
      expect(
        privacyRefusal(errno("EPERM", `${HOME}/Downloads/x`), {
          platform,
          home: HOME,
        }),
      ).toBeUndefined();
  });

  it("reads a command's words for EPERM, at the operation's path", () => {
    expect(
      privacyRefusal(
        "head: /Users/user/Documents/a.txt: Operation not permitted",
        {
          ...MAC,
          path: `${HOME}/Documents/a.txt`,
        },
      )?.place,
    ).toBe(`${HOME}/Documents`);
    // Words but no path: nothing to place it in.
    expect(
      privacyRefusal("cat: x: Operation not permitted", MAC),
    ).toBeUndefined();
  });

  it("prefers the failure's own path, through its causes", () => {
    const wrapped = new Error("the folder could not be read", {
      cause: errno(
        "EPERM",
        `${HOME}/Library/Mobile Documents/com~apple~CloudDocs/a`,
      ),
    });
    expect(privacyRefusal(wrapped, { ...MAC, path: `${HOME}/src` })?.name).toBe(
      "iCloud Drive",
    );
  });

  it("says a runtime's file error, which carries its errno as `code`", () => {
    const runtimeError = Object.assign(
      new Error("読み込めませんでした（EPERM）"),
      {
        path: `${HOME}/Downloads`,
        code: "EPERM",
      },
    );
    expect(privacyRefusal(runtimeError, MAC)?.place).toBe(`${HOME}/Downloads`);
  });

  it("sends Full Disk Access's places to its pane", () => {
    const mail = privacyRefusal(
      errno("EPERM", `${HOME}/Library/Mail/V10`),
      MAC,
    );
    expect(mail).toEqual({
      place: `${HOME}/Library/Mail`,
      name: "~/Library/Mail",
      shown: "~/Library/Mail",
      pane: "full_disk_access",
    });
    expect(privacyRefusal(errno("EPERM", `${HOME}/.Trash`), MAC)?.pane).toBe(
      "full_disk_access",
    );
    // The rest of the Library is not guarded so.
    expect(
      privacyRefusal(errno("EPERM", `${HOME}/Library/Preferences/x`), MAC),
    ).toBeUndefined();
  });

  it("takes a volume as its own place", () => {
    expect(
      privacyRefusal(errno("EPERM", "/Volumes/USB Stick/photos/1.jpg"), MAC),
    ).toMatchObject({
      place: "/Volumes/USB Stick",
      name: "ボリューム「USB Stick」",
      pane: "files_and_folders",
    });
    expect(guardedPlace("/Volumes", HOME)).toBeUndefined();
  });

  it("takes only absolute paths, normalised", () => {
    expect(guardedPlace("Downloads/x", HOME)).toBeUndefined();
    expect(guardedPlace(`${HOME}/src/../Downloads/`, HOME)?.place).toBe(
      `${HOME}/Downloads`,
    );
  });
});

describe("isOperationNotPermitted", () => {
  it("is EPERM's code or its words, and nothing else", () => {
    expect(isOperationNotPermitted(errno("EPERM"))).toBe(true);
    expect(isOperationNotPermitted(errno("EACCES"))).toBe(false);
    expect(isOperationNotPermitted(new Error("Operation not permitted"))).toBe(
      true,
    );
    expect(isOperationNotPermitted(undefined)).toBe(false);
    expect(isOperationNotPermitted(42)).toBe(false);
  });

  it("is said beside another refusal, and of a file named as one", () => {
    for (const said of [
      "cp: a: Permission denied\ncp: b: Operation not permitted",
      "mv: /Users/user/Documents/File exists: Operation not permitted",
    ]) {
      expect(isOperationNotPermitted(said)).toBe(true);
      expect(isOperationNotPermitted(new Error(said))).toBe(true);
    }
    expect(isOperationNotPermitted("cp: a: Permission denied")).toBe(false);
  });
});

describe("the notice", () => {
  it("is one per place, whichever path in it was refused", () => {
    const a = privacyRefusal(errno("EPERM", `${HOME}/Downloads/a`), MAC);
    const b = privacyRefusal(errno("EPERM", `${HOME}/Downloads/b/c`), MAC);
    expect(a && privacyNoticeKey(a)).toBe(b && privacyNoticeKey(b));
  });

  it("names the place, the feature, why, and the switch to turn on", () => {
    const refusal = guardedPlace(`${HOME}/Downloads/x`, HOME);
    if (refusal === undefined) throw new Error("not guarded");
    const words = privacyNoticeWords(refusal, "file_tree");
    expect(words.summary).toBe(
      "ファイルツリーが「ダウンロード」フォルダ（~/Downloads）にアクセスできませんでした。",
    );
    expect(words.detail).toContain("許可しない");
    expect(words.detail).toContain(privacyPath("ファイルとフォルダ"));
    expect(words.detail).toContain("「ダウンロードフォルダ」");
    expect(words.detail).not.toMatch(/EPERM|TCC/u);
  });

  it("sends a Full Disk Access place to that pane", () => {
    const refusal = guardedPlace(`${HOME}/Library/Safari`, HOME);
    if (refusal === undefined) throw new Error("not guarded");
    expect(privacyNoticeWords(refusal, "editor").detail).toContain(
      `${privacyPath("フルディスクアクセス")} で DevHub をオン`,
    );
  });
});
