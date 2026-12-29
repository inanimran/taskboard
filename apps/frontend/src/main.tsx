import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { queryClient, setUnauthorizedHandler } from "./api/client";
import { persistCaches, restoreScope } from "./api/persist";
import { scopeAt } from "./api/preload";
import { meQuery } from "./api/queries";
import { HotkeyProvider } from "./lib/hotkeys";
import { nextFromHere } from "./lib/places";
import "./lib/signedOutTexts";
import "./lib/taskStorage";
import { ThemeProvider } from "./lib/theme";
import { preloadPages, router } from "./router";
import "@fontsource-variable/inter";
import "./styles.css";
import { ToastProvider, TooltipProvider } from "./ui";

setUnauthorizedHandler(() => {
  if (window.location.pathname !== "/login" && window.location.pathname !== "/link") {
    void router.navigate({ to: "/login", search: { next: nextFromHere() }, replace: true });
  }
});

const rootEl = document.getElementById("root");
if (!rootEl) throw new Error("Root element not found");

// The entry file's name carries a content hash, so data saved by another build is never read.
const build = import.meta.url;
persistCaches(build);

/** How long the first paint may wait; after that the app shows its own loading states. */
const BOOT_LIMIT_MS = 1500;

/**
 * Loads the session, the saved cache, and the page's code and data side by side, before rendering.
 * Restored tasks may only be shown once the server confirms the session, so the first paint waits for
 * that one answer and then has everything at once, instead of flashing through loading states.
 */
async function boot() {
  const session = queryClient.prefetchQuery(meQuery);
  const ready = Promise.all([
    session.then(() => {
      const [, slug = ""] = window.location.pathname.split("/");
      const scope = scopeAt(slug);
      return scope ? restoreScope(scope) : undefined;
    }),
    router.load(),
    document.fonts.load('13px "Inter Variable"').catch(() => []),
  ]);
  await Promise.race([ready, new Promise((resolve) => setTimeout(resolve, BOOT_LIMIT_MS))]);
}

const root = createRoot(rootEl);

function render() {
  root.render(
    <StrictMode>
      <ThemeProvider>
        <QueryClientProvider client={queryClient}>
          <ToastProvider>
            <TooltipProvider>
              <HotkeyProvider>
                <RouterProvider router={router} />
              </HotkeyProvider>
            </TooltipProvider>
          </ToastProvider>
        </QueryClientProvider>
      </ThemeProvider>
    </StrictMode>,
  );
  preloadPages();
}

// Not a top-level await: page chunks import from this module and would wait for it in turn.
void boot()
  .catch(() => undefined)
  .then(render);
