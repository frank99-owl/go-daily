import { describe, expect, it, afterEach, beforeEach, vi } from "vitest";

import {
  describeUserAgent,
  DEVICE_ID_STORAGE_KEY,
  getOrCreateDeviceId,
  resetDeviceId,
} from "@/lib/auth/deviceId";

describe("describeUserAgent", () => {
  it("returns 'Unknown device' for empty string", () => {
    expect(describeUserAgent("")).toBe("Unknown device");
  });

  it("detects Chrome on macOS", () => {
    const ua =
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36";
    expect(describeUserAgent(ua)).toBe("Chrome on macOS");
  });

  it("detects Safari on iPhone", () => {
    const ua =
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
    expect(describeUserAgent(ua)).toBe("Safari on iPhone");
  });

  it("detects Safari on iPad", () => {
    const ua =
      "Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1";
    expect(describeUserAgent(ua)).toBe("Safari on iPad");
  });

  it("detects Firefox on Windows", () => {
    const ua = "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:120.0) Gecko/20100101 Firefox/120.0";
    expect(describeUserAgent(ua)).toBe("Firefox on Windows");
  });

  it("detects Edge on Windows", () => {
    const ua =
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0";
    expect(describeUserAgent(ua)).toBe("Edge on Windows");
  });

  it("detects Chrome on Android", () => {
    const ua =
      "Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Mobile Safari/537.36";
    expect(describeUserAgent(ua)).toBe("Chrome on Android");
  });

  it("detects Opera on Linux", () => {
    const ua =
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 OPR/106.0.0.0";
    expect(describeUserAgent(ua)).toBe("Opera on Linux");
  });

  it("returns browser only when OS not detected", () => {
    expect(describeUserAgent("Chrome/120.0.0.0")).toBe("Chrome");
  });

  it("truncates very long unknown UA", () => {
    const ua = "a".repeat(100);
    const result = describeUserAgent(ua);
    expect(result.length).toBeLessThanOrEqual(61); // 60 + ellipsis
    expect(result).toContain("…");
  });
});

// ---- Merged from the former co-located lib/auth/deviceId.test.ts (2026-09-16) ----

function installLocalStorageShim() {
  const store = new Map<string, string>();
  const shim = {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => store.clear(),
    key: () => null,
    length: 0,
  };
  Object.defineProperty(window, "localStorage", { value: shim, writable: true });
  return store;
}

describe("deviceId", () => {
  let store: Map<string, string>;

  beforeEach(() => {
    store = installLocalStorageShim();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("generates a v4-shaped UUID on first call and persists it", () => {
    const id = getOrCreateDeviceId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(store.get(DEVICE_ID_STORAGE_KEY)).toBe(id);
  });

  it("returns the existing id on subsequent calls", () => {
    store.set(DEVICE_ID_STORAGE_KEY, "pre-existing-id");
    expect(getOrCreateDeviceId()).toBe("pre-existing-id");
  });

  it("resetDeviceId replaces the stored id with a new uuid", () => {
    const first = getOrCreateDeviceId();
    const second = resetDeviceId();
    expect(second).not.toBe(first);
    expect(store.get(DEVICE_ID_STORAGE_KEY)).toBe(second);
  });

  it("returns to the stored id when a temporary read failure ends", async () => {
    vi.resetModules();
    const device = await import("@/lib/auth/deviceId");
    store.set(DEVICE_ID_STORAGE_KEY, "pre-existing-id");
    const read = vi.spyOn(window.localStorage, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    const temporary = device.getOrCreateDeviceId();
    expect(device.getOrCreateDeviceId()).toBe(temporary);
    expect(store.get(DEVICE_ID_STORAGE_KEY)).toBe("pre-existing-id");
    read.mockRestore();
    expect(device.getOrCreateDeviceId()).toBe("pre-existing-id");
  });

  it("persists the same tab id once quota is available again", async () => {
    vi.resetModules();
    const device = await import("@/lib/auth/deviceId");
    const write = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const first = device.getOrCreateDeviceId();
    expect(device.getOrCreateDeviceId()).toBe(first);
    expect(store.has(DEVICE_ID_STORAGE_KEY)).toBe(false);
    write.mockRestore();
    expect(device.getOrCreateDeviceId()).toBe(first);
    expect(store.get(DEVICE_ID_STORAGE_KEY)).toBe(first);
  });

  it("keeps an explicit reset while writes are blocked and retries it after recovery", async () => {
    vi.resetModules();
    const device = await import("@/lib/auth/deviceId");
    const first = device.getOrCreateDeviceId();
    const write = vi.spyOn(window.localStorage, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    const reset = device.resetDeviceId();
    expect(reset).not.toBe(first);
    expect(device.getOrCreateDeviceId()).toBe(reset);
    expect(store.get(DEVICE_ID_STORAGE_KEY)).toBe(first);
    write.mockRestore();
    expect(device.getOrCreateDeviceId()).toBe(reset);
    expect(store.get(DEVICE_ID_STORAGE_KEY)).toBe(reset);
  });

  it("falls back to an in-memory id when localStorage is blocked", () => {
    Object.defineProperty(window, "localStorage", {
      value: {
        getItem: () => {
          throw new Error("blocked");
        },
        setItem: () => {
          throw new Error("blocked");
        },
      },
      writable: true,
    });

    const first = getOrCreateDeviceId();
    const second = getOrCreateDeviceId();

    expect(first).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
    expect(second).toBe(first);
  });
});

describe("describeUserAgent", () => {
  it.each([
    [
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
      "Chrome on macOS",
    ],
    [
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1",
      "Safari on iPhone",
    ],
    [
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0",
      "Edge on Windows",
    ],
    [
      "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Firefox/120.0",
      "Firefox on Linux",
    ],
  ])("labels %s as %s", (ua, expected) => {
    expect(describeUserAgent(ua)).toBe(expected);
  });

  it("falls back to Unknown device for empty UA", () => {
    expect(describeUserAgent("")).toBe("Unknown device");
  });
});
