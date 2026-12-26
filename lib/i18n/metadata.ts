import type { Metadata } from "next";

import en from "@/content/messages/en.json";
import ja from "@/content/messages/ja.json";
import ko from "@/content/messages/ko.json";
import zh from "@/content/messages/zh.json";
import { buildHreflangAlternates } from "@/lib/siteUrl";
import type { Locale } from "@/types";

import { localePath } from "./localePath";

export const DICTS = { zh, en, ja, ko } as const;

export function getMessages(locale: Locale) {
  return DICTS[locale] ?? DICTS.en;
}

// A nested page's openGraph replaces the layout's object, including the
// generated image. Keep the localized card on pages without their own diagram.
export function publicPageMetadata(
  locale: Locale,
  path: string,
  { title, description }: { title: string; description: string },
): Metadata {
  const url = localePath(locale, path);
  return {
    title,
    description,
    alternates: { canonical: url, languages: buildHreflangAlternates(path) },
    openGraph: {
      title,
      description,
      url,
      images: [{ url: localePath(locale, "/opengraph-image"), width: 1200, height: 630 }],
    },
  };
}
