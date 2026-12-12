import { contextBridge, ipcRenderer } from "electron";
import type { PaperSizeValue, StoreKey } from "../shared/validation";

export interface PrintParams {
  fileData: ArrayBuffer | Uint8Array;
  copies: number;
  pages?: string;
  duplex: boolean;
  monochrome: boolean;
  paperSize?: PaperSizeValue;
  printer?: string;
}

export interface ApiFetchOptions {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  responseType?: "json" | "text" | "binary";
}

export interface FetchResponse {
  status: number;
  ok: boolean;
  headers: Record<string, string>;
  data: any;
  text: string;
  /** Present when responseType is "binary": base64-encoded response body. */
  base64?: string;
  contentType?: string;
  error?: string;
  code?: string;
}

export interface ServerStatus {
  isRunning: boolean;
  isEmbedded: boolean;
  port: number;
  tunnelUrl: string | null;
  mode?: "hosted" | "local-fallback" | "unconfigured";
  configuredServerUrl?: string | null;
  error?: string;
}

export interface ElectronAPI {
  getPrinters: () => Promise<string[]>;
  printPdf: (
    params: PrintParams,
  ) => Promise<{ success: boolean; error?: string }>;
  getVersion: () => Promise<string>;
  setAutostart: (enable: boolean) => Promise<boolean>;
  flashWindow: () => void;
  getStore: (key: StoreKey) => Promise<any>;
  setStore: (key: StoreKey, value: string | boolean) => Promise<any>;
  deleteStore: (key: StoreKey) => Promise<void>;
  getServerStatus: () => Promise<ServerStatus>;
  restartServer: () => Promise<ServerStatus>;
  apiFetch: (url: string, options?: ApiFetchOptions) => Promise<FetchResponse>;
  openExternal: (url: string) => Promise<void>;
}

const electronAPI: ElectronAPI = {
  getPrinters: () => ipcRenderer.invoke("printers:list"),
  printPdf: (params: PrintParams) => ipcRenderer.invoke("print:pdf", params),
  getVersion: () => ipcRenderer.invoke("app:version"),
  setAutostart: (enable: boolean) =>
    ipcRenderer.invoke("autostart:set", enable),
  flashWindow: () => ipcRenderer.send("window:flash"),
  getStore: (key: StoreKey) => ipcRenderer.invoke("store:get", key),
  setStore: (key: StoreKey, value: string | boolean) =>
    ipcRenderer.invoke("store:set", key, value),
  deleteStore: (key: StoreKey) => ipcRenderer.invoke("store:delete", key),
  getServerStatus: () => ipcRenderer.invoke("server:status"),
  restartServer: () => ipcRenderer.invoke("server:restart"),
  apiFetch: (url: string, options?: ApiFetchOptions) =>
    ipcRenderer.invoke("api:fetch", { url, options }),
  openExternal: (url: string) => ipcRenderer.invoke("app:openExternal", url),
};

contextBridge.exposeInMainWorld("electronAPI", electronAPI);
