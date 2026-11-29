import { describe, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { safeArtifactName, writeLiveFailureArtifact } from "../../../scripts/live-artifact";

// Built at runtime so the fixture never puts a key-shaped string into the repository.
function fakeSecret(): string {
  return ["sk", "or-v1", "Q7mZ2vN8pR4sT6xY9aB3cD5eF7gH1jK2"].join("-");
}

describe("live failure artifact writer", () => {
  test("writes redacted JSON that only the author can read", async () => {
    const dir = mkdtempSync(join(tmpdir(), "studio-live-artifact-"));
    const secret = fakeSecret();
    const file = await writeLiveFailureArtifact(dir, "openrouter-2026-01-01.json", {
      provider: "openrouter",
      providerName: "OpenRouter",
      model: null,
      errorClass: "auth",
      providerCode: "auth",
      latencyMs: 12.6,
      requestShape: {
        method: "GET",
        url: "https://openrouter.ai/api/v1/key",
        headers: { authorization: `Bearer ${secret}` }
      },
      message: `the provider rejected ${secret}`,
      httpStatus: 401,
      createdAt: "2026-01-01T00:00:00.000Z"
    });

    const raw = readFileSync(file, "utf8");
    expect(raw).not.toContain(secret);
    const parsed = JSON.parse(raw);
    expect(parsed.kind).toBe("live-provider-check");
    expect(parsed.requestShape.headers.authorization).toBe("[redacted]");
    expect(parsed.latencyMs).toBe(13);
    if (process.platform !== "win32") {
      expect(statSync(file).mode & 0o777).toBe(0o600);
    }
  });

  test("keeps artifact names inside the artifact directory", () => {
    expect(safeArtifactName("../keys/secret.key")).toBe("-keys-secret.key");
    expect(safeArtifactName("a".repeat(200)).length).toBe(80);
  });
});
