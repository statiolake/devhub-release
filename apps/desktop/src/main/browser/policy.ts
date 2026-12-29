/**
 * What an Agent may say to a page in DevHub's browser, over either road:
 * `devhub --tell browser …` or the CDP endpoint (`docs/browser.md`).
 *
 * One rule for both, and it is an allowlist. Measured on this Electron, a
 * page's own `webContents.debugger` is not confined to its page:
 * `Target.getTargets` lists DevHub's own windows, `Target.attachToTarget` on
 * one of them succeeds and `Runtime.evaluate` in that session runs in
 * DevHub's UI, and `Browser.close` quits DevHub. So nothing an Agent names
 * is passed through unless it is one of the commands known to act inside
 * the page (`pageMethods.ts`); one nobody has read is refused.
 *
 * Pure: the gateway and the CLI driver ask, and a test holds it.
 */

import { NOT_IN_DEVHUBS_BROWSER } from "../../model/browserAnswerWords.js";
import { isStringList } from "../../model/record.js";
import { isWebUrl, outsideLink } from "../../model/outsideLinks.js";
import { Refusal } from "../../model/refusal.js";
import { PAGE_METHODS } from "./pageMethods.js";

/** Why no Agent sets where downloads go. */
export const DOWNLOADS_PLACE =
	"ダウンロードの保存先は DevHub が決める ('devhub --tell browser downloads' で見る)。";

/** How an Agent serves a folder to look at an HTML file in it. */
const SERVE_FOLDER = "python3 -m http.server 8000 --directory <folder>";

/** How a local HTML file is seen: an Agent opens no `file:` page. */
export const SERVE_LOCAL_FILE = `フォルダをバックグラウンドで http で配信して (${SERVE_FOLDER})、http://localhost:8000/<file> を開く`;

/** What an Agent is refused on a page DevHub filled a secret into, until the page changes. */
export const REFUSED_ON_FILLED = "drag、evaluate と CDP の直接の命令";
/** What still works there. */
export const WORKS_ON_FILLED =
	"snapshot・click・type・press-key・take-screenshot";

/** Why an input's files are not set by a command: what to do instead. */
const FILES_MESSAGE =
	"ファイルは DevHub を通してだけ、マスターが許したものがページに届く: 'devhub --tell browser file-upload --path F' (入力欄に送るなら --ref eN を付ける。付けなければ、ページが開いたファイル選択に送る)。";

const TOUCH =
	"タッチはマスターのキーボードをページに移してしまうので、ページは Input.dispatchMouseEvent で押す (DevHub がページの中で押す)。";
const CERTIFICATES =
	"証明書を確かめるかどうかは Security.setIgnoreCertificateErrors だけで、プライベートコンテナのタブでだけ変えられる。";
const PERSONS = "許可はマスターが答えるもので、代わりに答えることはできない。";
const SCREENS = "画面はこのマシンのもので、ページのものではない。";
/** A second, older name of what another command does: one of each is an Agent's. */
const INTERCEPTS =
	"リクエストの横取りは Fetch.enable と Fetch.continueRequest などで行う。";
const COMPILED_CODE = "コンパイル済みのコードは渡せない。";
const NEW_DOCUMENT_SCRIPTS =
	"新しいページで動くスクリプトは Page.addScriptToEvaluateOnNewDocument で足し、Page.removeScriptToEvaluateOnNewDocument で外す。";

/**
 * The commands of a page's domains that were read and are not an Agent's,
 * each with what it is told: they name a file of this Mac, are the
 * browser's or the person's, or take the person's own hand off the page. A
 * page's file chooser and the files of an input are DevHub's: a file leaves
 * this Mac for a site only as the person allows
 * (`WorkspaceBrowser.sendFiles`). `Page.bringToFront` is Chromium's
 * activate-and-focus of the web contents, which moves the keyboard into the
 * page inside DevHub's window, whatever the person was typing in: the CDP
 * endpoint answers it itself, as DevHub's tab in front (`cdpEndpoint.ts`),
 * and it never reaches Chromium.
 */
const WITHHELD: Readonly<Record<string, string>> = {
	"DOM.setFileInputFiles": FILES_MESSAGE,
	"DOM.getFileInfo": "ファイルがこのマシンのどこにあるかはマスターのもの。",
	"Debugger.setReturnValue":
		"どの関数の戻り値かを名指せない。止まったフレームの値は Debugger.setVariableValue で変える。",
	"Emulation.addScreen": SCREENS,
	"Emulation.getScreenInfos": SCREENS,
	"Emulation.removeScreen": SCREENS,
	"Emulation.setPrimaryScreen": SCREENS,
	"Emulation.updateScreen": SCREENS,
	"HeapProfiler.addInspectedHeapObject":
		"ヒープのオブジェクトは HeapProfiler.getObjectByHeapObjectId で受け取る。",
	"Input.dispatchTouchEvent": TOUCH,
	"Input.emulateTouchFromMouseEvent": TOUCH,
	"Input.synthesizeTapGesture": TOUCH,
	"Input.setIgnoreInputEvents":
		"ページはマスターも使うので、入力を受け付けなくすることはできない。",
	"LayerTree.loadSnapshot": "描画の記録を外から読み込むことはできない。",
	"Network.continueInterceptedRequest": INTERCEPTS,
	"Network.getResponseBodyForInterception": INTERCEPTS,
	"Network.setRequestInterception": INTERCEPTS,
	"Network.takeResponseBodyForInterceptionAsStream": INTERCEPTS,
	"Page.addScriptToEvaluateOnLoad": NEW_DOCUMENT_SCRIPTS,
	"Page.removeScriptToEvaluateOnLoad": NEW_DOCUMENT_SCRIPTS,
	"Page.addCompilationCache": COMPILED_CODE,
	"Page.produceCompilationCache": COMPILED_CODE,
	"Page.bringToFront":
		"タブを前に出すには 'devhub --tell browser tabs select <index>' を使う。",
	"Page.close": "タブを閉じるには 'devhub --tell browser tabs close' を使う。",
	"Page.crash": "ページを壊すことはできない。",
	"Page.resetNavigationHistory": "履歴はマスターのものでもあるので消せない。",
	"Page.setDownloadBehavior": DOWNLOADS_PLACE,
	"Page.setInterceptFileChooserDialog": FILES_MESSAGE,
	"Page.setRPHRegistrationMode": PERSONS,
	"Page.setSPCTransactionMode": PERSONS,
	"Page.setWebLifecycleState": "ページを止めるかどうかは DevHub が決める。",
	"Security.handleCertificateError": CERTIFICATES,
	"Security.setOverrideCertificateErrors": CERTIFICATES,
};

/** Whether a command may be sent to a page session, by any Agent, by either road. */
export function pageMethodAllowed(method: string): boolean {
	return PAGE_METHODS.has(method);
}

/**
 * What a refusal says. The same words on both roads, so an Agent that reads
 * one recognises the other.
 */
export function refusedMethodMessage(method: string): string {
	const why = Object.hasOwn(WITHHELD, method)
		? WITHHELD[method]!
		: "使えるのは、あなた自身のページの中で働くものとして DevHub が知っているものだけ (docs/browser.md)。";
	return `${method} は ${NOT_IN_DEVHUBS_BROWSER}。${why}`;
}

/** Why a certificate is still checked in a tab with the person's sign-ins. */
export const CERTIFICATES_KEPT = `Security.setIgnoreCertificateErrors は、このタブでは使えない。マスターのサインインがあるタブでは、つながる先が本物かをいつも確かめる。${CERTIFICATES} 'devhub --tell browser tabs new about:blank --container <name>' でコンテナのタブを開き、そこで Security.setIgnoreCertificateErrors を送ってから移る。`;

/** The files a drag names (`Input.dispatchDragEvent`), by path; none when it names none. */
export function draggedFiles(
	method: string,
	params: Readonly<Record<string, unknown>>,
): readonly string[] | undefined {
	if (method !== "Input.dispatchDragEvent") return undefined;
	const files = (params["data"] as { files?: unknown } | undefined)?.files;
	if (files === undefined || (Array.isArray(files) && files.length === 0))
		return undefined;
	if (!isStringList(files))
		throw new Refusal(
			"Input.dispatchDragEvent の data.files はパスのリストで渡す。",
		);
	return files as string[];
}

/**
 * What an Agent asked for is not let through: by DevHub's rules, for want of
 * a grant, or by the person's word. Any other `Refusal` is one that was
 * allowed and could not be done. The log tells the two apart (`agentAct.ts`).
 */
export class NotAllowed extends Refusal {}

/** A command an Agent named that the policy refuses. */
export class PolicyRefusal extends NotAllowed {
	readonly method: string;
	constructor(method: string, why = refusedMethodMessage(method)) {
		super(why);
		this.method = method;
	}
}

/** The web and a blank page: where an Agent may go, and so may a page itself. */
function webOrBlank(url: string): boolean {
	return isWebUrl(url) || url === "about:blank";
}

/** Where a page's address takes it: there, out of the browser, or nowhere. */
export type PageGoes = "go" | "external" | "never";

/**
 * Whether a URL is one a page may navigate to without asking: where an Agent
 * may go, and the documents a page makes itself (`data:`, `blob:`, and
 * `about:srcdoc`). Another scheme is a link out of the browser (`mailto:`,
 * `zoommtg:`) and is the person's to follow; one that opens nowhere outside
 * a page (`outsideLink`) goes nowhere: `devhub:`, which names places in
 * DevHub, a file, Chromium's own pages.
 */
export function pageNavigable(url: string): PageGoes {
	if (webOrBlank(url) || /^(?:about|data|blob):/iu.test(url)) return "go";
	const { kind } = outsideLink(url);
	return kind === "mail" || kind === "ask" ? "external" : "never";
}

/**
 * Why an Agent may not take a page to `url`; undefined where it may: the web
 * and a blank page. Another scheme (`file:`, `devhub:`, `chrome:`,
 * `javascript:`, a custom app's) is refused; the person can still follow one
 * from the page, and is asked (`pageNavigable`).
 *
 * Asked by the two acts themselves, never by a road to them: opening a tab
 * for an Agent (`AgentBrowser.openTab`) and a page's command
 * (`refuseOnParameters`). It is said alike on every road: which URLs an
 * Agent opens, and how it opens what it wanted — a local HTML file served
 * over http by the Agent, so it never reaches for a browser of its own
 * instead.
 */
export function navigationRefusal(url: string): string | undefined {
	if (webOrBlank(url)) return undefined;
	return `${url} はエージェントが開けるページではない。開けるのは http(s) と about:blank だけ。ローカルの HTML ファイルを見るには、${SERVE_LOCAL_FILE}。開発サーバーは、その http://localhost:<port>/ を開く。`;
}
