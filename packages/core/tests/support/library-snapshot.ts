import { toLibraryPath } from "../../src/library/path";
import type { LibraryPort } from "../../src/library/port";

/**
 * Every file in the library, by library-relative path, with its exact bytes.
 *
 * Read-boundary tests compare this before and after: a skipped chapter file must stay
 * byte-for-byte on disk, and the read must not rewrite the catalog or anything else.
 */
export async function snapshotLibraryFiles(
  port: LibraryPort,
  directory = toLibraryPath([])
): Promise<Record<string, { sha256: string; bytesHex: string }>> {
  const files: Record<string, { sha256: string; bytesHex: string }> = {};
  for (const entry of await port.listDirectory(directory)) {
    const path = toLibraryPath([...directory, entry.name]);
    if (entry.kind === "directory") {
      Object.assign(files, await snapshotLibraryFiles(port, path));
      continue;
    }
    const snapshot = await port.readFile(path);
    if (!snapshot) throw new Error(`Fixture file ${path.join("/")} disappeared while snapshotting.`);
    files[path.join("/")] = {
      sha256: snapshot.sha256,
      bytesHex: Array.from(snapshot.bytes, (byte) => byte.toString(16).padStart(2, "0")).join("")
    };
  }
  return files;
}
