import { WifiOff } from "lucide-react";
import { useEffect, useState } from "react";
import type { EventStreamStatus } from "../api/events";
import { cn } from "../lib/cn";

const STREAM_OFFLINE_DELAY_MS = 5000;
const OFFLINE_TITLE = "Changes can't be saved right now. What you write is kept here.";

/** Whether the connection is gone: at once when the browser says so, else after a few seconds. */
export function useOffline(streamStatus: EventStreamStatus): boolean {
  const [online, setOnline] = useState(() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const [streamOffline, setStreamOffline] = useState(false);
  const [visible, setVisible] = useState(
    () => typeof document === "undefined" || document.visibilityState !== "hidden",
  );

  useEffect(() => {
    setOnline(navigator.onLine);
    const onOnline = () => {
      setOnline(true);
      setStreamOffline(false);
    };
    const onOffline = () => setOnline(false);
    window.addEventListener("online", onOnline);
    window.addEventListener("offline", onOffline);
    return () => {
      window.removeEventListener("online", onOnline);
      window.removeEventListener("offline", onOffline);
    };
  }, []);

  useEffect(() => {
    const onVisibility = () => setVisible(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, []);

  useEffect(() => {
    if (!online || streamStatus === "open" || !visible) {
      setStreamOffline(false);
      return;
    }
    const timer = window.setTimeout(() => setStreamOffline(true), STREAM_OFFLINE_DELAY_MS);
    return () => window.clearTimeout(timer);
  }, [online, streamStatus, visible]);

  return !online || (streamStatus !== "open" && streamOffline);
}

/** A label in the top bar while the connection is gone, where there is room for the word. */
export function OfflineIndicator() {
  return (
    <span
      role="status"
      title={OFFLINE_TITLE}
      className="tb-fade-in hidden h-6 shrink-0 items-center gap-1.5 rounded-full bg-warning-soft px-2 text-xs font-medium text-warning @min-[480px]/shell:inline-flex pointer-coarse:text-[length:var(--tb-text-secondary)]"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span>Offline</span>
    </span>
  );
}

/**
 * The same as a line under the top bar on a phone, whose bar has no room for it, and under the header of a
 * task pane that covers the bar.
 */
export function OfflineBanner({ inPane = false }: { inPane?: boolean }) {
  return (
    <div
      role="status"
      className={cn(
        !inPane && "@min-[480px]/shell:hidden",
        "tb-fade-in flex shrink-0 items-center justify-center gap-1.5 border-b border-border bg-warning-soft px-4 py-1.5 text-xs font-medium text-warning pointer-coarse:pr-[max(16px,env(safe-area-inset-right))] pointer-coarse:pl-[max(16px,env(safe-area-inset-left))] pointer-coarse:text-[length:var(--tb-text-secondary)]",
      )}
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="truncate">Offline · What you write is kept here</span>
    </div>
  );
}
