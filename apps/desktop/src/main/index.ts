import {
  app,
  BrowserWindow,
  ipcMain,
  Tray,
  Menu,
  nativeImage,
  safeStorage,
  shell,
  net,
  session,
  IpcMainInvokeEvent,
} from "electron";
import path from "path";
import fs from "fs";
import os from "os";
import {
  print as printPdfToPrinter,
  getPrinters as getSystemPrinters,
} from "pdf-to-printer";
import { serverManager } from "./serverManager";
import {
  MAX_BINARY_RESPONSE_BYTES,
  MAX_JSON_RESPONSE_BYTES,
  isLoopbackApiUrl,
  normalizeApiServerUrl,
  validateApiFetchRequest,
  validateBoolean,
  validateExternalUrl,
  validatePrintParams,
  validateStoreKey,
  validateStoreValue,
} from "../shared/validation";

let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;

// Single instance lock
const gotTheLock = app.requestSingleInstanceLock();

if (!gotTheLock) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.show();
      mainWindow.focus();
    }
  });

  app.whenReady().then(async () => {
    setupSessionHardening();
    setupIpcHandlers();

    // Production architecture: the desktop app is a counter client for a
    // configurable hosted API. The embedded API is only a local/single-PC
    // fallback, so it is started only when the configured server URL is a
    // loopback address. It additionally requires DATABASE_URL to be set.
    const configured = getConfiguredServerUrl();
    if (configured && isLoopbackApiUrl(configured)) {
      await serverManager.start();
    }

    createWindow();
    createTray();

    app.on("activate", () => {
      if (BrowserWindow.getAllWindows().length === 0) {
        createWindow();
      } else if (mainWindow) {
        mainWindow.show();
      }
    });
  });
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 1024,
    minHeight: 650,
    title: "Chhapai (چھپائی) - Counter App",
    webPreferences: {
      preload: path.join(__dirname, "../preload/index.js"),
      contextIsolation: true,
      nodeIntegration: false,
      // The preload only uses contextBridge/ipcRenderer, so the renderer
      // can run sandboxed with web security on. API traffic goes through
      // the validated api:fetch IPC instead of direct renderer fetches.
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      backgroundThrottling: false,
    },
  });

  // Load renderer
  if (process.env.VITE_DEV_SERVER_URL) {
    mainWindow.loadURL(process.env.VITE_DEV_SERVER_URL);
  } else {
    const indexPath = path.join(__dirname, "../renderer/index.html");
    mainWindow.loadFile(indexPath);
  }

  // The renderer must never navigate away from the bundled UI (or the dev
  // server in development). External links go to the system browser.
  mainWindow.webContents.on("will-navigate", (event, url) => {
    const devUrl = process.env.VITE_DEV_SERVER_URL;
    const allowed =
      url.startsWith("file://") || (devUrl ? url.startsWith(devUrl) : false);
    if (!allowed) {
      event.preventDefault();
    }
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    const validated = validateExternalUrl(url);
    if (validated.ok) {
      shell.openExternal(validated.value);
    }
    return { action: "deny" };
  });

  // Minimize to tray on close
  mainWindow.on("close", (event) => {
    if (!isQuitting) {
      event.preventDefault();
      mainWindow?.hide();
    }
  });
}

function setupSessionHardening() {
  // Deny device/media permissions; only desktop notifications (new job
  // alerts) are used by the renderer.
  session.defaultSession.setPermissionRequestHandler(
    (_webContents, permission, callback) => {
      callback(permission === "notifications");
    },
  );

  // Socket.IO runs in the renderer. A file:// page sends "Origin: null",
  // which the API CORS allowlist rightly rejects. For websocket handshakes
  // to the configured API origin only, drop the Origin header so the API
  // treats it as a non-browser client (the JWT in the handshake auth is
  // still verified server-side). No other request is touched.
  session.defaultSession.webRequest.onBeforeSendHeaders(
    { urls: ["*://*/*"] },
    (details, callback) => {
      const configured = getConfiguredServerUrl();
      let stripOrigin = false;
      if (configured) {
        try {
          const target = new URL(details.url);
          const api = new URL(configured);
          stripOrigin =
            (target.protocol === "ws:" || target.protocol === "wss:") &&
            target.host === api.host;
        } catch {
          stripOrigin = false;
        }
      }
      if (!stripOrigin) {
        callback({ requestHeaders: details.requestHeaders });
        return;
      }
      const requestHeaders = { ...details.requestHeaders };
      delete requestHeaders.Origin;
      delete requestHeaders.origin;
      callback({ requestHeaders });
    },
  );
}

function createTray() {
  // Create simple 16x16 icon in memory if file not found
  const icon = nativeImage.createFromBuffer(
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAAAXNSR0IArs4c6QAAAARnQU1BAACxjwv8YQUAAAAJcEhZcwAADsMAAA7DAcdvqGQAAAA0SURBVDhPY/wPBAwUACYoTVsDGDFhGB2MGlAMkG0AOmbUACMGIAbQzQDG+v9gYMAwhv//AQBPjhkYjL2vCwAAAABJRU5ErkJggg==",
      "base64",
    ),
  );

  tray = new Tray(icon);
  tray.setToolTip("Chhapai Print Counter");

  const contextMenu = Menu.buildFromTemplate([
    {
      label: "Chhapai Kholo (Show Window)",
      click: () => {
        mainWindow?.show();
        mainWindow?.focus();
      },
    },
    { type: "separator" },
    {
      label: "Band Karein (Quit)",
      click: () => {
        isQuitting = true;
        app.quit();
      },
    },
  ]);

  tray.setContextMenu(contextMenu);
  tray.on("double-click", () => {
    mainWindow?.show();
    mainWindow?.focus();
  });
}

// Secure local storage helper
function getConfigFilePath(): string {
  const userData = app.getPath("userData");
  if (!fs.existsSync(userData)) {
    fs.mkdirSync(userData, { recursive: true });
  }
  return path.join(userData, "chhapai-config.json");
}

function readStoredData(): Record<string, any> {
  try {
    const filePath = getConfigFilePath();
    if (!fs.existsSync(filePath)) return {};
    const content = fs.readFileSync(filePath, "utf-8");
    const parsed = JSON.parse(content);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed)
      ? parsed
      : {};
  } catch {
    return {};
  }
}

function writeStoredData(data: Record<string, any>): void {
  try {
    const filePath = getConfigFilePath();
    fs.writeFileSync(filePath, JSON.stringify(data, null, 2), {
      encoding: "utf-8",
      mode: 0o600,
    });
  } catch (err) {
    console.error("Failed to write stored data:", err);
  }
}

/** Canonical configured API base URL from userData, or null if unset/invalid. */
function getConfiguredServerUrl(): string | null {
  const raw = readStoredData()["server_url"];
  return typeof raw === "string" ? normalizeApiServerUrl(raw) : null;
}

function getServerMode(): "hosted" | "local-fallback" | "unconfigured" {
  const configured = getConfiguredServerUrl();
  if (!configured) return "unconfigured";
  return isLoopbackApiUrl(configured) ? "local-fallback" : "hosted";
}

/** Only the main window's renderer may use IPC. */
function assertTrustedSender(event: IpcMainInvokeEvent): void {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error("IPC call from an untrusted sender was rejected.");
  }
}

function setupIpcHandlers() {
  // 1. printers:list
  ipcMain.handle("printers:list", async (event) => {
    assertTrustedSender(event);
    try {
      const printers = await getSystemPrinters();
      if (Array.isArray(printers) && printers.length > 0) {
        return printers
          .map((p: any) => (typeof p === "string" ? p : p.name))
          .filter((name: unknown) => typeof name === "string" && name.length > 0)
          .slice(0, 100);
      }
    } catch (err) {
      console.warn(
        "pdf-to-printer getPrinters failed, falling back to Electron webContents:",
        err,
      );
    }

    if (mainWindow) {
      try {
        const webPrinters = await mainWindow.webContents.getPrintersAsync();
        if (webPrinters.length > 0) {
          return webPrinters.map((p) => p.name).slice(0, 100);
        }
      } catch (err) {
        console.error("Failed to get webContents printers:", err);
      }
    }

    return ["Microsoft Print to PDF"];
  });

  // 2. print:pdf (Real pdf-to-printer / SumatraPDF integration)
  ipcMain.handle("print:pdf", async (event, params) => {
    assertTrustedSender(event);
    const validated = validatePrintParams(params);
    if (!validated.ok) {
      return { success: false, error: validated.error };
    }
    const printParams = validated.value;

    const tempDir = path.join(os.tmpdir(), "chhapai");
    if (!fs.existsSync(tempDir)) {
      fs.mkdirSync(tempDir, { recursive: true });
    }

    const tempFilePath = path.join(
      tempDir,
      `print-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.pdf`,
    );

    try {
      const buffer = Buffer.from(
        printParams.fileData.buffer,
        printParams.fileData.byteOffset,
        printParams.fileData.byteLength,
      );
      fs.writeFileSync(tempFilePath, buffer);

      const printOptions: any = {
        silent: true,
        copies: printParams.copies,
        monochrome: printParams.monochrome,
        side: printParams.duplex ? "duplexlong" : "simplex",
      };

      if (printParams.printer) {
        printOptions.printer = printParams.printer;
      }
      if (printParams.pages) {
        printOptions.pages = printParams.pages;
      }
      if (printParams.paperSize) {
        printOptions.paperSize = printParams.paperSize;
      }
      if (process.env.SUMATRAPDF_PATH && fs.existsSync(process.env.SUMATRAPDF_PATH)) {
        printOptions.sumatraPdfPath = process.env.SUMATRAPDF_PATH;
      }

      await printPdfToPrinter(tempFilePath, printOptions);

      console.log(
        "[PrintWorker Main] Print command successfully delivered to Windows spooler.",
      );
      return { success: true };
    } catch (err: any) {
      console.error("[PrintWorker Main] pdf-to-printer execution error:", err);
      return {
        success: false,
        error:
          err?.message || "Print Windows spooler tak pohnchane me masla aya",
      };
    } finally {
      // Ensure temp PDF file is cleaned up from disk
      try {
        if (fs.existsSync(tempFilePath)) {
          fs.unlinkSync(tempFilePath);
        }
      } catch (cleanupErr) {
        console.warn(
          "[PrintWorker Main] Failed to clean up temp file:",
          cleanupErr,
        );
      }
    }
  });

  // 3. app:version
  ipcMain.handle("app:version", (event) => {
    assertTrustedSender(event);
    return app.getVersion();
  });

  // 4. autostart:set
  ipcMain.handle("autostart:set", (event, enable: unknown) => {
    assertTrustedSender(event);
    const validated = validateBoolean(enable, "autostart");
    if (!validated.ok) return false;
    try {
      app.setLoginItemSettings({
        openAtLogin: validated.value,
        path: process.execPath,
      });
      return true;
    } catch {
      return false;
    }
  });

  // 5. window:flash
  ipcMain.on("window:flash", (event) => {
    if (!mainWindow || event.sender !== mainWindow.webContents) return;
    if (!mainWindow.isFocused()) {
      mainWindow.flashFrame(true);
    }
  });

  // 6. Secure store:get (allowlisted keys only)
  ipcMain.handle("store:get", (event, key: unknown) => {
    assertTrustedSender(event);
    const validatedKey = validateStoreKey(key);
    if (!validatedKey.ok) throw new Error(validatedKey.error);
    const store = readStoredData();
    const rawVal = store[validatedKey.value];
    if (rawVal === undefined || rawVal === null) return null;

    if (
      safeStorage.isEncryptionAvailable() &&
      typeof rawVal === "string" &&
      rawVal.startsWith("enc:")
    ) {
      try {
        const buffer = Buffer.from(rawVal.slice(4), "base64");
        return safeStorage.decryptString(buffer);
      } catch {
        return null;
      }
    }
    return rawVal;
  });

  // 7. Secure store:set (allowlisted keys, typed values)
  ipcMain.handle("store:set", (event, key: unknown, value: unknown) => {
    assertTrustedSender(event);
    const validatedKey = validateStoreKey(key);
    if (!validatedKey.ok) throw new Error(validatedKey.error);
    const validatedValue = validateStoreValue(validatedKey.value, value);
    if (!validatedValue.ok) throw new Error(validatedValue.error);

    const store = readStoredData();
    const canonical = validatedValue.value;

    // Pointing the counter at a different API must not carry the old
    // session over: drop stored credentials in the same write.
    if (validatedKey.value === "server_url") {
      const previous = normalizeApiServerUrl(store["server_url"]);
      if (previous !== canonical) {
        delete store["refresh_token"];
        delete store["user_role"];
      }
    }

    if (
      validatedKey.value === "refresh_token" &&
      typeof canonical === "string" &&
      safeStorage.isEncryptionAvailable()
    ) {
      const encrypted = safeStorage.encryptString(canonical);
      store[validatedKey.value] = "enc:" + encrypted.toString("base64");
    } else {
      store[validatedKey.value] = canonical;
    }
    writeStoredData(store);
    return canonical;
  });

  // 8. Secure store:delete
  ipcMain.handle("store:delete", (event, key: unknown) => {
    assertTrustedSender(event);
    const validatedKey = validateStoreKey(key);
    if (!validatedKey.ok) throw new Error(validatedKey.error);
    const store = readStoredData();
    delete store[validatedKey.value];
    writeStoredData(store);
  });

  // 9. server:status
  ipcMain.handle("server:status", (event) => {
    assertTrustedSender(event);
    return {
      ...serverManager.getStatus(),
      mode: getServerMode(),
      configuredServerUrl: getConfiguredServerUrl(),
    };
  });

  // 10. app:openExternal (https only)
  ipcMain.handle("app:openExternal", async (event, url: unknown) => {
    assertTrustedSender(event);
    const validated = validateExternalUrl(url);
    if (!validated.ok) throw new Error(validated.error);
    await shell.openExternal(validated.value);
  });

  // 11. api:fetch (main-process fetch, pinned to the configured API origin)
  ipcMain.handle("api:fetch", async (event, payload: unknown) => {
    assertTrustedSender(event);
    const validated = validateApiFetchRequest(
      payload,
      getConfiguredServerUrl(),
    );
    if (!validated.ok) {
      return {
        status: 0,
        ok: false,
        headers: {},
        data: null,
        text: validated.error,
        error: validated.error,
        code: "IPC_VALIDATION_ERROR",
      };
    }
    const { url, method, headers, body, responseType } = validated.value;

    const timeoutMs = responseType === "binary" ? 120_000 : 30_000;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const res = await net.fetch(url, {
        method,
        headers,
        body,
        // Never follow a redirect to another origin with the
        // Authorization header attached.
        redirect: "error",
        signal: controller.signal,
      });

      const maxBytes =
        responseType === "binary"
          ? MAX_BINARY_RESPONSE_BYTES
          : MAX_JSON_RESPONSE_BYTES;
      const buffer = Buffer.from(await res.arrayBuffer());
      if (buffer.byteLength > maxBytes) {
        return {
          status: 0,
          ok: false,
          headers: {},
          data: null,
          text: "API response exceeded the maximum allowed size.",
          error: "API response exceeded the maximum allowed size.",
          code: "RESPONSE_TOO_LARGE",
        };
      }

      const responseHeaders = Object.fromEntries(res.headers.entries());
      if (responseType === "binary") {
        return {
          status: res.status,
          ok: res.ok,
          headers: responseHeaders,
          data: null,
          text: "",
          base64: buffer.toString("base64"),
          contentType: responseHeaders["content-type"] || "application/octet-stream",
        };
      }

      const text = buffer.toString("utf-8");
      let data: any = null;
      if (responseType === "json") {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }
      return {
        status: res.status,
        ok: res.ok,
        headers: responseHeaders,
        data,
        text,
      };
    } catch (err: any) {
      console.error("[Main net.fetch error]:", err);
      const message =
        err?.name === "AbortError"
          ? "API request timed out."
          : err?.message || "Network request failed";
      return {
        status: 0,
        ok: false,
        headers: {},
        data: null,
        text: message,
        error: message,
      };
    } finally {
      clearTimeout(timer);
    }
  });

  // 12. server:restart (local fallback only; hosted mode has no local server)
  ipcMain.handle("server:restart", async (event) => {
    assertTrustedSender(event);
    if (getServerMode() !== "local-fallback") {
      return {
        ...serverManager.getStatus(),
        mode: getServerMode(),
        configuredServerUrl: getConfiguredServerUrl(),
        error:
          "Embedded server sirf local fallback mode me chalta hai. Hosted API mode me server restart ki zaroorat nahi.",
      };
    }
    serverManager.stop();
    const status = await serverManager.start();
    return {
      ...status,
      mode: getServerMode(),
      configuredServerUrl: getConfiguredServerUrl(),
    };
  });
}

app.on("before-quit", () => {
  isQuitting = true;
  serverManager.stop();
});
