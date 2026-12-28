export type StartupAccountPlan =
  | { kind: "existing" }
  | { kind: "bootstrap"; username: string; email: string; password: string }
  | { kind: "setup" }
  | { kind: "invalid"; message: string };

/** What startup does with the account given whether one exists and the optional env credentials. */
export function planStartupAccount(input: {
  hasUser: boolean;
  username?: string;
  email?: string;
  password?: string;
}): StartupAccountPlan {
  if (input.hasUser) return { kind: "existing" };
  const hasUsername = Boolean(input.username);
  const hasEmail = Boolean(input.email);
  const hasPassword = Boolean(input.password);
  if (hasUsername && hasEmail && hasPassword) {
    return {
      kind: "bootstrap",
      username: input.username as string,
      email: input.email as string,
      password: input.password as string,
    };
  }
  if (hasUsername || hasEmail || hasPassword) {
    return {
      kind: "invalid",
      message:
        "Set TASKBOARD_USERNAME, TASKBOARD_EMAIL and TASKBOARD_PASSWORD to create the account from .env, or set none to use the browser setup code.",
    };
  }
  return { kind: "setup" };
}
