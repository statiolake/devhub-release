/**
 * A test's page in DevHub's Electron: loaded, and waited for until it says it
 * is drawn (`document.body.dataset.ready`). A page that throws on its way is
 * the test's failure, with what it threw; so is one that never says it.
 */

const LONGEST_MS = 20_000;

/** Load `file` in `window`, and `settle` ms more once it is drawn. */
export async function loadPage(window, file, options, settle) {
  const { webContents } = window;
  const said = [];
  const hear = ({ level, message }) => {
    if (level === "error") said.push(message);
  };
  webContents.on("console-message", hear);
  try {
    await window.loadFile(file, options);
    const from = Date.now();
    for (;;) {
      const thrown = said.filter((one) => one.startsWith("Uncaught"));
      if (thrown.length > 0)
        throw new Error(`${file} threw as it was drawn:\n${thrown.join("\n")}`);
      if (
        await webContents.executeJavaScript(
          "document.body.dataset.ready !== undefined",
        )
      )
        break;
      if (Date.now() - from > LONGEST_MS)
        throw new Error(
          [
            `${file} did not say it is drawn (data-ready) in ${LONGEST_MS / 1000} s`,
            ...said,
          ].join("\n"),
        );
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    await new Promise((resolve) => setTimeout(resolve, settle));
  } finally {
    webContents.off("console-message", hear);
  }
}
