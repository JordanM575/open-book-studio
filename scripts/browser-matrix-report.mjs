/**
 * Skip-aware accounting for the browser matrix (spec 010 T013).
 *
 * A check whose API is absent in an engine is a skip with a reason, never a pass. Skips are reported
 * separately and do not count towards the gate; every check that was actually attempted must pass.
 */
export function summariseChecks(checks) {
  const required = checks.filter((check) => !check.skipped);
  const passed = required.filter((check) => check.ok).length;
  const skipped = checks.length - required.length;
  return {
    required: required.length,
    passed,
    skipped,
    ok: required.length > 0 && required.every((check) => check.ok)
  };
}
