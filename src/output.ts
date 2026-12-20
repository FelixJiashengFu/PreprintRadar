/** Allocate the name at the time of creation, even if two exports finish in the same minute. */
import { join } from "node:path";

function createUnique(dir: string, stem: string, suffix: string, create: (path: string) => void): string {
  for (let n = 1; ; n++) {
    const path = join(dir, stem + (n === 1 ? "" : ` (${n})`) + suffix);
    try {
      create(path);
      return path;
    } catch (e) {
      if (!(e instanceof Deno.errors.AlreadyExists)) throw e;
    }
  }
}

export function writeUnique(dir: string, stem: string, suffix: string, bytes: Uint8Array): string {
  return createUnique(dir, stem, suffix, (path) => Deno.writeFileSync(path, bytes, { createNew: true }));
}

export function createExportFolder(dir: string, stem: string): string {
  return createUnique(dir, stem, "", (path) => Deno.mkdirSync(path));
}
