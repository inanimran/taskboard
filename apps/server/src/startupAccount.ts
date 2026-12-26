export type StartupAccountPlan =
  | { kind: "existing" }
  | { kind: "bootstrap"; username: string; password: string }
  | { kind: "setup" }
  | { kind: "invalid"; message: string };

/** What startup does with the account given whether one exists and the optional env credentials. */
export function planStartupAccount(input: {
  hasUser: boolean;
  username?: string;
  password?: string;
}): StartupAccountPlan {
  if (input.hasUser) return { kind: "existing" };
  const hasUsername = Boolean(input.username);
  const hasPassword = Boolean(input.password);
  if (hasUsername && hasPassword) {
    return {
      kind: "bootstrap",
      username: input.username as string,
      password: input.password as string,
    };
  }
  if (hasUsername || hasPassword) {
    return {
      kind: "invalid",
      message:
        "Set both TASKBOARD_USERNAME and TASKBOARD_PASSWORD to create the account from .env, or set neither to use the browser setup code.",
    };
  }
  return { kind: "setup" };
}
