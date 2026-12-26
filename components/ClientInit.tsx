"use client";

import { Crown, LogOut } from "lucide-react";
import { usePathname } from "next/navigation";
import { createContext, useEffect, useRef, useState, type ReactNode } from "react";

import { LocalizedLink } from "@/components/LocalizedLink";
import { ModalShell } from "@/components/ModalShell";
import { useCurrentUser, useSignOut } from "@/lib/auth/auth";
import { registerDevice } from "@/lib/auth/deviceRegistry";
import { initGlobalErrorHandlers } from "@/lib/errorReporting";
import { useLocale } from "@/lib/i18n/i18n";
import { localePath } from "@/lib/i18n/localePath";
import { createSyncStorage, flushSyncQueue } from "@/lib/storage/syncStorage";

const SW_CLIENT_ONLINE_MESSAGE = "go-daily.client-online";
const SW_FLUSH_SYNC_QUEUE_MESSAGE = "go-daily.flush-sync-queue";

// The home CTA needs to know whether the initial pull has finished, not
// start another one before this device has been checked.
export const HistoryReadyContext = createContext(false);

function getServiceWorkerContainer(): ServiceWorkerContainer | null {
  if (!("serviceWorker" in navigator)) return null;
  return navigator.serviceWorker ?? null;
}

/**
 * Client-side initialization component.
 *
 * - Installs global error handlers + service worker on first mount.
 * - Triggers a one-shot attempt sync when an authed session is observed
 *   (cross-device: pull remote attempts, push any queued local ones).
 *   Re-runs whenever the user id flips (login / account switch).
 */
export function ClientInit({ children }: { children?: ReactNode }) {
  const [syncedFor, setSyncedFor] = useState<string | null>(null);
  useEffect(() => {
    initGlobalErrorHandlers();

    if ("serviceWorker" in navigator && process.env.NODE_ENV === "production") {
      navigator.serviceWorker.register("/sw.js").catch((err) => {
        console.error("[SW] Registration failed:", err);
      });
    }
  }, []);

  const { user, loading } = useCurrentUser();
  const ready = !loading && (!user || syncedFor === user.id);
  return (
    <HistoryReadyContext.Provider value={ready}>
      {!loading && user && <DeviceSession key={user.id} userId={user.id} onSynced={setSyncedFor} />}
      {children}
    </HistoryReadyContext.Provider>
  );
}

function DeviceSession({
  userId,
  onSynced,
}: {
  userId: string;
  onSynced: (id: string | null) => void;
}) {
  const { t, locale } = useLocale();
  const pathname = usePathname();
  const { attemptSignOut, signingOut, signOutFailed } = useSignOut();
  const [blocked, setBlocked] = useState(false);
  const accessRef = useRef<Promise<boolean> | null>(null);

  useEffect(() => {
    let cancelled = false;
    // Reattach to the same decision when Strict Mode replays the effect.
    // A new session gets its own registration via the user key above.
    accessRef.current ??= registerDevice()
      .then((result) => result.access !== "block-free-device-limit")
      .catch((err) => {
        console.error("[device] registration failed", err);
        return true; // Preserve best-effort sync on registration outages.
      });
    const access = accessRef.current;
    void access.then((allowed) => {
      if (cancelled) return;
      if (!allowed) {
        setBlocked(true);
        return;
      }
      void createSyncStorage(userId)
        .sync()
        .catch((err) => {
          console.error("[sync] initial sync failed", err);
        })
        .finally(() => {
          if (!cancelled) onSynced(userId);
        });
    });

    const flushQueue = async (broadcast: boolean) => {
      if (!(await access) || cancelled) return;
      void flushSyncQueue(userId).catch((err) => {
        console.error("[sync] online flush failed", err);
      });
      if (broadcast) {
        getServiceWorkerContainer()?.controller?.postMessage({ type: SW_CLIENT_ONLINE_MESSAGE });
      }
    };
    const flushOnOnline = () => void flushQueue(true);
    const flushOnServiceWorkerMessage = (event: MessageEvent) => {
      if (event.data?.type === SW_FLUSH_SYNC_QUEUE_MESSAGE) {
        void flushQueue(false);
      }
    };

    window.addEventListener("online", flushOnOnline);
    getServiceWorkerContainer()?.addEventListener("message", flushOnServiceWorkerMessage);
    return () => {
      cancelled = true;
      onSynced(null);
      window.removeEventListener("online", flushOnOnline);
      getServiceWorkerContainer()?.removeEventListener("message", flushOnServiceWorkerMessage);
    };
  }, [userId, onSynced]);

  const handleSignOutToGuest = async () => {
    if (!(await attemptSignOut())) return;
    window.location.assign(localePath(locale, "/"));
  };

  // The layout survives navigation. Keep the decision while allowing access
  // to the two pages where the user can resolve billing or sign out.
  const managingAccount =
    pathname === localePath(locale, "/pricing") || pathname === localePath(locale, "/account");

  return (
    <ModalShell
      open={blocked && !managingAccount}
      onClose={() => {}}
      ariaLabel={t.auth.session.deviceLimitTitle}
      zClassName="z-[95]"
      cardClassName="relative max-h-[calc(100dvh-2rem)] w-full max-w-md overflow-y-auto rounded-xl border border-white/10 bg-[#0b0f1a]/95 p-6 shadow-2xl shadow-black/40 outline-none backdrop-blur sm:p-7"
    >
      <div className="flex flex-col gap-5 text-left">
        <header className="flex flex-col gap-2">
          <p className="text-[11px] uppercase tracking-[0.3em] text-[var(--color-accent)]/75">
            go-daily
          </p>
          <h2 className="font-[family-name:var(--font-display)] text-2xl text-white">
            {t.auth.session.deviceLimitTitle}
          </h2>
          <p className="text-sm leading-6 text-white/60">{t.auth.session.deviceLimitBody}</p>
        </header>

        <div className="flex flex-col gap-2 sm:flex-row sm:gap-3">
          <LocalizedLink
            href="/pricing"
            className="inline-flex flex-1 items-center justify-center gap-2 rounded-full bg-[var(--color-accent)] px-5 py-2.5 text-sm font-semibold text-black transition-opacity hover:opacity-90"
          >
            <Crown className="h-4 w-4" />
            {t.pricing.seePlans}
          </LocalizedLink>
          <button
            type="button"
            onClick={handleSignOutToGuest}
            disabled={signingOut}
            className="inline-flex flex-1 items-center justify-center gap-2 rounded-full border border-white/15 bg-white/5 px-5 py-2.5 text-sm text-white/75 transition-colors hover:bg-white/10 hover:text-white"
          >
            <LogOut className="h-4 w-4" />
            {signingOut ? t.auth.account.signingOut : t.auth.session.signOutGuestCta}
          </button>
        </div>
        {signOutFailed && (
          <p role="alert" className="text-center text-sm text-[var(--color-warn)]">
            {t.auth.account.signOutFailed}
          </p>
        )}
      </div>
    </ModalShell>
  );
}
