import { chmod, mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { buildFailureArtifact } from "../packages/core/src/providers/live-check";

/** Live diagnostics stay on the author's machine: only the author should be able to read them. */
export const LIVE_ARTIFACT_MODE = 0o600;

export type LiveFailureArtifactFields = Parameters<typeof buildFailureArtifact>[0];

/** Artifact names come from env-derived provider ids and timestamps; keep them inside the artifact dir. */
export function safeArtifactName(value: string): string {
  return value
    .replace(/[^a-z0-9._-]+/gi, "-")
    .replace(/^\.+/, "")
    .slice(0, 80);
}

/**
 * Persist a redacted T026 failure artifact with author-only permissions. Both opt-in live checks
 * use this so a diagnostic can never be more readable than a credential file on the same machine.
 */
export async function writeLiveFailureArtifact(
  dir: string,
  fileName: string,
  fields: LiveFailureArtifactFields
): Promise<string> {
  const artifact = buildFailureArtifact(fields);
  await mkdir(dir, { recursive: true });
  const file = join(dir, safeArtifactName(fileName));
  await writeFile(file, `${JSON.stringify(artifact, null, 2)}\n`, { mode: LIVE_ARTIFACT_MODE });
  // writeFile's mode applies only on creation; an existing artifact may be world-readable.
  if (process.platform !== "win32") {
    await chmod(file, LIVE_ARTIFACT_MODE);
  }
  return file;
}
