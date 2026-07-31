import { describe, expect, it } from "vitest";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { projectRootFromModule } from "../src/environment.js";

describe("project root discovery", () => {
  it("finds the same project root from source and compiled module locations", () => {
    const root = process.cwd();
    expect(projectRootFromModule(pathToFileURL(resolve(root, "src/server.ts")).href)).toBe(root);
    expect(projectRootFromModule(pathToFileURL(resolve(root, "dist/src/server.js")).href)).toBe(root);
  });
});
