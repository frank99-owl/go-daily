import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { usePathname } from "next/navigation";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ClientInit } from "@/components/ClientInit";
import { useCurrentUser } from "@/lib/auth/auth";
import { registerDevice } from "@/lib/auth/deviceRegistry";
import { initGlobalErrorHandlers } from "@/lib/errorReporting";
import { LocaleProvider } from "@/lib/i18n/i18n";
import { createSyncStorage, flushSyncQueue } from "@/lib/storage/syncStorage";

vi.mock("next/navigation", () => ({ usePathname: vi.fn() }));
const signOutMock = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { signOut: signOutMock } }),
}));
vi.mock("@/lib/auth/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/auth")>()),
  useCurrentUser: vi.fn(),
}));

vi.mock("@/lib/auth/deviceRegistry", () => ({
  registerDevice: vi.fn(),
}));

vi.mock("@/lib/errorReporting", () => ({
  initGlobalErrorHandlers: vi.fn(),
}));

const sync = vi.fn(async () => ({ pushed: 0, pulled: 0 }));

vi.mock("@/lib/storage/syncStorage", () => ({
  createSyncStorage: vi.fn(() => ({ sync })),
  flushSyncQueue: vi.fn(async () => 0),
}));

describe("ClientInit", () => {
  let originalServiceWorker: ServiceWorkerContainer | undefined;

  function clientInit() {
    return (
      <LocaleProvider initialLocale="zh">
        <ClientInit />
      </LocaleProvider>
    );
  }

  function renderClientInit() {
    return render(clientInit());
  }

  function signedIn(id = "user-1") {
    vi.mocked(useCurrentUser).mockReturnValue({
      user: { id } as ReturnType<typeof useCurrentUser>["user"],
      loading: false,
      error: null,
    });
  }

  const blocked = {
    access: "block-free-device-limit" as const,
    deviceId: "new-device",
    existingDeviceCount: 3,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    sync.mockResolvedValue({ pushed: 0, pulled: 0 });
    vi.mocked(flushSyncQueue).mockResolvedValue(0);
    vi.mocked(registerDevice).mockResolvedValue({
      access: "allow-existing",
      deviceId: "device-1",
      existingDeviceCount: 1,
    });
    vi.mocked(usePathname).mockReturnValue("/zh/today");
    signOutMock.mockReset().mockResolvedValue({ error: null });
    vi.mocked(useCurrentUser).mockReturnValue({ user: null, loading: false, error: null });
    originalServiceWorker = navigator.serviceWorker;
  });

  afterEach(() => {
    Object.defineProperty(navigator, "serviceWorker", {
      value: originalServiceWorker,
      configurable: true,
    });
  });

  it("initializes global client handlers", () => {
    renderClientInit();

    expect(initGlobalErrorHandlers).toHaveBeenCalledTimes(1);
  });

  it("runs one initial sync for a logged-in user", async () => {
    vi.mocked(useCurrentUser).mockReturnValue({
      user: { id: "user-1" } as ReturnType<typeof useCurrentUser>["user"],
      loading: false,
      error: null,
    });

    renderClientInit();

    await waitFor(() => {
      expect(registerDevice).toHaveBeenCalledTimes(1);
      expect(createSyncStorage).toHaveBeenCalledWith("user-1");
      expect(sync).toHaveBeenCalledTimes(1);
    });
  });

  it("flushes the sync queue when a logged-in browser comes back online", async () => {
    vi.mocked(useCurrentUser).mockReturnValue({
      user: { id: "user-1" } as ReturnType<typeof useCurrentUser>["user"],
      loading: false,
      error: null,
    });

    renderClientInit();
    window.dispatchEvent(new Event("online"));

    await waitFor(() => {
      expect(flushSyncQueue).toHaveBeenCalledWith("user-1");
    });
  });

  it("asks the service worker to fan out online flushes to other windows", async () => {
    const postMessage = vi.fn();
    Object.defineProperty(navigator, "serviceWorker", {
      value: {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        controller: { postMessage },
      },
      configurable: true,
    });
    vi.mocked(useCurrentUser).mockReturnValue({
      user: { id: "user-1" } as ReturnType<typeof useCurrentUser>["user"],
      loading: false,
      error: null,
    });

    renderClientInit();
    window.dispatchEvent(new Event("online"));

    await waitFor(() => {
      expect(postMessage).toHaveBeenCalledWith({ type: "go-daily.client-online" });
    });
  });

  it("flushes when the service worker broadcasts a sync message", async () => {
    let messageHandler: ((event: MessageEvent) => void) | undefined;
    Object.defineProperty(navigator, "serviceWorker", {
      value: {
        addEventListener: vi.fn((type: string, handler: (event: MessageEvent) => void) => {
          if (type === "message") messageHandler = handler;
        }),
        removeEventListener: vi.fn(),
        controller: null,
      },
      configurable: true,
    });
    vi.mocked(useCurrentUser).mockReturnValue({
      user: { id: "user-1" } as ReturnType<typeof useCurrentUser>["user"],
      loading: false,
      error: null,
    });

    renderClientInit();
    messageHandler?.(new MessageEvent("message", { data: { type: "go-daily.flush-sync-queue" } }));

    await waitFor(() => {
      expect(flushSyncQueue).toHaveBeenCalledWith("user-1");
    });
  });

  it("does not flush sync queue for anonymous users", () => {
    renderClientInit();
    window.dispatchEvent(new Event("online"));

    expect(registerDevice).not.toHaveBeenCalled();
    expect(createSyncStorage).not.toHaveBeenCalled();
    expect(flushSyncQueue).not.toHaveBeenCalled();
  });

  it("shows the device-limit modal and skips initial sync when registration is blocked", async () => {
    vi.mocked(registerDevice).mockResolvedValueOnce({
      access: "block-free-device-limit",
      deviceId: "device-2",
      existingDeviceCount: 1,
    });
    vi.mocked(useCurrentUser).mockReturnValue({
      user: { id: "user-1" } as ReturnType<typeof useCurrentUser>["user"],
      loading: false,
      error: null,
    });

    const { findByText } = renderClientInit();

    expect(await findByText("已达到设备数量上限")).toBeInTheDocument();
    expect(createSyncStorage).not.toHaveBeenCalled();
  });

  it("keeps a pending registration through Strict Mode replay and a refreshed user object", async () => {
    signedIn();
    const worker = new EventTarget();
    Object.defineProperty(navigator, "serviceWorker", { value: worker, configurable: true });
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof registerDevice>>>();
    vi.mocked(registerDevice).mockReturnValueOnce(pending.promise);
    const { rerender } = render(clientInit(), { reactStrictMode: true });
    window.dispatchEvent(new Event("online"));
    worker.dispatchEvent(
      new MessageEvent("message", { data: { type: "go-daily.flush-sync-queue" } }),
    );
    signedIn();
    rerender(clientInit());
    await act(async () => pending.resolve(blocked));
    expect(await screen.findByRole("dialog")).toHaveAccessibleName("已达到设备数量上限");
    expect(registerDevice).toHaveBeenCalledOnce();
    expect(createSyncStorage).not.toHaveBeenCalled();
    expect(flushSyncQueue).not.toHaveBeenCalled();
  });

  it("syncs exactly once after an allowed Strict Mode registration", async () => {
    signedIn();
    render(clientInit(), { reactStrictMode: true });
    await waitFor(() => expect(sync).toHaveBeenCalledOnce());
    expect(registerDevice).toHaveBeenCalledOnce();
  });

  it("registers again after sign-out even when the same user returns", async () => {
    signedIn();
    vi.mocked(registerDevice).mockResolvedValueOnce(blocked);
    const { rerender } = renderClientInit();
    expect(await screen.findByRole("dialog")).toBeInTheDocument();
    vi.mocked(useCurrentUser).mockReturnValue({ user: null, loading: false, error: null });
    rerender(clientInit());
    expect(screen.queryByRole("dialog")).toBeNull();
    signedIn();
    rerender(clientInit());
    await waitFor(() => expect(sync).toHaveBeenCalledOnce());
    expect(registerDevice).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("retains best-effort initial sync on a registration outage", async () => {
    signedIn();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      vi.mocked(registerDevice).mockRejectedValueOnce(new Error("offline"));
      renderClientInit();
      await waitFor(() => expect(sync).toHaveBeenCalledOnce());
      expect(screen.queryByRole("dialog")).toBeNull();
    } finally {
      log.mockRestore();
    }
  });

  it("ignores a previous account's late registration", async () => {
    signedIn();
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof registerDevice>>>();
    vi.mocked(registerDevice).mockReturnValueOnce(pending.promise);
    const { rerender } = renderClientInit();
    signedIn("user-2");
    rerender(clientInit());
    await waitFor(() => expect(createSyncStorage).toHaveBeenCalledWith("user-2"));
    await act(async () => pending.resolve(blocked));
    expect(registerDevice).toHaveBeenCalledTimes(2);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(createSyncStorage).toHaveBeenCalledOnce();
  });

  it.each(["/zh/pricing", "/zh/account"])(
    "allows %s without lifting the device block elsewhere",
    async (path) => {
      signedIn();
      vi.mocked(registerDevice).mockResolvedValueOnce(blocked);
      const { rerender } = renderClientInit();
      const link = await screen.findByRole("link", { name: "查看套餐" });
      expect(link).toHaveAttribute("href", "/zh/pricing");
      expect(screen.getByRole("dialog")).not.toHaveTextContent("免费");
      expect(screen.getByRole("dialog")).not.toHaveTextContent("升级到 Pro");
      vi.mocked(usePathname).mockReturnValue(path);
      rerender(clientInit());
      await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
      await act(async () => {
        window.dispatchEvent(new Event("online"));
      });
      vi.mocked(usePathname).mockReturnValue(path + "/other");
      rerender(clientInit());
      expect(await screen.findByRole("dialog")).toBeInTheDocument();
      expect(registerDevice).toHaveBeenCalledOnce();
      expect(createSyncStorage).not.toHaveBeenCalled();
      expect(flushSyncQueue).not.toHaveBeenCalled();
    },
  );

  it("keeps the block and enables retry if sign-out fails", async () => {
    signedIn();
    vi.mocked(registerDevice).mockResolvedValueOnce(blocked);
    signOutMock.mockRejectedValueOnce(new Error("offline"));
    renderClientInit();
    const button = await screen.findByRole("button", { name: "退出登录并继续游客模式" });
    fireEvent.click(button);
    expect(button).toBeDisabled();
    expect(await screen.findByRole("alert")).toHaveTextContent("退出登录失败，请重试。");
    expect(button).toBeEnabled();
    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(createSyncStorage).not.toHaveBeenCalled();
  });
});
