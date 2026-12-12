import { describe, it, expect, vi, beforeEach } from "vitest";

const ioMock = vi.fn();
const ensureFreshAccessTokenMock = vi.fn();

vi.mock("socket.io-client", () => ({
  io: (...args: any[]) => ioMock(...args),
}));

vi.mock("../src/renderer/lib/api", () => ({
  ensureFreshAccessToken: (...args: any[]) =>
    ensureFreshAccessTokenMock(...args),
  getServerUrl: () => "https://api.example.pk/api/v1",
  onServerUrlChange: () => () => {},
}));

import { adminSocket } from "../src/renderer/lib/socket";

function fakeSocket() {
  return {
    on: vi.fn(),
    disconnect: vi.fn(),
    connected: false,
  };
}

describe("adminSocket auth", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    adminSocket.disconnect();
    (window as any).electronAPI = { apiFetch: vi.fn() };
  });

  it("refreshes the token via the auth callback before connecting", async () => {
    const socket = fakeSocket();
    ioMock.mockReturnValue(socket);
    ensureFreshAccessTokenMock.mockResolvedValue("fresh-token");

    adminSocket.connect();

    expect(ioMock).toHaveBeenCalledWith(
      "https://api.example.pk/admin",
      expect.objectContaining({ transports: ["websocket"] }),
    );
    const options = ioMock.mock.calls[0][1];
    const callback = vi.fn();
    options.auth(callback);
    await vi.waitFor(() =>
      expect(callback).toHaveBeenCalledWith({ token: "fresh-token" }),
    );
    expect(ensureFreshAccessTokenMock).toHaveBeenCalled();
  });

  it("stops and reports auth failure instead of looping on a stale token", async () => {
    const socket = fakeSocket();
    ioMock.mockReturnValue(socket);
    ensureFreshAccessTokenMock.mockResolvedValue(null);
    const onAuthFailure = vi.fn();
    const unsubscribe = adminSocket.onAuthFailure(onAuthFailure);

    adminSocket.connect();
    const options = ioMock.mock.calls[0][1];
    const callback = vi.fn();
    options.auth(callback);

    await vi.waitFor(() => expect(onAuthFailure).toHaveBeenCalled());
    expect(callback).not.toHaveBeenCalled();
    expect(socket.disconnect).toHaveBeenCalled();
    unsubscribe();
  });
});
