import {
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
  Outlet,
  redirect,
} from "@tanstack/react-router";
import { preloadActivity } from "./api/hooks/activity";
import { inWorkspace, restoreForSwitch } from "./api/preload";
import { preloadBoard, preloadCalendar, preloadHome } from "./api/queries";
import { RouteCrash } from "./components/states/RouteCrash";
import { RouteNotFound } from "./components/states/RouteNotFound";
import { WorkspaceRoute } from "./components/WorkspaceRoute";
import { HomePage } from "./routes/HomePage";
import { LoginPage } from "./routes/LoginPage";
import { OutsideShell } from "./routes/OutsideShell";
import { StartPage } from "./routes/StartPage";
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
  settingsMembers: lazyRouteComponent(() => import("./routes/settings/MembersPage"), "MembersPage"),
  settingsArchived: lazyRouteComponent(() => import("./routes/settings/ArchivedPage"), "ArchivedPage"),
  serverAccounts: lazyRouteComponent(
    () => import("./routes/settings/ServerAccountsPage"),
    "ServerAccountsPage",
  ),
  serverWorkspaces: lazyRouteComponent(
    () => import("./routes/settings/ServerWorkspacesPage"),
    "ServerWorkspacesPage",
  ),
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

export type LoginSearch = {
  /** The page to go on to after signing in. */
  next?: string;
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

export type AccountsSearch = {
  /** What the list is searched for at first. */
  q?: string;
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
  validateSearch: ({ next }: Record<string, unknown>): LoginSearch => ({
    next: typeof next === "string" ? next : undefined,
  }),
  component: LoginPage,
});

const linkRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/link",
  component: pages.link,
});

/** Goes on to a workspace, or says that there is none. */
const startRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: StartPage,
});

const accountsSearch = ({ q }: Record<string, unknown>): AccountsSearch => ({
  q: typeof q === "string" && q.trim() ? q.trim() : undefined,
});

/** Settings of somebody who is in no workspace: their own, and the server's for who looks after it. */
const outsideRoute = createRoute({
  getParentRoute: () => rootRoute,
  id: "outside",
  component: OutsideShell,
});

const outsideSettingsRoute = createRoute({
  getParentRoute: () => outsideRoute,
  path: "/settings",
  component: pages.settingsLayout,
});

const outsideSettingsRoutes = [
  createRoute({
    getParentRoute: () => outsideSettingsRoute,
    path: "/",
    beforeLoad: () => {
      throw redirect({ to: "/settings/account", replace: true });
    },
  }),
  createRoute({
    getParentRoute: () => outsideSettingsRoute,
    path: "account",
    component: pages.settingsAccount,
  }),
  createRoute({
    getParentRoute: () => outsideSettingsRoute,
    path: "preferences",
    component: pages.settingsPreferences,
  }),
  createRoute({
    getParentRoute: () => outsideSettingsRoute,
    path: "accounts",
    validateSearch: accountsSearch,
    component: pages.serverAccounts,
  }),
  createRoute({
    getParentRoute: () => outsideSettingsRoute,
    path: "workspaces",
    component: pages.serverWorkspaces,
  }),
] as const;

/** Everything in a workspace is below its address, which is the only thing that says which one it is. */
const workspaceRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/$workspaceSlug",
  beforeLoad: ({ params }) => restoreForSwitch(params.workspaceSlug),
  component: WorkspaceRoute,
});

const homeRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "/",
  component: HomePage,
  loader: ({ params }) => inWorkspace(params.workspaceSlug, preloadHome),
});

const boardRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "boards/$boardId",
  component: pages.board,
  loader: ({ params, location }) =>
    inWorkspace(params.workspaceSlug, (qc) => preloadBoard(qc, params.boardId, location.search)),
});

const calendarRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "calendar",
  validateSearch: (search: Record<string, unknown>): CalendarSearch => ({
    month:
      typeof search.month === "string" && /^\d{4}-(0[1-9]|1[0-2])$/.test(search.month)
        ? search.month
        : undefined,
  }),
  component: pages.calendar,
  loader: ({ params, location }) =>
    inWorkspace(params.workspaceSlug, (qc) => preloadCalendar(qc, (location.search as CalendarSearch).month)),
});

const activityRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "activity",
  validateSearch: ({ actor, board }: Record<string, unknown>): ActivitySearch => ({
    actor: actor === "agents" || actor === "me" ? actor : undefined,
    board: typeof board === "string" && board.trim() ? board.trim() : undefined,
  }),
  component: pages.activity,
  loader: ({ params, location }) =>
    inWorkspace(params.workspaceSlug, (qc) => preloadActivity(qc, location.search as ActivitySearch)),
});

const trashRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "trash",
  component: pages.trash,
});

const settingsRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "settings",
  component: pages.settingsLayout,
});

const settingsRoutes = [
  createRoute({
    getParentRoute: () => settingsRoute,
    path: "/",
    beforeLoad: ({ params }) => {
      const { workspaceSlug } = params as { workspaceSlug: string };
      throw redirect({ to: "/$workspaceSlug/settings/account", params: { workspaceSlug }, replace: true });
    },
  }),
  createRoute({ getParentRoute: () => settingsRoute, path: "account", component: pages.settingsAccount }),
  createRoute({
    getParentRoute: () => settingsRoute,
    path: "preferences",
    component: pages.settingsPreferences,
  }),
  createRoute({ getParentRoute: () => settingsRoute, path: "keys", component: pages.settingsKeys }),
  createRoute({ getParentRoute: () => settingsRoute, path: "archived", component: pages.settingsArchived }),
  createRoute({ getParentRoute: () => settingsRoute, path: "general", component: pages.settingsGeneral }),
  createRoute({ getParentRoute: () => settingsRoute, path: "members", component: pages.settingsMembers }),
  createRoute({
    getParentRoute: () => settingsRoute,
    path: "server/accounts",
    validateSearch: accountsSearch,
    component: pages.serverAccounts,
  }),
  createRoute({
    getParentRoute: () => settingsRoute,
    path: "server/workspaces",
    component: pages.serverWorkspaces,
  }),
] as const;

const notFoundRoute = createRoute({
  getParentRoute: () => workspaceRoute,
  path: "$",
  component: RouteNotFound,
});

const routeTree = rootRoute.addChildren([
  loginRoute,
  linkRoute,
  startRoute,
  outsideRoute.addChildren([outsideSettingsRoute.addChildren(outsideSettingsRoutes)]),
  workspaceRoute.addChildren([
    homeRoute,
    boardRoute,
    calendarRoute,
    activityRoute,
    trashRoute,
    settingsRoute.addChildren(settingsRoutes),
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
