import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

import AboutPage from "@/app/[locale]/about/page";
import { LocaleProvider } from "@/lib/i18n/i18n";
import { DICTS } from "@/lib/i18n/metadata";

it.each(["en", "zh", "ja", "ko"] as const)(
  "attributes both interviews separately from Frank’s reflection in %s",
  (locale) => {
    render(
      <LocaleProvider initialLocale={locale}>
        <AboutPage />
      </LocaleProvider>,
    );
    const copy = DICTS[locale].about;
    expect(screen.getByRole("link", { name: /OpenAI/ })).toHaveAttribute(
      "href",
      "https://a16z.com/podcast/openai-ceo-on-where-ai-takes-us-next/",
    );
    expect(screen.getByRole("link", { name: /Anthropic/ })).toHaveAttribute(
      "href",
      "https://time.com/article/2026/12/10/person-of-the-year-2026-dario-amodei/",
    );
    for (const text of [
      copy.section3Text2,
      copy.section3Text3,
      copy.practiceReflection,
      copy.practiceQuestion,
    ]) {
      expect(screen.getByText(text)).toBeInTheDocument();
    }
  },
);
