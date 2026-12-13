import { describe, expect, it } from "vitest";

import { puzzleEntry } from "@/lib/posthog/puzzleEntry";

describe("puzzle entry labels", () => {
  it.each(["share", "x", "wechat", "youtube", "reddit", "github", "xiaohongshu", "douyin"])(
    "accepts only the fixed label for %s",
    (via) => {
      expect(puzzleEntry("?via=" + via + "&extra=ignored")).toEqual({ entryChannel: via });
    },
  );
  it.each(["", "?via=", "?via=share&via=x", "?via=free-text", "?via=share%20", "?source=github"])(
    "drops unknown or ambiguous attribution %s",
    (query) => {
      expect(puzzleEntry(query)).toEqual({});
    },
  );
});
