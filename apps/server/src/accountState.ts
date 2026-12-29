import { initializeAccount, setFirstSetupSharedTimezone } from "@taskboard/core";
import { configureAccountInit } from "@taskboard/platform";

configureAccountInit(async (db, account, now, opts) => {
  await initializeAccount(db, account, now, { timezone: opts.timezone });
  if (opts.firstShared && opts.timezone && account.workspaceId !== null) {
    await setFirstSetupSharedTimezone(db, account.workspaceId, opts.timezone, now);
  }
});
