import { recordMainError } from './main-log.js';
import { existsSync, mkdirSync, mkdtempSync, rmSync, realpathSync, statSync, readFileSync, type Stats } from "node:fs";
import { mkdtemp, mkdir, readFile, readdir, rm, stat, lstat } from "node:fs/promises";
import { tmpdir, homedir } from "node:os";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import {
  app,
  BrowserWindow,
  dialog,
  Menu,
  protocol,
  screen,
  session,
  shell,
  type OpenDialogOptions,
  type OpenDialogReturnValue,
  type SaveDialogOptions,
  type SaveDialogReturnValue,
  type Session,
} from "electron";
import type {
  CoreErrorCode,
  PreviewDocument,
} from "../../packages/contracts/src/desktop.js";
import type { ExportDocumentInput } from "../server/index.js";
import { close_pandoc } from "../../packages/core/src/pandoc.js";
import { render_text } from "../../packages/core/src/render.js";
import { default_root } from "../../packages/core/src/workspace.js";
import { argumentsOf, runCommand, throughBridge, earlyCommand } from "../cli/commands.js";
import { prepareLauncher } from "../cli/launcher.js";
import { atomicWriteFile } from "../../packages/renderer/src/output.js";
import { atomicWriteFile as privateWrite } from "../../packages/core/src/atomic.js";
import { RenderWindowPool } from "../../packages/renderer/src/render-window.js";
import { STUDIO_RENDER_SCHEME } from "../../packages/renderer/src/protocol.js";
import {
  startStudioHost,
  type DiagnosticItem,
  type StudioHost,
  type HostWorkspace,
} from "../server/index.js";
import {
  openWorkspace,
  type WorkspaceService,
} from "../server/workspace-service.js";

import { DesktopUpdates } from './updates.js';
import { WindowStateStore, placeWindow } from './window-state.js';
import { projectionPlacement } from './projection-window.js';

let desktopUpdates: DesktopUpdates | undefined;

type ExportFormat = "html" | "pdf";

interface CodedError extends Error {
  code: CoreErrorCode;
}

/*
 * Native main-process labels are centralized here. Renderer labels live in
 * packages/web/strings.js; dialogs owned by Electron cannot import that module.
 */
const MAIN_STRINGS = Object.freeze({
  exportHtml: "HTMLを書き出す",
  exportPdf: "PDFを書き出す（試験的）",
  chooseWorkspace: "保管フォルダを選ぶ",
  closeSaveError: "変更を保存できませんでした",
  closeSaveDetail: "保存せずに終了すると、未保存の変更は失われます。",
  closeSaveButtons: ["保存を再試行", "編集に戻る", "保存せずに終了"],
  startupError: "Slide Studio を起動できません",
  pandocMissing: (path: string) =>
    `Pandoc が見つかりません: ${path}。「npm run setup:pandoc」を実行してください。`,
  pdfTimeout: (ms: number) => `PDF出力が ${ms}ms でタイムアウトしました`,
});

let mainWindow: BrowserWindow | undefined;
// The presenter's projection window, so the presenter can bring it to front.
let projectionWindow: BrowserWindow | undefined;
let desktopHost: StudioHost | undefined;
let workspaceService: WorkspaceService | undefined;
let pendingWorkspaceService: WorkspaceService | undefined;
let workspace: HostWorkspace | undefined;
let appPath = "";
let uiDirectory = "";
let pandocPath = "";
let hiddenWindow = false;
let shuttingDown = false;
let forceQuit = false;
let pdfTail: Promise<void> = Promise.resolve();
let activePdfDeadline: { abort(reason: string): void; dispose(): void } | undefined;
let pdfTemporaryRoot = "";
let credentialToken = "";
let adminOriginValue = "";
let bootstrapUrl = "";
let uiSession: Session | undefined;
const allowedOrigins = new Set<string>();

function codedError(code: CoreErrorCode, message: string): CodedError {
  const error = new Error(message) as CodedError;
  error.code = code;
  return error;
}

function argumentValue(argv: string[], name: string): string | undefined {
  const flag = `--${name}`;
  for (let index = 0; index < argv.length; index++) {
    const argument = argv[index];
    if (argument === flag) {
      const value = argv[index + 1];
      return value === undefined || value.startsWith("--") ? undefined : value;
    }
    if (argument?.startsWith(`${flag}=`)) {
      const value = argument.slice(flag.length + 1);
      return value.length === 0 ? undefined : value;
    }
  }
  return undefined;
}

/** In source runs Electron may report the script directory; find the repo root from it. */
function resolveSourceRoot(appDirectory: string): string {
  let candidate = appDirectory;
  for (let depth = 0; depth < 5; depth++) {
    if (existsSync(join(candidate, "dist", "packages", "web", "app.html"))) return candidate;
    const parent = dirname(candidate);
    if (parent === candidate) break;
    candidate = parent;
  }
  return appDirectory;
}

function canonicalPath(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return resolve(path);
  }
}

function installApplicationMenu(): void {
  const command = (name: string) => { void mainWindow?.webContents.executeJavaScript(
    `window.dispatchEvent(new CustomEvent('studio-settings-command', {detail: ${JSON.stringify(name)}}))`
  ).catch(error => console.error('[settings]', error)); };
  const mac = process.platform === 'darwin';
  // Navigate through the renderer so unsaved edits are flushed before leaving.
  const goHome = () => {
    if (!mainWindow || mainWindow.isDestroyed()) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
    void mainWindow.webContents.executeJavaScript("import('/web/app.js').then(module => module.navigate('/'))", true)
      .catch(error => console.error('[menu]', error));
  };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    ...(mac ? [{ role: 'appMenu' as const }] : []),
    { label: 'ファイル', submenu: [
      { label: 'ホームに戻る', accelerator: 'CmdOrCtrl+Shift+H', click: goHome },
      { type: 'separator' },
      { role: 'close', label: 'ウィンドウを閉じる' },
      ...(mac ? [] : [{ role: 'quit' as const, label: '終了' }]),
    ] },
    { role: 'editMenu' },
    { label: '表示', submenu: [
      { label: '設定…', accelerator: 'CmdOrCtrl+,', click: () => command('open') },
      { type: 'separator' },
      { label: '拡大', accelerator: 'CmdOrCtrl+Plus', click: () => command('in') },
      { label: '縮小', accelerator: 'CmdOrCtrl+-', click: () => command('out') },
      { label: '実際のサイズ', accelerator: 'CmdOrCtrl+0', click: () => command('reset') },
    ] },
    { label: 'ウィンドウ', role: 'window', submenu: [
      { role: 'minimize', label: '最小化' },
      mac ? { role: 'zoom', label: 'ズーム' }
        : { label: '最大化', click: (_item, window) => { if (window instanceof BrowserWindow) window.isMaximized() ? window.unmaximize() : window.maximize(); } },
      ...(mac ? [{ type: 'separator' as const }, { role: 'front' as const, label: 'すべてを手前に移動' }] : []),
    ] },
  ]));
}

async function sweepPdfTemporaryDirectories(): Promise<void> {
  try {
    const entries = await readdir(pdfTemporaryRoot, { withFileTypes: true });
    await Promise.all(entries
      .filter((entry) => entry.isDirectory() && entry.name.startsWith("slide-studio-pdf-"))
      .map((entry) => rm(join(pdfTemporaryRoot, entry.name), {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 100,
      })));
  } catch (error) {
    console.error("[desktop] cannot sweep temporary PDF directories", error);
  }
}

function resolveWorkspaceRoot(userData: string): { root: string; sample: boolean } {
  const argv = process.argv.slice(1);
  const requested = argumentValue(argv, "root") ?? process.env.SLIDE_STUDIO_HOME;
  if (requested !== undefined && requested.trim().length > 0) {
    if (!isAbsolute(requested)) {
      throw codedError("INVALID_INPUT", "--root/SLIDE_STUDIO_HOME must be an absolute path");
    }
    let stat: Stats;
    try {
      stat = statSync(requested);
    } catch {
      throw codedError("INVALID_INPUT", `workspace folder does not exist: ${requested}`);
    }
    if (!stat.isDirectory()) {
      throw codedError("INVALID_INPUT", `workspace path is not a directory: ${requested}`);
    }
    return { root: requested, sample: false };
  }
  const saved=readWorkspaceLocations().current;
  if(saved && existsSync(saved) && statSync(saved).isDirectory()) return {root:saved,sample:false};
  const root = join(userData, "trial-workspace");
  mkdirSync(root, { recursive: true });
  return { root, sample: true };
}

function resolvePandocPath(): string {
  const binary = process.platform === "win32" ? "pandoc.exe" : "pandoc";
  if (app.isPackaged) {
    // Packaged builds always use the verified binary staged by electron-builder.
    const resources = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
    if (resources === undefined) {
      throw codedError("INVALID_INPUT", "Electron resources path is unavailable");
    }
    return join(resources, "pandoc", "bin", binary);
  }
  const explicit = process.env.SLIDE_STUDIO_PANDOC;
  if (explicit !== undefined && explicit.length > 0) {
    if (!isAbsolute(explicit)) {
      throw codedError("INVALID_INPUT", "SLIDE_STUDIO_PANDOC must be an absolute path");
    }
    return explicit;
  }
  return join(appPath, "resources", "pandoc", "bin", binary);
}

function assertPandocAvailable(): void {
  let stat: Stats;
  try {
    stat = statSync(pandocPath);
  } catch {
    throw codedError("INVALID_INPUT", MAIN_STRINGS.pandocMissing(pandocPath));
  }
  if (!stat.isFile()) throw codedError("INVALID_INPUT", "Pandoc path is not a file");
}

function isLoopbackOrInternal(raw: string): boolean {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (["about:", "data:", "blob:", "devtools:"].includes(url.protocol)) return true;
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return url.hostname === "127.0.0.1"
    || url.hostname === "localhost"
    || url.hostname === "::1"
    || url.hostname === "[::1]";
}

function navigationUrl(args: unknown[]): string | undefined {
  for (const value of args) {
    if (typeof value === "string") return value;
    if (value !== null && typeof value === "object" && "url" in value) {
      const url = (value as { url?: unknown }).url;
      if (typeof url === "string") return url;
    }
  }
  return undefined;
}

function redactCredential(text: string): string {
  return credentialToken.length === 0 ? text : text.replaceAll(credentialToken, "[redacted]");
}

function originAllowed(raw: string): boolean {
  try {
    return allowedOrigins.has(new URL(raw).origin);
  } catch {
    return false;
  }
}

function mainNavigationAllowed(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  if (raw === "about:blank") return true;
  return adminOriginValue.length > 0 && originAllowed(raw) && new URL(raw).origin === adminOriginValue;
}

function frameNavigationAllowed(raw: string | undefined): boolean {
  if (raw === undefined) return false;
  if (raw === "about:blank" || raw === "about:srcdoc" || raw.startsWith("about:srcdoc:")) return true;
  const lower = raw.toLowerCase();
  if (lower.startsWith("data:") || lower.startsWith("blob:")) return true;
  return originAllowed(raw);
}

function waitForPdfQueue(): Promise<void> {
  return pdfTail;
}

function enqueuePdf<T>(task: () => Promise<T>): Promise<T> {
  const result = pdfTail.then(task, task);
  pdfTail = result.then(() => undefined, () => undefined);
  return result;
}

function safeFileStem(title: string): string {
  const value = title
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_")
    .replace(/^\.+/, "")
    .trim()
    .slice(0, 80);
  return value.length === 0 ? "slides" : value;
}

function applySessionPolicy(target: Session): void {
  const allowClipboardWrite = (contents: Electron.WebContents | null, permission: string, isMainFrame: boolean, url?: string) =>
    permission === 'clipboard-sanitized-write' && isMainFrame && !!mainWindow && !mainWindow.isDestroyed()
    && contents === mainWindow.webContents && !!adminOriginValue && !!url && URL.canParse(url)
    && new URL(url).origin === adminOriginValue;
  target.setPermissionRequestHandler((contents, permission, callback, details) => {
    callback(allowClipboardWrite(contents, permission, details.isMainFrame, details.requestingUrl));
  });
  target.setPermissionCheckHandler((contents, permission, origin, details) =>
    allowClipboardWrite(contents, permission, details.isMainFrame, origin));
  target.on("will-download", (event, item, contents) => {
    // Only authenticated admin UI creates these local export blobs.
    const trusted = mainWindow && contents === mainWindow.webContents && desktopHost
      && item.getURL().startsWith(`blob:${desktopHost.adminOrigin}/`);
    if (!trusted) event.preventDefault();
  });
  target.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
    callback({ cancel: !isLoopbackOrInternal(details.url) });
  });
}

function installSessionPolicy(): void {
  uiSession = session.fromPartition("slide-studio-ui", { cache: false });
  applySessionPolicy(uiSession);
  applySessionPolicy(session.defaultSession);
}

function isProjectionUrl(url: string): boolean {
  try { return mainNavigationAllowed(url) && new URL(url).pathname === '/web/projection.html'; } catch { return false; }
}

/** Brings the open projection window to front. A renderer's `window.focus()` cannot do this reliably. */
function focusProjectionWindow(): boolean {
  const target = projectionWindow;
  if (target === undefined || target.isDestroyed()) return false;
  if (target.isMinimized()) target.restore();
  target.show();
  target.moveTop();
  target.focus();
  return true;
}

/**
 * A new window takes keyboard focus. The projection window only shows slides,
 * so leave the keys with the presenter view that opened it: otherwise O and
 * page numbers would open the overview or the number entry on the projection.
 * On the same display it is created hidden and shown without focus, so it stays
 * in front of the presenter view. On another display it goes full screen after
 * it is shown, so give the focus back then as well.
 */
function keepPresenterFocused(owner: BrowserWindow, projection: BrowserWindow, fullscreen: boolean): void {
  if (!fullscreen) { projection.showInactive(); return; }
  const giveBack = () => {
    if (owner.isDestroyed() || projection.isDestroyed()) return;
    owner.focus();
    owner.webContents.focus();
  };
  giveBack();
  projection.once('ready-to-show', giveBack);
  if (fullscreen) projection.once('enter-full-screen', giveBack);
}

function installWindowPolicy(window: BrowserWindow): void {
  const contents = window.webContents;
  let completingClose = false;
  let preparingLeave: Promise<void> | null = null;
  let closeRequested = false;
  const leaveAfterSave = (close = false, unloadBlocked = false) => {
    closeRequested ||= close;
    if (preparingLeave || contents.isDestroyed()) return;
    preparingLeave = (async () => {
      while (!contents.isDestroyed()) {
        const current = contents.getURL();
        // Only the trusted application document owns pending writes.
        if (mainNavigationAllowed(current) && /^\/(?:deck\/|agents$)/u.test(new URL(current).pathname)) {
          const saved: unknown = !unloadBlocked && await contents.executeJavaScript(
            "import('/web/app.js').then(module => module.flushBeforeLeave())", true,
          ).catch(() => false);
          if (contents.isDestroyed()) return;
          if (saved !== true) {
            if (!closeRequested) return;
            const { response } = await dialog.showMessageBox(window, {
              type: 'warning', message: MAIN_STRINGS.closeSaveError, detail: MAIN_STRINGS.closeSaveDetail,
              buttons: MAIN_STRINGS.closeSaveButtons, defaultId: 0, cancelId: 1,
            });
            if (response === 0) { unloadBlocked = false; continue; }
            if (response === 2 && !window.isDestroyed()) window.destroy();
            return;
          }
        }
        if (closeRequested) { completingClose = true; window.close(); }
        else contents.reload();
        return;
      }
    })().catch(error => { console.error('[desktop] could not finish automatic save', error instanceof Error ? error.message : 'unknown error'); })
      .finally(() => { preparingLeave = null; closeRequested = false; });
  };
  window.on('close', event => {
    if (completingClose || shuttingDown) return;
    event.preventDefault();
    leaveAfterSave(true);
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (window === mainWindow && isProjectionUrl(url)) {
      // With an external display, open full screen there; otherwise a quarter of this display.
      // On this display it opens hidden and keepPresenterFocused shows it without taking the keys.
      const { bounds, external } = projectionPlacement(screen.getAllDisplays(), screen.getDisplayMatching(window.getBounds()));
      return { action: 'allow', overrideBrowserWindowOptions: {
        ...bounds, fullscreen: external, show: external, title:'投影用スライド',
        webPreferences:{session:uiSession!,sandbox:true,contextIsolation:true,nodeIntegration:false,nodeIntegrationInSubFrames:false,webviewTag:false,spellcheck:false} } };
    }
    console.error(`[desktop] blocked window.open: ${redactCredential(url)}`);
    return { action: "deny" };
  });
  contents.on('did-create-window', (child, details) => {
    installWindowPolicy(child);
    window.once('closed', () => { if (!child.isDestroyed()) child.destroy(); });
    if (isProjectionUrl(details.url)) {
      projectionWindow = child;
      child.once('closed', () => { if (projectionWindow === child) projectionWindow = undefined; });
      keepPresenterFocused(window, child, details.options.fullscreen === true);
    }
  });
  contents.on("will-attach-webview", (event) => {
    event.preventDefault();
  });
  contents.on("before-input-event", (event, input) => {
    const key = input.key.toLowerCase();
    const reload = key === "f5" || ((input.control || input.meta) && key === "r");
    if (reload && !shuttingDown) {
      event.preventDefault();
      leaveAfterSave();
    }
  });
  contents.on("will-navigate", (...args: unknown[]) => {
    const raw = navigationUrl(args);
    const event = args.find(
      (value) => value !== null && typeof value === "object" && "preventDefault" in value,
    ) as { preventDefault?: () => void } | undefined;
    if (!mainNavigationAllowed(raw)) {
      event?.preventDefault?.();
      console.error(`[desktop] blocked navigation: ${redactCredential(raw ?? "<unknown>")}`);
    }
  });
  contents.on("will-redirect", (...args: unknown[]) => {
    const raw = navigationUrl(args);
    if (!mainNavigationAllowed(raw)) {
      const event = args.find(
        (value) => value !== null && typeof value === "object" && "preventDefault" in value,
      ) as { preventDefault?: () => void } | undefined;
      event?.preventDefault?.();
      console.error(`[desktop] blocked redirect: ${redactCredential(raw ?? "<unknown>")}`);
    }
  });
  contents.on("will-frame-navigate", (...args: unknown[]) => {
    const raw = navigationUrl(args);
    if (!frameNavigationAllowed(raw)) {
      const event = args.find(
        (value) => value !== null && typeof value === "object" && "preventDefault" in value,
      ) as { preventDefault?: () => void } | undefined;
      event?.preventDefault?.();
      console.error(`[desktop] blocked frame navigation: ${redactCredential(raw ?? "<unknown>")}`);
    }
  });
  contents.on("render-process-gone", () => {
    console.error("[desktop] renderer process gone; reloading the admin UI");
    if (shuttingDown) return;
    setTimeout(() => {
      if (shuttingDown || mainWindow === undefined || mainWindow.isDestroyed()) return;
      const target = mainWindow.webContents.getURL();
      // Keep the current admin route; the per-origin sessionStorage token makes
      // a root bootstrap unnecessary after the initial launch.
      if (mainNavigationAllowed(target)) void mainWindow.loadURL(target);
      else void mainWindow.loadURL(bootstrapUrl);
    }, 250);
  });

  contents.on("will-prevent-unload", () => {
    const close = completingClose;
    completingClose = false;
    setTimeout(() => leaveAfterSave(close, close), 0);
  });
}

let mainWindowState: WindowStateStore | undefined;
/** Save the main window's normal bounds and maximized state as it moves, resizes or closes. */
function trackMainWindowState(window: BrowserWindow, store: WindowStateStore): void {
  mainWindowState = store;
  const remember = () => {
    // A minimized window keeps the state it had before minimizing.
    if (window.isDestroyed() || window.isMinimized()) return;
    store.schedule({ ...window.getNormalBounds(), maximized: window.isMaximized() || window.isFullScreen() });
  };
  window.on("resize", remember).on("move", remember).on("maximize", remember).on("unmaximize", remember)
    .on("enter-full-screen", remember).on("leave-full-screen", remember);
  window.on("close", () => { remember(); void store.flush(); });
}

function createMainWindow(adminOrigin: string, token: string, deck?: string): void {
  credentialToken = token;
  bootstrapUrl = `${adminOrigin}${deck ? '/deck/' + encodeURIComponent(deck) : '/'}#token=${encodeURIComponent(token)}`;
  // Restore the previous size and position, kept inside a connected display.
  const stateStore = new WindowStateStore(join(app.getPath("userData"), "window-state.json"));
  const saved = stateStore.read();
  const restored = placeWindow(saved, screen.getAllDisplays().map(display => display.workArea), { width: 900, height: 600 });
  const area = restored ? screen.getDisplayMatching(restored).workArea : screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
  const width = restored?.width ?? Math.min(area.width, Math.max(900, Math.round(area.width * 0.94)));
  const height = restored?.height ?? Math.min(area.height, Math.max(600, Math.round(area.height * 0.94)));
  mainWindow = new BrowserWindow({
    show: !hiddenWindow,
    x: restored?.x ?? area.x + Math.round((area.width - width) / 2),
    y: restored?.y ?? area.y + Math.round((area.height - height) / 2),
    width,
    height,
    minWidth: Math.min(900, area.width),
    minHeight: Math.min(600, area.height),
    title: "Slide Studio",
    autoHideMenuBar: process.platform !== "darwin",
    webPreferences: {
      session: uiSession!,
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      nodeIntegrationInSubFrames: false,
      webviewTag: false,
      spellcheck: false,
    },
  });
  installWindowPolicy(mainWindow);
  // maximize() would also show a hidden test window.
  if (restored && saved?.maximized && !hiddenWindow) mainWindow.maximize();
  trackMainWindowState(mainWindow, stateStore);
  mainWindow.on("closed", () => {
    mainWindow = undefined;
    void shutdown(0);
  });
  // The fragment carries the per-launch credential; it is never sent over HTTP.
  void mainWindow.loadURL(bootstrapUrl).catch((error: unknown) => {
    const detail = error instanceof Error ? error.message.replaceAll(token, "[redacted]") : "unknown error";
    console.error(`[desktop] cannot load the admin UI: ${detail}`);
  });
}

function defaultExportDirectory(): string {
  try {
    return app.getPath("documents");
  } catch {
    try {
      return app.getPath("home");
    } catch {
      return tmpdir();
    }
  }
}

function showSaveDialog(options: SaveDialogOptions): Promise<SaveDialogReturnValue> {
  return mainWindow === undefined || mainWindow.isDestroyed()
    ? dialog.showSaveDialog(options)
    : dialog.showSaveDialog(mainWindow as BrowserWindow, options);
}

function showOpenDialog(options: OpenDialogOptions): Promise<OpenDialogReturnValue> {
  return mainWindow === undefined || mainWindow.isDestroyed()
    ? dialog.showOpenDialog(options)
    : dialog.showOpenDialog(mainWindow as BrowserWindow, options);
}

function outputWriteError(error: unknown): CodedError {
  const message = error instanceof Error ? error.message : String(error);
  return codedError("READ_ONLY", `出力先に書き込めません: ${message}`);
}

async function writeOutput(filePath: string, data: string | Uint8Array): Promise<void> {
  try {
    await atomicWriteFile(filePath, data);
  } catch (error) {
    throw outputWriteError(error);
  }
}

async function exportDocument(
  document: PreviewDocument,
  format: ExportFormat,
  title: string,
): Promise<string | null> {
  const extension = format === "html" ? ".html" : ".pdf";
  const result = await showSaveDialog({
    title: format === "html" ? MAIN_STRINGS.exportHtml : MAIN_STRINGS.exportPdf,
    defaultPath: join(defaultExportDirectory(), `${safeFileStem(title)}${extension}`),
    filters: format === "html"
      ? [{ name: "HTML", extensions: ["html"] }]
      : [{ name: "PDF", extensions: ["pdf"] }],
  });
  if (result.canceled || result.filePath === undefined || result.filePath.length === 0) {
    return null;
  }
  if (shuttingDown) return null;
  if (format === "html") {
    await writeOutput(result.filePath, document.html);
    return basename(result.filePath);
  }
  return enqueuePdf(async () => {
    if (shuttingDown) return null;
    return writePdf(document, result.filePath!);
  });
}

function exportHostDocument(
  input: ExportDocumentInput,
  format: ExportFormat,
  title: string,
): Promise<string | null> {
  const rendered = input.rendered;
  const document: PreviewDocument = {
    html: input.html,
    version: input.version,
    slides: rendered?.slides ?? [],
    warnings: (rendered?.warnings ?? []).map((message) => ({
      code: "PANDOC",
      severity: "warning",
      message,
    })),
  };
  return exportDocument(document, format, title);
}

function safeExternalUrl(raw: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return false;
  }
  if (
    parsed.protocol !== "http:"
    && parsed.protocol !== "https:"
    && parsed.protocol !== "mailto:"
  ) {
    return false;
  }
  if (/[\u0000-\u001f]/u.test(raw)) return false;
  return parsed.protocol === "mailto:"
    ? parsed.pathname.trim().length > 0
    : parsed.hostname.length > 0;
}

async function openExternalUrl(raw: string): Promise<boolean> {
  if (!safeExternalUrl(raw)) return false;
  await shell.openExternal(raw);
  return true;
}

function collectDiagnostics(): DiagnosticItem[] {
  let pandocOk = false;
  let pandocDetail = "";
  try {
    pandocOk = statSync(pandocPath).isFile();
    pandocDetail = pandocOk ? pandocPath : `not a file: ${pandocPath}`;
  } catch (error) {
    pandocDetail = error instanceof Error ? error.message : String(error);
  }
  const chromium = typeof process.versions.chrome === "string" ? process.versions.chrome : "";
  return [
    {
      name: "Pandoc",
      ok: pandocOk,
      detail: pandocDetail,
      fix: MAIN_STRINGS.pandocMissing(pandocPath),
    },
    {
      name: "Chromium",
      ok: chromium.length > 0,
      detail: chromium.length > 0 ? `Electron Chromium ${chromium}` : "Chromium is unavailable",
      fix: "",
    },
  ];
}

const renderWindows = new RenderWindowPool();

async function inspectDocument(html: string, options: { pdf: boolean; screenshots: boolean; allSteps: boolean }) {
  return enqueuePdf(async () => {
    const [{ parseRenderJob }, { renderDeck }, { JobDeadline }] = await Promise.all([
      import('../../packages/renderer/src/job.js'), import('../../packages/renderer/src/render.js'), import('../../packages/renderer/src/deadline.js'),
    ]);
    const temporary = await mkdtemp(join(tmpdir(), 'slide-studio-inspect-'));
    const deadline = new JobDeadline(180000, '描画が時間内に完了しませんでした');
    activePdfDeadline = deadline;
    try {
      const inputHtml = join(temporary, 'input.html'), outputDir = join(temporary, 'output');
      await writeOutput(inputHtml, html);
      const result = await renderDeck(parseRenderJob({ schemaVersion: 1, inputHtml, outputDir, timeoutMs: 180000, ...options }), outputDir, deadline, renderWindows);
      const screenshots = await Promise.all(result.steps.filter(s => s.screenshot).map(async s => ({ slide: s.slide, step: s.step, bytes: await readFile(join(outputDir, s.screenshot!)) })));
      return { slides: result.slides, steps: result.steps, screenshots, ...(options.pdf ? { pdf: await readFile(join(outputDir, result.pdfFile)) } : {}) };
    } finally {
      if (activePdfDeadline === deadline) activePdfDeadline = undefined;
      deadline.dispose(); await rm(temporary, { recursive: true, force: true, maxRetries: 5 });
    }
  });
}

async function writePdf(document: PreviewDocument, filePath: string): Promise<string> {
  const [{ parseRenderJob }, { renderDeck, RenderFailure }, { JobDeadline }] = await Promise.all([
    import("../../packages/renderer/src/job.js"),
    import("../../packages/renderer/src/render.js"),
    import("../../packages/renderer/src/deadline.js"),
  ]);
  if (pdfTemporaryRoot.length === 0) {
    pdfTemporaryRoot = join(app.getPath("userData"), "tmp");
  }
  await mkdir(pdfTemporaryRoot, { recursive: true });
  const temporary = await mkdtemp(join(pdfTemporaryRoot, "slide-studio-pdf-"));
  const timeoutMs = 180_000;
  const deadline = new JobDeadline(timeoutMs, MAIN_STRINGS.pdfTimeout(timeoutMs));
  activePdfDeadline = deadline;
  try {
    const inputHtml = join(temporary, "input.html");
    const outputDir = join(temporary, "output");
    await writeOutput(inputHtml, document.html);
    const job = parseRenderJob({
      schemaVersion: 1,
      inputHtml,
      outputDir,
      timeoutMs,
      screenshots: false,
    });
    const result = await renderDeck(job, outputDir, deadline, renderWindows);
    const pdf = await readFile(join(outputDir, result.pdfFile));
    await writeOutput(filePath, pdf);
    return basename(filePath);
  } catch (error) {
    if (deadline.aborted) {
      throw codedError("RENDER_TIMEOUT", deadline.reason.message);
    }
    if (error instanceof RenderFailure) {
      throw codedError("RENDER_FAILED", error.message);
    }
    throw error;
  } finally {
    if (activePdfDeadline === deadline) activePdfDeadline = undefined;
    deadline.dispose();
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }).catch(
      (error: unknown) => {
        console.error("[desktop] cannot remove the temporary PDF files", error);
      },
    );
  }
}

function readWorkspaceLocations(): {current:string|null;recent:string[]} {
  try {
    const value=JSON.parse(readFileSync(join(app.getPath("userData"),"workspaces.json"),"utf8"));
    const recent=Array.isArray(value.recent) ? value.recent.filter((p:unknown):p is string=>typeof p==="string"&&isAbsolute(p)).slice(0,12) : [];
    return {current:typeof value.current==="string"&&isAbsolute(value.current)?value.current:null,recent};
  } catch {return {current:null,recent:[]};}
}
async function chooseWorkspacePath(input:string,mode:"new"|"existing"):Promise<HostWorkspace | null> {
  const selected=input==="~"?homedir():input.startsWith("~/")?join(homedir(),input.slice(2)):input;
  if(!selected.trim()||!isAbsolute(selected))throw codedError("INVALID_INPUT","保管場所を絶対パスで指定してください");
  const info=await lstat(selected).catch((error:NodeJS.ErrnoException)=>{if(error.code==='ENOENT')return null;throw error;});
  if(mode==="new"){
    if(info)throw codedError("INVALID_INPUT","同じ名前のフォルダがあります。既存フォルダを選ぶか、名前を変えてください");
    await mkdir(dirname(selected),{recursive:true});await mkdir(selected,{mode:0o700});
  } else {
    if(!info || !(await stat(selected)).isDirectory())throw codedError("INVALID_INPUT","既存のフォルダを選んでください");
    const names=await readdir(selected);
    const directory=async(name:string)=>(await stat(join(selected,name)).catch(()=>null))?.isDirectory();
    if(names.length && !(await directory('decks') && (await directory('topics') || await directory('figures'))))throw codedError("INVALID_INPUT","空のフォルダか、スライドの保管フォルダを選んでください");
    const locations = readWorkspaceLocations();
    const known = [workspaceService?.root, locations.current, ...locations.recent].filter((path): path is string => !!path);
    if (names.length && !known.some(path => canonicalPath(path) === canonicalPath(selected))) {
      const prompt = {
        type: "question" as const, buttons: ["キャンセル", "信頼して開く"], defaultId: 0, cancelId: 0,
        message: "この保管フォルダの作成元を信頼しますか？",
        detail: `${selected}\n\n図の表示時にフォルダ内のスクリプトが動きます。AI は AGENTS.md や SKILL.md の指示を読みます。`,
      };
      const answer = mainWindow && !mainWindow.isDestroyed()
        ? await dialog.showMessageBox(mainWindow, prompt) : await dialog.showMessageBox(prompt);
      if (answer.response !== 1) return null;
    }
  }
  return prepareWorkspace(selected);
}
async function selectWorkspace(): Promise<HostWorkspace | null> {
  const result = await showOpenDialog({
    title: MAIN_STRINGS.chooseWorkspace,
    properties: ["openDirectory", "createDirectory"],
  });
  const selected = result.filePaths[0];
  if (result.canceled || selected === undefined || selected.length === 0) return null;
  if (shuttingDown) return null;
  return chooseWorkspacePath(selected,"existing");
}
async function prepareWorkspace(selected:string):Promise<HostWorkspace> {

  if (
    workspaceService !== undefined
    && canonicalPath(selected) === canonicalPath(workspaceService.root)
  ) {
    return workspaceService.workspace;
  }
  const next = await openWorkspace(selected);
  if (shuttingDown) {
    await next.close().catch((error: unknown) => {
      console.error("[desktop] cannot close a workspace opened during shutdown", error);
    });
    throw codedError("INVALID_INPUT", "アプリを終了しています");
  }
  if (pendingWorkspaceService !== undefined) {
    await pendingWorkspaceService.close().catch((error: unknown) => {
      console.error("[desktop] cannot close an uncommitted workspace", error);
    });
  }
  // Ownership transfer is completed by onWorkspaceChanged after the host has
  // committed this workspace and rejected other in-flight operations.
  pendingWorkspaceService = next;
  return next.workspace;
}

async function workspaceChanged(
  next: HostWorkspace,
  previous: HostWorkspace,
): Promise<void> {
  const pending = pendingWorkspaceService;
  workspace = next;
  if (pending === undefined || pending.workspace !== next) {
    console.error("[desktop] host selected an unknown workspace; old lock was not released");
    return;
  }
  pendingWorkspaceService = undefined;
  const old = workspaceService;
  workspaceService = pending;
  const recent=[...new Set([next.root,previous.root,...readWorkspaceLocations().recent])].slice(0,12);
  if (old !== undefined && old.workspace === previous && old !== pending) {
    try {
      await old.close();
    } catch (error) {
      console.error("[desktop] cannot release the previous workspace lock", error);
    }
  }
  await atomicWriteFile(join(app.getPath("userData"),"workspaces.json"),JSON.stringify({current:next.root,recent}));

}

async function start(): Promise<void> {
  try {
    const cli = cliMode ? argumentsOf(process.argv.slice(process.argv.indexOf("--studio-cli") + 1)) : null;
    if (cli && earlyCommand(cli)) { await shutdown(0); return; }
    if (cli) {
      const root = cli.values.root ?? default_root();
      process.env.SLIDE_STUDIO_HOME = resolve(root.startsWith("~/") ? join(homedir(), root.slice(2)) : root);
      const bridged = await throughBridge(process.env.SLIDE_STUDIO_HOME, cli);
      if (bridged !== null) { await shutdown(bridged); return; }
      if (["new", "import", "fig"].includes(cli.positionals[0] ?? "")) mkdirSync(process.env.SLIDE_STUDIO_HOME, {recursive: true});
    }
    appPath = app.isPackaged ? app.getAppPath() : resolveSourceRoot(app.getAppPath());
    uiDirectory = join(appPath, "dist", "packages", "web");
    pdfTemporaryRoot = join(app.getPath("userData"), "tmp");
    mkdirSync(pdfTemporaryRoot, { recursive: true });
    await sweepPdfTemporaryDirectories();
    const userData = app.getPath("userData");
    const requested = resolveWorkspaceRoot(userData);
    pandocPath = resolvePandocPath();
    assertPandocAvailable();
    if (!cliMode) process.env.SLIDE_STUDIO_CLI_BIN = await prepareLauncher(join(userData, "bin"), process.execPath, app.isPackaged ? undefined : join(appPath, "dist/apps/desktop/main.js"));

    workspaceService = await openWorkspace(requested.root, {
      sample: requested.sample,
    });
    workspace = workspaceService.workspace;
    if (cli && cli.positionals[0] && cli.positionals[0] !== "open") {
      const code = await runCommand(workspaceService.workspace, cli, {pandocPath, inspect: inspectDocument, diagnostics: async () => collectDiagnostics()});
      await shutdown(code); return;
    }
    if (shuttingDown) {
      await workspaceService.close();
      workspaceService = undefined;
      workspace = undefined;
      app.exit(0);
      return;
    }

    desktopUpdates = new DesktopUpdates(app.getVersion());
    desktopHost = await startStudioHost({
      settingsPath: join(userData, 'ui-settings.json'),
      applyUiZoom: browserMode ? undefined : percent => { mainWindow?.webContents.setZoomFactor(percent / 100); },
      updates: {
        state: () => desktopUpdates!.snapshot(),
        check: () => desktopUpdates!.check(),
      },
      workspace: workspaceService.workspace,
      uiDirectory,
      pandocPath,
      renderText: render_text,
      selectWorkspace,
      openWorkspace:chooseWorkspacePath,
      recentWorkspaces:()=>readWorkspaceLocations().recent,
      onWorkspaceChanged: workspaceChanged,
      openExternal: openExternalUrl,
      focusProjection: focusProjectionWindow,
      openPath: async path => {
        const error = await shell.openPath(path);
        if (error) throw new Error(error);
      },
      exportDocument: exportHostDocument,
      inspect: inspectDocument,
      aiStorage: join(app.getPath("userData"), "ai"),
      adminPort: browserMode ? Number(argumentValue(process.argv, "port") ?? 4320) : undefined,
      diagnostics: collectDiagnostics,
      onShutdown: async () => {
        // Accepted host operations have settled by now. Cancel any remaining
        // Pandoc subprocess and wait for the desktop PDF queue before the
        // workspace lock is released.
        await close_pandoc();
        await waitForPdfQueue();
      },
    });
    if (shuttingDown) {
      await desktopHost.close();
      desktopHost = undefined;
      app.exit(0);
      return;
    }
    allowedOrigins.add(desktopHost.adminOrigin);
    allowedOrigins.add(desktopHost.contentOrigin);
    adminOriginValue = desktopHost.adminOrigin;

    if (browserMode) {
      const deck = argumentValue(process.argv, "deck");
      const url = `${desktopHost.adminOrigin}${deck ? '/deck/' + encodeURIComponent(deck) : '/'}#token=${encodeURIComponent(desktopHost.token)}`;
      // Keep the credential out of terminal logs; the owner-only bootstrap is
      // available when --no-browser is requested or the OS browser cannot open.
      const bootstrap = join(app.getPath("userData"), "browser-connection.html");
      await privateWrite(bootstrap, `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><a href="${url}">Slide Studio を開く</a>`, 0o600);
      process.stdout.write(`Slide Studio: ${desktopHost.adminOrigin}\n接続用ファイル: ${bootstrap}\n終了: Ctrl+C\n`);
      if (!process.argv.includes("--no-browser")) await shell.openExternal(url);
      return;
    }

    installSessionPolicy();
    createMainWindow(desktopHost.adminOrigin, desktopHost.token, cli?.positionals[0] === "open" ? cli.positionals[1] : argumentValue(process.argv, "deck"));
    desktopUpdates.start();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    mainError("startup", error);
    console.error("[desktop] startup failed", error);
    try {
      if (cliMode || browserMode) { await shutdown(1); return; }
      dialog.showErrorBox(MAIN_STRINGS.startupError, message);
    } catch {
      // The dialog module can be unavailable if Electron is still starting.
    }
    await shutdown(1);
  }
}

async function shutdown(exitCode = 0): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  renderWindows.close();
  desktopUpdates?.stop();
  const windowStateSaved = mainWindowState?.flush();
  activePdfDeadline?.abort("quit requested");
  try {
    await desktopHost?.close();
  } catch (error) {
    console.error("[desktop] cannot close the desktop host", error);
  }
  desktopHost = undefined;
  if (browserMode) await rm(join(app.getPath("userData"), "browser-connection.html"), {force: true});
  await close_pandoc();
  try {
    await pdfTail;
  } catch (error) {
    console.error("[desktop] PDF queue did not settle cleanly", error);
  }
  const pending = pendingWorkspaceService;
  pendingWorkspaceService = undefined;
  if (pending !== undefined) {
    try {
      await pending.close();
    } catch (error) {
      console.error("[desktop] cannot release an uncommitted workspace lock", error);
    }
  }
  const service = workspaceService;
  workspaceService = undefined;
  workspace = undefined;
  if (service !== undefined) {
    // The host has drained accepted writes and its onShutdown has closed
    // Pandoc, so it is now safe to release the cross-process workspace lock.
    try {
      await service.close();
    } catch (error) {
      console.error("[desktop] cannot release the workspace lock", error);
    }
  }
  await windowStateSaved;
  forceQuit = true;
  app.exit(exitCode);
}

// Everything below must be synchronous and must happen before app.whenReady().
const userDataOverride = process.env.SLIDE_STUDIO_ELECTRON_HOME;
const cliMode = process.argv.includes("--studio-cli");
const browserMode = process.argv.includes("--studio-browser") || cliMode && (process.argv.includes("--browser") || process.argv.includes("--no-browser"));
const cliTemporaryProfile = cliMode && !userDataOverride ? mkdtempSync(join(tmpdir(), "slide-studio-cli-")) : null;
const profileDirectory = userDataOverride !== undefined && userDataOverride.length > 0
  ? (isAbsolute(userDataOverride) ? userDataOverride : resolve(process.cwd(), userDataOverride))
  : cliTemporaryProfile ?? join(app.getPath("appData"), app.isPackaged ? "Slide Studio" : "Slide Studio Dev");
const logsDirectory = join(profileDirectory, "logs");
const crashDumpsDirectory = join(profileDirectory, "crashDumps");
const sessionDataDirectory = join(profileDirectory, "sessionData");
mkdirSync(profileDirectory, { recursive: true });
mkdirSync(logsDirectory, { recursive: true });
mkdirSync(crashDumpsDirectory, { recursive: true });
mkdirSync(sessionDataDirectory, { recursive: true });
app.setPath("userData", profileDirectory);
app.setPath("sessionData", sessionDataDirectory);
app.setPath("logs", logsDirectory);

function mainError(event: string, detail: unknown) {
  recordMainError(logsDirectory, event, detail, redactCredential);
}
// Observe fatal exceptions without suppressing Node's normal fatal exit.
process.on("uncaughtExceptionMonitor", (error, origin) => mainError(origin, error));
process.on("unhandledRejection", reason => {
  mainError("unhandledRejection", reason);
  void shutdown(1);
});
app.on("child-process-gone", (_event, detail) => mainError("child-process-gone", `${detail.type}: ${detail.reason} (${detail.exitCode})`));
app.on("render-process-gone", (_event, _contents, detail) => mainError("render-process-gone", `${detail.reason} (${detail.exitCode})`));
app.on("browser-window-created", (_event, window) => {
  window.on("unresponsive", () => mainError("unresponsive", `window ${window.id}`));
});
app.setPath("crashDumps", crashDumpsDirectory);
if (cliTemporaryProfile) app.once("quit", () => { try { rmSync(cliTemporaryProfile, {recursive: true, force: true}); } catch {} });
app.enableSandbox();
app.commandLine.appendSwitch("dns-prefetch-disable");
protocol.registerSchemesAsPrivileged([{
  scheme: STUDIO_RENDER_SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true },
}]);
installApplicationMenu();
for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    void shutdown(130);
  });
}

// requestSingleInstanceLock is scoped by the userData path above, so packaged
// and source runs have separate single-instance domains.
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow === undefined) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.on("before-quit", (event) => {
    if (forceQuit || shuttingDown) return;
    if (mainWindow === undefined || mainWindow.isDestroyed()) {
      event.preventDefault();
      void shutdown(0);
      return;
    }
    event.preventDefault();
    mainWindow.close();
  });

  app.on("window-all-closed", () => {
    if (cliMode || browserMode) return;
    void shutdown(0);
  });

  app.whenReady().then(async () => {
    if (cliMode || browserMode) app.dock?.hide();
    hiddenWindow = process.argv.includes("--hidden");
    await start();
  }).catch((error: unknown) => {
    console.error("[desktop] cannot start Electron", error);
    void shutdown(1);
  });
}
