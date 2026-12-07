/**
 * How a launch shows itself, read once from its environment. `index.ts` documents each flag. The
 * legacy-import test seam below is the exception: the import handler reads it fresh on every call,
 * so a hidden run can reassign it mid-run.
 */
export interface LaunchMode {
  /** `STUDIO_TEST=1`: the run has its own throwaway profile. */
  isTest: boolean;
  /** The window opens off-screen and is never shown. */
  headless: boolean;
}

/**
 * A run is hidden with `STUDIO_TEST=1`, or with `STUDIO_HEADLESS=1`, unless it is a visible test
 * run: `STUDIO_TEST=1` with `STUDIO_VISIBLE=1` is on screen like the app, whatever else is set.
 * The window and the background notifier both read this, so a window nobody can see never posts a
 * notification either.
 */
export function launchMode(env: Readonly<Record<string, string | undefined>>): LaunchMode {
  const isTest = env.STUDIO_TEST === "1";
  const visibleTest = isTest && env.STUDIO_VISIBLE === "1";
  return { isTest, headless: !visibleTest && (isTest || env.STUDIO_HEADLESS === "1") };
}

/** The flag that names a legacy backup for the import handler to open without a dialog (D-213). */
export const LEGACY_IMPORT_PATH_FLAG = "STUDIO_LEGACY_IMPORT_PATH";

/**
 * The raw seam value: the flag's value verbatim, or undefined when it is unset or blank. The
 * blank rule lives here alone; both helpers below read through it.
 */
function rawLegacyImportPath(env: Readonly<Record<string, string | undefined>>): string | undefined {
  const value = env[LEGACY_IMPORT_PATH_FLAG];
  if (value === undefined || value.trim() === "") return undefined;
  return value;
}

/**
 * The forced legacy-import file for this call, or undefined for the native dialog. Honored only
 * on a test run; the packaged check lives in the caller, which warns through
 * `legacyImportPathSet` when a set value is ignored.
 */
export function legacyImportForcedPath(env: Readonly<Record<string, string | undefined>>): string | undefined {
  if (env.STUDIO_TEST !== "1") return undefined;
  return rawLegacyImportPath(env);
}

/**
 * Whether the seam flag names a file, whatever the gate. The caller warns on a set-but-ignored
 * value and stays silent when the flag is unset or blank.
 */
export function legacyImportPathSet(env: Readonly<Record<string, string | undefined>>): boolean {
  return rawLegacyImportPath(env) !== undefined;
}
