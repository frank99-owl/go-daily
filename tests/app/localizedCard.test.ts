// @vitest-environment node
import sharp from "sharp";
import { afterEach, expect, it, vi } from "vitest";

import renderCard from "@/app/[locale]/opengraph-image";
import { SUPPORTED_LOCALES } from "@/lib/i18n/localePath";

afterEach(() => vi.unstubAllGlobals());

it.each(SUPPORTED_LOCALES)(
  "renders the %s share card without a remote glyph fallback",
  async (locale) => {
    // The renderer may initialize its embedded WebAssembly from a data URL.
    const localFetch = globalThis.fetch;
    const network = vi.fn().mockRejectedValue(new Error("offline"));
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      String(input).startsWith("data:") ? localFetch(input, init) : network(),
    );
    const card = await renderCard({ params: Promise.resolve({ locale }) });
    const image = await sharp(await card.arrayBuffer()).metadata();
    expect(image).toMatchObject({ width: 1200, height: 630, format: "png" });
    expect(network).not.toHaveBeenCalled();
  },
);
