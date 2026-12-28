import { initializeAccount, setFirstSetupSharedTimezone } from "@taskboard/core";
import { configureAccountInit } from "@taskboard/platform";

configureAccountInit(async (db, userId, now, opts) => {
  await initializeAccount(db, userId, now, { timezone: opts.timezone });
  if (opts.firstShared && opts.timezone) {
    await setFirstSetupSharedTimezone(db, opts.timezone, now);
  }
});
