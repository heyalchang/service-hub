import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(fileURLToPath(import.meta.url));

async function emittedFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && /\.(js|d\.ts)$/.test(entry.name))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)))
    .sort();
}

// The committed dist/ is what `npm install --global github:…` runs. Nothing in
// npm's lifecycle can rebuild it on the git-install path (see README), so this
// is the gate: a source change without `npm run compile` fails here.
describe("committed dist/", () => {
  it("matches a fresh compile of the source", async () => {
    const fresh = await mkdtemp(join(tmpdir(), "service-hub-dist-"));
    try {
      execFileSync(
        process.execPath,
        [
          join(ROOT, "node_modules", "typescript", "bin", "tsc"),
          "-p",
          join(ROOT, "tsconfig.build.json"),
          "--outDir",
          fresh,
          "--sourceMap",
          "false",
        ],
        { cwd: ROOT, stdio: "pipe" }
      );
      const committed = await emittedFiles(join(ROOT, "dist"));
      const compiled = await emittedFiles(fresh);
      expect(committed).toEqual(compiled);
      for (const file of compiled) {
        const a = await readFile(join(ROOT, "dist", file), "utf8");
        const b = await readFile(join(fresh, file), "utf8");
        // Only the sourceMappingURL trailer differs when maps are off.
        expect(a.replace(/\n\/\/# sourceMappingURL=.*\n?$/, "\n"), file).toBe(b);
      }
    } finally {
      await rm(fresh, { recursive: true, force: true });
    }
  }, 60_000);
});
