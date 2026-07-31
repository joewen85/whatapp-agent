import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";
import { parseConfig, type AppConfig } from "./config.js";

export function projectRootFromModule(moduleUrl: string): string {
  let current = dirname(fileURLToPath(moduleUrl));
  while (true) {
    if (existsSync(resolve(current, "package.json"))) return current;
    const parent = dirname(current);
    if (parent === current) {
      throw new Error(`Could not locate package.json above ${fileURLToPath(moduleUrl)}`);
    }
    current = parent;
  }
}

export function loadConfig(moduleUrl: string): AppConfig {
  const projectRoot = projectRootFromModule(moduleUrl);
  dotenv.config({ path: resolve(projectRoot, ".env"), quiet: true });
  return parseConfig(process.env, projectRoot);
}
