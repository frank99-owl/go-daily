// Only explicit outbound link labels may reach the start, first selection and submission.
// No raw query fields, referrer URLs, identifiers or persistent attribution.
const channels = [
  "share",
  "x",
  "wechat",
  "youtube",
  "reddit",
  "github",
  "xiaohongshu",
  "douyin",
] as const;

export type PuzzleEntryChannel = (typeof channels)[number];

export function puzzleEntry(search: string): { entryChannel?: PuzzleEntryChannel } {
  const values = new URLSearchParams(search).getAll("via");
  const entryChannel = channels.find((channel) => values.length === 1 && channel === values[0]);
  return entryChannel ? { entryChannel } : {};
}
