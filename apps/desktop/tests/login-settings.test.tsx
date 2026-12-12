import { describe, it, expect, vi, beforeEach } from "vitest";
import { render, screen, fireEvent, waitFor } from "@testing-library/react";
import { Shop, PrintJobDto } from "../src/renderer/types";
import {
  JobStatus,
  PaymentStatus,
  ColorMode,
  Sides,
  PaperSize,
} from "@chhapai/shared";

const adminApiMock = vi.hoisted(() => ({
  login: vi.fn(),
  updateSettings: vi.fn(),
  changePassword: vi.fn(),
  getQrCode: vi.fn(),
  getFileBlob: vi.fn(),
}));
const checkServerConnectionMock = vi.hoisted(() => vi.fn());
const storageMock = vi.hoisted(() => ({
  get: vi.fn(async () => null),
  set: vi.fn(async () => {}),
  delete: vi.fn(async () => {}),
}));

vi.mock("../src/renderer/lib/api", () => ({
  adminApi: adminApiMock,
  checkServerConnection: checkServerConnectionMock,
  getServerUrl: () => "http://localhost:3001/api/v1",
  isServerUrlConfigured: () => false,
}));

vi.mock("../src/renderer/lib/storage", () => ({
  storage: storageMock,
}));

import { LoginScreen } from "../src/renderer/components/LoginScreen";
import { SettingsModal } from "../src/renderer/components/SettingsModal";
import { RejectModal } from "../src/renderer/components/RejectModal";

const mockShop: Shop = {
  id: "shop-1",
  slug: "default",
  name: "Chhapai Alpha Print",
  isOpen: true,
  autoPrint: true,
  rateBwSingle: 5,
  rateBwDouble: 4,
  rateColorSingle: 30,
  rateColorDouble: 25,
  paperSizeMultiplierA3: 2,
  paperSizeMultiplierLegal: 1.5,
  maxFileMb: 25,
  maxPages: 200,
  retentionMinutes: 60,
  pendingExpiryHours: 24,
};

describe("LoginScreen first-run API configuration", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete (window as any).electronAPI;
  });

  it("shows the hosted API URL field up front and labels the local fallback", () => {
    render(<LoginScreen onLoginSuccess={vi.fn()} />);

    expect(screen.getByLabelText(/Hosted API Server URL/i)).toBeInTheDocument();
    expect(
      screen.getByPlaceholderText("https://api.apki-dukan.pk"),
    ).toBeInTheDocument();
    expect(
      screen.getByText(/Local fallback \(sirf isi PC ke liye, production nahi\)/i),
    ).toBeInTheDocument();
    // No prefilled localhost URL pretending to be the production server.
    expect(
      (screen.getByLabelText(/Hosted API Server URL/i) as HTMLInputElement)
        .value,
    ).toBe("");
  });

  it("checks the connection and shows the honest status", async () => {
    checkServerConnectionMock.mockResolvedValue({
      state: "ok",
      message: "Hosted API se rabta ho gaya hai.",
      serverUrl: "https://api.example.pk/api/v1",
    });
    render(<LoginScreen onLoginSuccess={vi.fn()} />);

    fireEvent.change(screen.getByLabelText(/Hosted API Server URL/i), {
      target: { value: "api.example.pk" },
    });
    fireEvent.click(screen.getByText("Check"));

    await waitFor(() =>
      expect(screen.getByText(/Hosted API se rabta ho gaya hai/i)).toBeInTheDocument(),
    );
    expect(checkServerConnectionMock).toHaveBeenCalledWith(
      "https://api.example.pk/api/v1",
    );
  });

  it("refuses to log in without a valid server URL", async () => {
    render(<LoginScreen onLoginSuccess={vi.fn()} />);

    fireEvent.change(screen.getByPlaceholderText("admin@chhapai.pk"), {
      target: { value: "owner@example.pk" },
    });
    fireEvent.change(screen.getByPlaceholderText("••••••••••••"), {
      target: { value: "password-123" },
    });
    fireEvent.click(screen.getByText("Login Karein"));

    await waitFor(() =>
      expect(
        screen.getByText(/Pehle hosted API ka https/i),
      ).toBeInTheDocument(),
    );
    expect(adminApiMock.login).not.toHaveBeenCalled();
  });
});

describe("SettingsModal paper-size multipliers", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete (window as any).electronAPI;
    adminApiMock.updateSettings.mockImplementation(async (body: any) => ({
      ...mockShop,
      ...body,
    }));
  });

  it("owner can edit and save A3/Legal multipliers as numbers", async () => {
    const onSave = vi.fn();
    render(
      <SettingsModal
        shop={mockShop}
        currentUserRole="OWNER"
        onClose={vi.fn()}
        onSave={onSave}
      />,
    );

    const a3 = screen.getByLabelText(/A3 Paper Multiplier/i) as HTMLInputElement;
    const legal = screen.getByLabelText(
      /Legal Paper Multiplier/i,
    ) as HTMLInputElement;
    expect(a3.disabled).toBe(false);
    expect(a3.value).toBe("2");
    expect(legal.value).toBe("1.5");

    fireEvent.change(a3, { target: { value: "2.5" } });
    fireEvent.click(screen.getByText(/Mehfooz Karein/i));

    await waitFor(() =>
      expect(adminApiMock.updateSettings).toHaveBeenCalledWith(
        expect.objectContaining({
          paperSizeMultiplierA3: 2.5,
          paperSizeMultiplierLegal: 1.5,
        }),
      ),
    );
  });

  it("staff sees multipliers disabled and they are omitted from the payload", async () => {
    render(
      <SettingsModal
        shop={mockShop}
        currentUserRole="STAFF"
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    const a3 = screen.getByLabelText(/A3 Paper Multiplier/i) as HTMLInputElement;
    expect(a3.disabled).toBe(true);
    expect(
      screen.getByText(/sirf owner tabdeel kar sakta hai/i),
    ).toBeInTheDocument();

    fireEvent.click(screen.getByText(/Mehfooz Karein/i));
    await waitFor(() =>
      expect(adminApiMock.updateSettings).toHaveBeenCalled(),
    );
    const payload = adminApiMock.updateSettings.mock.calls[0][0];
    expect(payload).not.toHaveProperty("paperSizeMultiplierA3");
    expect(payload).not.toHaveProperty("paperSizeMultiplierLegal");
  });
});

describe("SettingsModal change password", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete (window as any).electronAPI;
    vi.stubGlobal("alert", vi.fn());
  });

  it("validates input, changes password and triggers logout callback", async () => {
    adminApiMock.changePassword.mockResolvedValue(undefined);
    const onPasswordChanged = vi.fn();
    render(
      <SettingsModal
        shop={mockShop}
        currentUserRole="OWNER"
        onPasswordChanged={onPasswordChanged}
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText(/Maujooda Password/i), {
      target: { value: "old-password" },
    });
    fireEvent.change(screen.getByLabelText(/Naya Password \(kam az kam/i), {
      target: { value: "new-password-1" },
    });
    fireEvent.change(screen.getByLabelText(/Naya Password Dobara/i), {
      target: { value: "new-password-1" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Password Tabdeel Karein" }),
    );

    await waitFor(() =>
      expect(adminApiMock.changePassword).toHaveBeenCalledWith(
        "old-password",
        "new-password-1",
      ),
    );
    await waitFor(() => expect(onPasswordChanged).toHaveBeenCalled());
  });

  it("rejects a short or mismatched new password without calling the API", async () => {
    render(
      <SettingsModal
        shop={mockShop}
        currentUserRole="OWNER"
        onClose={vi.fn()}
        onSave={vi.fn()}
      />,
    );

    fireEvent.change(screen.getByLabelText(/Maujooda Password/i), {
      target: { value: "old-password" },
    });
    fireEvent.change(screen.getByLabelText(/Naya Password \(kam az kam/i), {
      target: { value: "short" },
    });
    fireEvent.change(screen.getByLabelText(/Naya Password Dobara/i), {
      target: { value: "short" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Password Tabdeel Karein" }),
    );

    await waitFor(() =>
      expect(screen.getByText(/Naya password kam az kam 10 characters ka hona chahiye/i)).toBeInTheDocument(),
    );
    expect(adminApiMock.changePassword).not.toHaveBeenCalled();
  });
});

describe("token label display", () => {
  it("shows a single hash for API labels that already include it", () => {
    const job: PrintJobDto = {
      id: "job-1",
      shopId: "shop-1",
      tokenLabel: "#101",
      tokenSeq: 101,
      publicToken: "tok",
      status: JobStatus.PENDING_APPROVAL,
      customerName: "Zubair Shah",
      uploadId: "upload-1",
      copies: 1,
      colorMode: ColorMode.BW,
      sides: Sides.SINGLE,
      paperSize: PaperSize.A4,
      pagesPerCopy: 1,
      printedPages: 1,
      unitRate: 5,
      calculatedAmount: 5,
      finalAmount: 5,
      paymentStatus: PaymentStatus.UNPAID,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    render(<RejectModal job={job} onClose={vi.fn()} onConfirm={vi.fn()} />);
    expect(screen.getByText("#101")).toBeInTheDocument();
    expect(screen.queryByText("##101")).not.toBeInTheDocument();
  });
});
