import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
const apiProxyTarget = env?.API_PROXY_TARGET || "http://localhost:4820";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  build: {
    // Libraries change far less often than the app; their own file stays cached across releases.
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "react", test: /node_modules[\\/](react|react-dom|scheduler)[\\/]/, priority: 2 },
            {
              name: "tanstack",
              test: /node_modules[\\/]@tanstack[\\/](?!react-virtual|virtual-core)/,
              priority: 1,
            },
          ],
        },
      },
    },
  },
  server: {
    host: "0.0.0.0",
    port: 4830,
    proxy: {
      "/api": {
        target: apiProxyTarget,
        changeOrigin: true,
      },
    },
  },
});
