import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
} from "@tanstack/react-router";
import { queryClient } from "./api/client";
import { preloadActivity } from "./api/hooks/activity";
import { preloadBoard, preloadCalendar, preloadHome, whenSignedIn } from "./api/queries";
import { AppShell } from "./components/AppShell";
import { RouteCrash } from "./components/states/RouteCrash";
import { RouteNotFound } from "./components/states/RouteNotFound";
import { HomePage } from "./routes/HomePage";
import { LoginPage } from "./routes/LoginPage";
import { Spinner } from "./ui";

const pages = {
  board: lazyRouteComponent(() => import("./routes/BoardPage"), "BoardPage"),
  calendar: lazyRouteComponent(() => import("./routes/CalendarPage"), "CalendarPage"),
  activity: lazyRouteComponent(() => import("./routes/ActivityPage"), "ActivityPage"),
  trash: lazyRouteComponent(() => import("./routes/TrashPage"), "TrashPage"),
  link: lazyRouteComponent(() => import("./routes/LinkPage"), "LinkPage"),
  settingsLayout: lazyRouteComponent(() => import("./routes/settings/SettingsLayout"), "SettingsLayout"),
  settingsAccount: lazyRouteComponent(() => import("./routes/settings/AccountPage"), "AccountPage"),
  settingsPreferences: lazyRouteComponent(
    () => import("./routes/settings/PreferencesPage"),
    "PreferencesPage",
  ),
  settingsKeys: lazyRouteComponent(() => import("./routes/settings/KeysPage"), "KeysPage"),
  settingsGeneral: lazyRouteComponent(() => import("./routes/settings/GeneralPage"), "GeneralPage"),
  settingsPeople: lazyRouteComponent(() => import("./routes/settings/PeoplePage"), "PeoplePage"),
  settingsArchived: lazyRouteComponent(() => import("./routes/settings/ArchivedPage"), "ArchivedPage"),
};

/** Downloads the code of every page while the browser is idle, so opening one never waits for it. */
export function preloadPages(): void {
  const load = () => {
    for (const page of Object.values(pages)) void page.preload?.();
  };
  if ("requestIdleCallback" in window) requestIdleCallback(load, { timeout: 3000 });
  else setTimeout(load, 1000);
}

function PagePending() {
  return (
    <div className="flex items-center gap-2 py-6 text-sm text-ink-secondary">
      <Spinner size="sm" />
      <span>Loading…</span>
    </div>
  );
}

export type RootSearch = {
  task?: string;
  comment?: string;
};

export type CalendarSearch = {
  month?: string;
};

export type ActivitySearch = {
  /** Whose changes; everyone's without it. */
  actor?: "agents" | "me";
  /** A board's key. */
  board?: string;
};

const rootRoute = createRootRoute({
  validateSearch: (search: Record<string, unknown>): RootSearch => ({
    task: typeof search.task === "string" && search.task.trim() ? search.task.trim() : undefined,
    comment: typeof search.comment === "string" && search.comment.trim() ? search.comment.trim() : undefined,
  }),
  component: () => <Outlet />,
});

const loginRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/login",
  component: LoginPage,
});

const linkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/link",
  component: pages.link,
});

const authedRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "authed",
  component: AppShell,
});

const homeRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/",
  component: HomePage,
  loader: () => preloadHome(queryClient),
});

const boardRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/boards/$boardId",
  component: pages.board,
  loader: ({ params, location }) => preloadBoard(queryClient, params.boardId, location.search),
});

const calendarRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/calendar",
  validateSearch: (search: Record<string, unknown>): CalendarSearch => ({
    month:
      typeof search.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(search.month)
        ? search.month
        : undefined,
  }),
  component: pages.calendar,
  loader: ({ location }) => preloadCalendar(queryClient, (location.search as CalendarSearch).month),
});

const activityRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/activity",
  validateSearch: ({ actor, board }: Record<string, unknown>): ActivitySearch => ({
    actor: actor === "agents" || actor === "me" ? actor : undefined,
    board: typeof board === "string" && board.trim() ? board.trim() : undefined,
  }),
  component: pages.activity,
  loader: ({ location }) =>
    whenSignedIn(queryClient, () => preloadActivity(queryClient, location.search as ActivitySearch)),
});

const trashRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/trash",
  component: pages.trash,
});

const settingsRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "/settings",
  component: pages.settingsLayout,
});

const settingsIndexRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "/",
  beforeLoad: () => {
    throw redirect({ to: "/settings/account", replace: true });
  },
});

const settingsAccountRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "account",
  component: pages.settingsAccount,
});

const settingsPreferencesRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "preferences",
  component: pages.settingsPreferences,
});

const settingsKeysRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "keys",
  component: pages.settingsKeys,
});

const settingsGeneralRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "general",
  component: pages.settingsGeneral,
});

const settingsPeopleRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "people",
  component: pages.settingsPeople,
});

const settingsArchivedRoute = createRoute({
  getParentRoute: () => settingsRoute,
  path: "archived",
  component: pages.settingsArchived,
});

const notFoundRoute = createRoute({
  getParentRoute: () => authedRoute,
  path: "$",
  component: RouteNotFound,
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  linkRoute,
  authedRoute.addChildren([
    homeRoute,
    boardRoute,
    calendarRoute,
    activityRoute,
    trashRoute,
    settingsRoute.addChildren([
      settingsIndexRoute,
      settingsAccountRoute,
      settingsPreferencesRoute,
      settingsKeysRoute,
      settingsGeneralRoute,
      settingsPeopleRoute,
      settingsArchivedRoute,
    ]),
    notFoundRoute,
  ]),
]);

export const router = createRouter({
  routeTree,
  defaultPreload: "intent",
  // Loaders only start React Query fetches, which decides by itself what is still fresh.
  defaultPreloadStaleTime: 0,
  defaultPendingComponent: PagePending,
  defaultErrorComponent: RouteCrash,
});

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
