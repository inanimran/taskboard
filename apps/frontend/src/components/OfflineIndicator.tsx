import { WifiOff } from "lucide-react";
import { useEffect, useState } from "react";
import type { EventStreamStatus } from "../api/events";

const STREAM_OFFLINE_DELAY_MS = 5000;
const OFFLINE_TITLE = "Changes can't be saved right now. What you write is kept here.";

/** A quiet word in the top bar while the connection is gone. */
export function OfflineIndicator({ streamStatus }: { streamStatus: EventStreamStatus }) {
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

  const offline = !online || (streamStatus !== "open" && streamOffline);
  if (!offline) return null;

  return (
    <span
      role="status"
      title={OFFLINE_TITLE}
      className="inline-flex shrink-0 items-center gap-1 text-xs text-ink-muted pointer-coarse:text-[length:var(--tb-text-secondary)]"
    >
      <WifiOff className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      <span className="sr-only @min-[480px]/bar:not-sr-only">Offline</span>
    </span>
  );
}
