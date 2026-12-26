const DEFAULT_APP_NAME = "taskboard";

function readAppName(): string {
  try {
    const value = document.querySelector('meta[name="app-name"]')?.getAttribute("content")?.trim();
    return value || DEFAULT_APP_NAME;
  } catch {
    return DEFAULT_APP_NAME;
  }
}

/** Name shown in the UI; the server fills it into index.html when serving the app. */
export const APP_NAME = readAppName();
