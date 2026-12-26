import type { Metadata } from "next";
import type { ReactNode } from "react";

import { getMessages, publicPageMetadata } from "@/lib/i18n/metadata";
import type { Locale } from "@/types";

// The page is a client component and cannot export metadata, so the segment's
// layout does. Without it the page inherited the site default: an English
// title in every locale and an og:url pointing at the home page.
export async function generateMetadata({
  params,
}: {
  params: Promise<{ locale: Locale }>;
}): Promise<Metadata> {
  const { locale } = await params;
  const t = getMessages(locale);
  return publicPageMetadata(locale, "/about", { title: t.nav.about, description: t.about.title });
}

export default function AboutLayout({ children }: { children: ReactNode }) {
  return children;
}
