"use client";

import { Menu, X } from "lucide-react";
import { Suspense, useEffect, useRef, useState } from "react";

import { LocalizedLink } from "@/components/LocalizedLink";
import { useLocale } from "@/lib/i18n/i18n";

import { LanguageToggle } from "./LanguageToggle";
import { UserMenu } from "./UserMenu";

export function Nav() {
  const { t, locale } = useLocale();
  const [menuOpen, setMenuOpen] = useState(false);
  const menuButton = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!menuOpen) return;
    function dismiss(event: KeyboardEvent) {
      if (event.key === "Escape") {
        setMenuOpen(false);
        menuButton.current?.focus();
      }
    }
    document.addEventListener("keydown", dismiss);
    return () => document.removeEventListener("keydown", dismiss);
  }, [menuOpen]);
  const isCjk = locale === "zh" || locale === "ja" || locale === "ko";

  // At md the full row pushes the last controls off-screen. The link
  // labels need different amounts of room in the four locales.
  const [wideNav, compactNav] =
    locale === "en"
      ? ["xl:flex", "xl:hidden"]
      : locale === "ja"
        ? ["min-[1080px]:flex", "min-[1080px]:hidden"]
        : ["min-[900px]:flex", "min-[900px]:hidden"];

  const linkBase = [
    "whitespace-nowrap hover:text-[var(--color-accent)] transition-colors duration-500",
    isCjk ? "tracking-[0.14em]" : "tracking-[0.3em]",
  ].join(" ");

  const links = [
    ["/", t.nav.home],
    ["/today", t.nav.today],
    ["/mentors", t.nav.mentors],
    ["/puzzles", t.nav.puzzles],
    ["/review", t.nav.review],
    ["/stats", t.nav.stats],
    ["/about", t.nav.about],
  ] as const;

  return (
    <header className="fixed top-0 w-full z-50 bg-black/10 backdrop-blur-xl border-b border-white/5">
      <div className="mx-auto flex h-16 w-full max-w-[1800px] items-center justify-between px-4 sm:px-6 lg:px-8 xl:px-12">
        <LocalizedLink
          href="/"
          className="shrink-0 whitespace-nowrap font-[family-name:var(--font-headline)] text-base md:text-xl tracking-[0.2em] text-white"
        >
          GO-DAILY
        </LocalizedLink>
        <div className="flex flex-1 items-center justify-end gap-2 min-[352px]:gap-5 md:gap-4">
          <nav
            className={`ml-12 hidden flex-nowrap items-center gap-7 text-xs font-light uppercase text-white/60 lg:ml-16 lg:gap-9 xl:gap-10 ${wideNav}`}
          >
            {links.map(([href, label]) => (
              <LocalizedLink key={href} href={href} className={linkBase}>
                {label}
              </LocalizedLink>
            ))}
          </nav>
          <div className="hidden w-3 md:block" />
          <LocalizedLink
            href="/pricing"
            className="whitespace-nowrap text-xs uppercase tracking-[0.2em] text-[var(--color-accent)] transition-opacity hover:opacity-80"
          >
            Pro
          </LocalizedLink>
          <div className="hidden w-3 md:block" />
          {/* UserMenu reads useSearchParams(); the boundary keeps statically
              rendered pages from bailing out to client-side rendering. */}
          <Suspense fallback={null}>
            <UserMenu />
          </Suspense>
          <div className="hidden w-2 md:block" />
          <LanguageToggle />
          <button
            ref={menuButton}
            type="button"
            className={`flex h-10 w-10 items-center justify-center text-white/70 transition-colors hover:text-white ${compactNav}`}
            aria-label={t.nav.menu}
            aria-expanded={menuOpen}
            onClick={() => setMenuOpen((open) => !open)}
          >
            {menuOpen ? <X className="h-5 w-5" /> : <Menu className="h-5 w-5" />}
          </button>
        </div>
      </div>
      {menuOpen && (
        <nav
          className={`flex max-h-[calc(100dvh-4rem)] flex-col overflow-y-auto border-t border-white/5 bg-black/40 px-4 pb-3 pt-1 text-xs font-light uppercase text-white/60 backdrop-blur-xl ${compactNav}`}
        >
          {links.map(([href, label]) => (
            <LocalizedLink
              key={href}
              href={href}
              className={`${linkBase} py-3`}
              onClick={() => setMenuOpen(false)}
            >
              {label}
            </LocalizedLink>
          ))}
        </nav>
      )}
    </header>
  );
}
