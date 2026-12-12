import React, { useState, useEffect, useCallback } from "react";
import {
  adminApi,
  checkServerConnection,
  getServerUrl,
  isServerUrlConfigured,
  ServerConnectionStatus,
} from "../lib/api";
import { AdminUser } from "../types";
import {
  isLoopbackApiUrl,
  normalizeApiServerUrl,
} from "../../shared/validation";
import {
  LogIn,
  Server,
  AlertCircle,
  RefreshCw,
  CheckCircle2,
  MonitorSmartphone,
} from "lucide-react";

interface Props {
  onLoginSuccess: (user: AdminUser) => void;
}

export const LoginScreen: React.FC<Props> = ({ onLoginSuccess }) => {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // First run: no URL is prefilled as if it were production. The operator
  // enters the hosted API URL, or explicitly picks the local fallback.
  const [serverUrl, setServerUrlInput] = useState(() =>
    isServerUrlConfigured() ? getServerUrl() : "",
  );
  const [isLoading, setIsLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [connection, setConnection] = useState<ServerConnectionStatus | null>(
    null,
  );
  const [isChecking, setIsChecking] = useState(false);
  const [embeddedStatus, setEmbeddedStatus] = useState<{
    isRunning: boolean;
    isEmbedded: boolean;
    port: number;
    mode?: string;
    error?: string;
  } | null>(null);
  const [isRestartingServer, setIsRestartingServer] = useState(false);

  const normalizedUrl = normalizeApiServerUrl(serverUrl);
  const usingLocalFallback = normalizedUrl
    ? isLoopbackApiUrl(normalizedUrl)
    : false;

  const refreshEmbeddedStatus = useCallback(() => {
    if ((window as any).electronAPI?.getServerStatus) {
      (window as any).electronAPI
        .getServerStatus()
        .then(setEmbeddedStatus)
        .catch(() => {});
    }
  }, []);

  useEffect(() => {
    refreshEmbeddedStatus();
    const interval = setInterval(refreshEmbeddedStatus, 3000);
    return () => clearInterval(interval);
  }, [refreshEmbeddedStatus]);

  // Honest connection status for the already-configured server on mount.
  useEffect(() => {
    if (isServerUrlConfigured()) {
      setIsChecking(true);
      checkServerConnection()
        .then(setConnection)
        .finally(() => setIsChecking(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleCheckConnection = async () => {
    setErrorMsg(null);
    if (!normalizedUrl) {
      setConnection({
        state: "invalid-url",
        message:
          "Server URL durust nahi hai. Hosted API ke liye https:// wala address likhein, ya neeche se local fallback chunein.",
      });
      return;
    }
    setIsChecking(true);
    try {
      const status = await checkServerConnection(normalizedUrl);
      setConnection(status);
      setServerUrlInput(status.serverUrl || normalizedUrl);
      refreshEmbeddedStatus();
    } finally {
      setIsChecking(false);
    }
  };

  const handleUseLocalFallback = async () => {
    const localUrl = "http://localhost:3001";
    setServerUrlInput(localUrl);
    setErrorMsg(null);
    setIsChecking(true);
    try {
      const status = await checkServerConnection(localUrl);
      setConnection(status);
      setServerUrlInput(status.serverUrl || localUrl);
      // The embedded server only starts in local-fallback mode; ask the
      // main process to (re)start it if it is not already running.
      if ((window as any).electronAPI?.restartServer) {
        const res = await (window as any).electronAPI.restartServer();
        setEmbeddedStatus(res);
        if (res?.isRunning) {
          setConnection(await checkServerConnection());
        }
      }
    } finally {
      setIsChecking(false);
    }
  };

  const handleRestartServer = async () => {
    if (!(window as any).electronAPI?.restartServer) return;
    setIsRestartingServer(true);
    setErrorMsg(null);
    try {
      const res = await (window as any).electronAPI.restartServer();
      setEmbeddedStatus(res);
      if (res?.isRunning) {
        setConnection(await checkServerConnection());
      }
    } catch (err: any) {
      setErrorMsg(`Local server restart na ho saka: ${err?.message || err}`);
    } finally {
      setIsRestartingServer(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);

    if (!normalizedUrl) {
      setErrorMsg(
        "Pehle hosted API ka https:// wala Server URL likhein, ya local fallback chunein.",
      );
      return;
    }

    setIsLoading(true);
    try {
      const res = await adminApi.login(email.trim(), password, normalizedUrl);
      onLoginSuccess(res.user);
    } catch (err: any) {
      if (err?.code === "UNAUTHORIZED") {
        setErrorMsg("Email ya password ghalat hai.");
      } else if (err?.code === "ACCOUNT_LOCKED") {
        setErrorMsg(
          "5 ghalat koshishon ki wajah se account 15 minute ke liye lock ho gaya hai.",
        );
      } else if (
        err?.code === "CONNECTION_REFUSED" ||
        err?.message === "Failed to fetch"
      ) {
        setErrorMsg(
          usingLocalFallback
            ? "Local fallback server se rabta nahi ho saka. Embedded server ki halat neeche dekhein, ya hosted API URL istemal karein."
            : "Hosted API se rabta nahi ho saka. Server URL aur internet connection check karein.",
        );
      } else {
        setErrorMsg(
          err?.message || "Login na ho saka. Server connection check karein.",
        );
      }
    } finally {
      setIsLoading(false);
    }
  };

  const connectionStyles: Record<string, string> = {
    ok: "bg-emerald-50 border-emerald-200 text-emerald-700",
    degraded: "bg-amber-50 border-amber-200 text-amber-700",
    unreachable: "bg-red-50 border-red-200 text-red-700",
    "invalid-url": "bg-red-50 border-red-200 text-red-700",
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-slate-100 via-blue-50/40 to-slate-100 flex items-center justify-center p-4 select-none">
      <div className="w-full max-w-md bg-white rounded-3xl shadow-xl border border-slate-200 overflow-hidden">
        {/* Top Header */}
        <div className="bg-primary p-8 text-center text-white relative overflow-hidden">
          <div className="px-5 py-2 rounded-2xl bg-white/20 backdrop-blur-md flex items-center justify-center font-black text-3xl mx-auto mb-3 shadow-inner inline-flex">
            چھپائی
          </div>
          <h1 className="text-2xl font-black tracking-tight">
            Chhapai Counter
          </h1>
          <p className="text-xs text-blue-100 font-medium mt-1">
            Dukan Operator & Owner Login
          </p>
        </div>

        {/* Login Form */}
        <form onSubmit={handleSubmit} className="p-8 space-y-5">
          {errorMsg && (
            <div className="bg-red-50 border border-red-200 rounded-xl p-3 flex items-start gap-2.5 text-xs text-red-700 font-semibold animate-shake">
              <AlertCircle className="w-4 h-4 flex-shrink-0 text-red-500 mt-0.5" />
              <span>{errorMsg}</span>
            </div>
          )}

          {/* Hosted API URL: the production configuration, up front. */}
          <div>
            <label
              htmlFor="server-url"
              className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5"
            >
              Hosted API Server URL
            </label>
            <div className="flex gap-2">
              <input
                id="server-url"
                type="text"
                inputMode="url"
                autoComplete="url"
                value={serverUrl}
                onChange={(e) => {
                  setServerUrlInput(e.target.value);
                  setConnection(null);
                }}
                placeholder="https://api.apki-dukan.pk"
                className="flex-1 min-w-0 px-3 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-mono text-slate-900 focus:bg-white focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
              />
              <button
                type="button"
                onClick={handleCheckConnection}
                disabled={isChecking}
                className="px-3 py-2.5 rounded-xl text-xs font-bold text-primary border border-primary/30 hover:bg-primary/5 transition-colors flex items-center gap-1.5 disabled:opacity-60"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 ${isChecking ? "animate-spin" : ""}`}
                />
                <span>Check</span>
              </button>
            </div>
            <p className="text-[11px] text-slate-500 mt-1.5">
              Production me hosted API ka https address likhein. URL badalne
              par purana login session khatam ho jayega.
            </p>

            {(isChecking || connection) && (
              <div
                className={`mt-2.5 rounded-xl border p-2.5 flex items-start gap-2 text-[11px] font-semibold ${
                  connection
                    ? connectionStyles[connection.state]
                    : "bg-slate-50 border-slate-200 text-slate-600"
                }`}
              >
                {connection?.state === "ok" ? (
                  <CheckCircle2 className="w-4 h-4 flex-shrink-0" />
                ) : (
                  <Server className="w-4 h-4 flex-shrink-0" />
                )}
                <span>
                  {isChecking
                    ? "Server se rabta check ho raha hai..."
                    : connection?.message}
                </span>
              </div>
            )}
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
              Email Address
            </label>
            <input
              type="email"
              required
              autoFocus
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="admin@chhapai.pk"
              className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-medium text-slate-900 focus:bg-white focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
            />
          </div>

          <div>
            <label className="block text-xs font-bold text-slate-700 uppercase tracking-wider mb-1.5">
              Password
            </label>
            <input
              type="password"
              required
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="••••••••••••"
              className="w-full px-4 py-2.5 bg-slate-50 border border-slate-200 rounded-xl text-sm font-medium text-slate-900 focus:bg-white focus:outline-none focus:border-primary focus:ring-2 focus:ring-primary/20 transition-all"
            />
          </div>

          {/* Local fallback: explicit, honestly labelled, single-PC only. */}
          <div className="rounded-xl border border-dashed border-slate-300 bg-slate-50 p-3">
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-[11px] font-semibold text-slate-600">
                <MonitorSmartphone className="w-4 h-4 text-slate-400" />
                <span>
                  Local fallback (sirf isi PC ke liye, production nahi)
                </span>
              </div>
              <button
                type="button"
                onClick={handleUseLocalFallback}
                disabled={isChecking}
                className="text-primary hover:underline font-bold text-[11px] disabled:opacity-60"
              >
                Istemal karein
              </button>
            </div>
            {usingLocalFallback && (
              <div className="mt-2 flex items-center justify-between text-[11px] text-slate-600">
                <span className="flex items-center gap-2">
                  <span
                    className={`w-2 h-2 rounded-full ${
                      embeddedStatus?.isRunning
                        ? "bg-emerald-500"
                        : "bg-amber-500 animate-pulse"
                    }`}
                  />
                  <span>
                    {embeddedStatus?.isRunning
                      ? `Embedded local server chal raha hai (port ${embeddedStatus.port})`
                      : embeddedStatus?.error
                        ? `Embedded server band hai: ${embeddedStatus.error.slice(0, 80)}`
                        : "Embedded local server band hai ya shuru ho raha hai..."}
                  </span>
                </span>
                {!embeddedStatus?.isRunning &&
                  (window as any).electronAPI?.restartServer && (
                    <button
                      type="button"
                      onClick={handleRestartServer}
                      disabled={isRestartingServer}
                      className="text-primary hover:underline font-bold text-[10px] flex items-center gap-1"
                    >
                      <RefreshCw
                        className={`w-3 h-3 ${isRestartingServer ? "animate-spin" : ""}`}
                      />
                      <span>Restart</span>
                    </button>
                  )}
              </div>
            )}
          </div>

          {/* Submit Button */}
          <button
            type="submit"
            disabled={isLoading}
            className="w-full py-3 px-4 rounded-xl font-bold text-white bg-primary hover:bg-primary-hover active:scale-[0.99] shadow-md hover:shadow-lg transition-all flex items-center justify-center gap-2"
          >
            {isLoading ? (
              <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
            ) : (
              <>
                <LogIn className="w-5 h-5" />
                <span>Login Karein</span>
              </>
            )}
          </button>

          <p className="text-[11px] text-center text-slate-400 font-medium">
            Chhapai Free &amp; Open Source • Created by{" "}
            <a
              href="https://abdulhayykhan.dev"
              target="_blank"
              rel="noreferrer"
              className="text-slate-600 hover:text-blue-600 underline font-semibold transition-colors"
            >
              Abdul Hayy Khan
            </a>
          </p>
        </form>
      </div>
    </div>
  );
};
