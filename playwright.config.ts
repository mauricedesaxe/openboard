import { defineConfig } from "@playwright/test";

import { stateFolder } from "./test/e2e/state-folder";

// The system's shell runs the server's command and fills the folder in from the
// environment, so a space in the path stays inside one argument. Windows' shell
// writes variables its own way.
const folderVariable =
  process.platform === "win32" ? "%E2E_STATE_FOLDER%" : "$E2E_STATE_FOLDER";

export default defineConfig({
  testDir: "./test/e2e",
  testMatch: "**/*.e2e.ts",
  testIgnore: "**/*.preview.e2e.ts",
  workers: 1,
  use: { baseURL: "http://localhost:5173", trace: "retain-on-failure" },
  webServer: {
    command: `pnpm exec wrangler d1 migrations apply openboard-e2e --local --persist-to "${folderVariable}" --config wrangler.e2e.jsonc && pnpm dev --mode e2e --host localhost`,
    env: { E2E_STATE_FOLDER: stateFolder() },
    url: "http://localhost:5173",
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
