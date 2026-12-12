import { io, Socket } from "socket.io-client";
import {
  ensureFreshAccessToken,
  getServerUrl,
  onServerUrlChange,
} from "./api";
import { PrintJobDto } from "../types";

let socket: Socket | null = null;
let reconnectHandlers: Array<() => void> = [];
let connectionStatusHandlers: Array<(connected: boolean) => void> = [];
let authFailureHandlers: Array<() => void> = [];
let jobCreatedHandlers: Array<(job: PrintJobDto) => void> = [];
let jobUpdatedHandlers: Array<(job: PrintJobDto) => void> = [];
let jobApprovedHandlers: Array<(job: PrintJobDto) => void> = [];

// Pointing the counter at a different API invalidates the socket too.
onServerUrlChange(() => {
  adminSocket.disconnect();
});

export const adminSocket = {
  connect(): Socket | null {
    if (socket) {
      socket.disconnect();
      socket = null;
    }

    const apiUrl = new URL(getServerUrl());
    const prefix = apiUrl.pathname.replace(/\/api\/v1\/?$/, "");
    const serverUrl = `${apiUrl.origin}${prefix}`;
    const inElectron =
      typeof window !== "undefined" && !!(window as any).electronAPI;

    socket = io(`${serverUrl}/admin`, {
      // Socket.IO invokes this before every connection attempt, including
      // automatic reconnects, so the access token is refreshed first when
      // it is expired or about to expire. If the session cannot be
      // refreshed, stop instead of looping forever on a stale token.
      auth: (callback: (data: { token: string }) => void) => {
        void ensureFreshAccessToken().then((token) => {
          if (!token) {
            connectionStatusHandlers.forEach((h) => h(false));
            authFailureHandlers.forEach((h) => h());
            adminSocket.disconnect();
            return;
          }
          callback({ token });
        });
      },
      // In Electron the renderer origin is file://, so polling XHR would
      // be blocked by CORS with webSecurity on. Websocket handshakes are
      // not CORS-checked by the browser and the main process strips the
      // "Origin: null" header for the configured API origin.
      transports: inElectron ? ["websocket"] : ["websocket", "polling"],
      // Reverse-proxy deployments serve Socket.IO under the same prefix.
      ...(prefix ? { path: `${prefix}/socket.io/` } : {}),
      reconnectionAttempts: Infinity,
      reconnectionDelay: 1000,
      reconnectionDelayMax: 5000,
    });

    socket.on("connect", () => {
      connectionStatusHandlers.forEach((h) => h(true));
      reconnectHandlers.forEach((h) => h());
    });

    socket.on("disconnect", () => {
      connectionStatusHandlers.forEach((h) => h(false));
    });

    socket.on("connect_error", () => {
      connectionStatusHandlers.forEach((h) => h(false));
    });

    socket.on("job:created", (job: PrintJobDto) => {
      jobCreatedHandlers.forEach((h) => h(job));
    });

    socket.on("job:updated", (job: PrintJobDto) => {
      jobUpdatedHandlers.forEach((h) => h(job));
    });

    socket.on("job:approved", (job: PrintJobDto) => {
      jobApprovedHandlers.forEach((h) => h(job));
    });

    return socket;
  },

  disconnect() {
    if (socket) {
      socket.disconnect();
      socket = null;
    }
  },

  isConnected(): boolean {
    return !!socket?.connected;
  },

  onConnectionChange(handler: (connected: boolean) => void) {
    connectionStatusHandlers.push(handler);
    return () => {
      connectionStatusHandlers = connectionStatusHandlers.filter(
        (h) => h !== handler,
      );
    };
  },

  onAuthFailure(handler: () => void) {
    authFailureHandlers.push(handler);
    return () => {
      authFailureHandlers = authFailureHandlers.filter((h) => h !== handler);
    };
  },

  onReconnect(handler: () => void) {
    reconnectHandlers.push(handler);
    return () => {
      reconnectHandlers = reconnectHandlers.filter((h) => h !== handler);
    };
  },

  onJobCreated(handler: (job: PrintJobDto) => void) {
    jobCreatedHandlers.push(handler);
    return () => {
      jobCreatedHandlers = jobCreatedHandlers.filter((h) => h !== handler);
    };
  },

  onJobUpdated(handler: (job: PrintJobDto) => void) {
    jobUpdatedHandlers.push(handler);
    return () => {
      jobUpdatedHandlers = jobUpdatedHandlers.filter((h) => h !== handler);
    };
  },

  onJobApproved(handler: (job: PrintJobDto) => void) {
    jobApprovedHandlers.push(handler);
    return () => {
      jobApprovedHandlers = jobApprovedHandlers.filter((h) => h !== handler);
    };
  },
};
