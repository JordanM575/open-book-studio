import { expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { verifyAssets, verifyReceipt, webInventory } from "../../../scripts/native-web-custody.mjs";

test("native web custody rejects stale source, missing or altered packaged bytes and unexpected assets before admission", () => {
  const root = mkdtempSync(join(tmpdir(), "studio-native-web-custody-"));
  try {
    const dist = join(root, "dist");
    const packaged = join(root, "public");
    for (const directory of [dist, packaged]) {
      mkdirSync(join(directory, "assets"), { recursive: true });
      writeFileSync(join(directory, "index.html"), '<script src="./assets/main.js"></script>');
      writeFileSync(join(directory, "assets/main.js"), "synthetic script");
      writeFileSync(join(directory, "assets/main.css"), "synthetic style");
    }
    const identity = {
      commit: "a".repeat(40), tree: "b".repeat(40), embeddedCommit: "a".repeat(12),
      version: "0.1.0", lockSha256: "c".repeat(64)
    };
    const assets = webInventory(dist);
    expect(Object.keys(assets).sort()).toEqual(["assets/main.css", "assets/main.js", "index.html"]);
    const receipt = { schema: 1, source: identity, assets };
    expect(() => verifyReceipt(receipt, identity, webInventory(dist))).not.toThrow();
    expect(() => verifyReceipt(null, identity, webInventory(dist))).toThrow();
    for (const field of ["commit", "tree", "embeddedCommit", "version", "lockSha256"] as const) {
      expect(() => verifyReceipt(receipt, { ...identity, [field]: "stale" }, webInventory(dist))).toThrow();
    }
    // A packaged result must contain both exact generated wrappers, even
    // when all original dist bytes are otherwise present and unchanged.
    expect(() => verifyAssets(assets, webInventory(packaged), true)).toThrow();
    for (const name of ["cordova.js", "cordova_plugins.js"]) writeFileSync(join(packaged, name), "");
    for (const name of ["cordova.js", "cordova_plugins.js"]) {
      rmSync(join(packaged, name));
      expect(() => verifyAssets(assets, webInventory(packaged), true)).toThrow();
      writeFileSync(join(packaged, name), "");
    }
    expect(() => verifyAssets(assets, webInventory(packaged), true)).not.toThrow();
    expect(() => verifyAssets(assets, webInventory(packaged))).toThrow();
    const invalidEmptyDigest = { ...webInventory(packaged), "cordova.js": { bytes: 0, sha256: "0".repeat(64) } };
    expect(() => verifyAssets(assets, invalidEmptyDigest, true)).toThrow();
    for (const name of ["cordova.js", "cordova_plugins.js"]) {
      writeFileSync(join(packaged, name), "unexpected nonempty wrapper");
      expect(() => verifyAssets(assets, webInventory(packaged), true)).toThrow();
      writeFileSync(join(packaged, name), "");
    }
    for (const name of ["capacitor.js", "capacitor_plugins.js"]) {
      writeFileSync(join(packaged, name), "");
      expect(() => verifyAssets(assets, webInventory(packaged), true)).toThrow();
      rmSync(join(packaged, name));
    }
    expect(() => verifyAssets(assets, webInventory(packaged), true)).not.toThrow();
    writeFileSync(join(packaged, "assets/main.js"), "different script");
    expect(() => verifyAssets(assets, webInventory(packaged), true)).toThrow();
    writeFileSync(join(packaged, "assets/main.js"), "synthetic script");
    rmSync(join(packaged, "assets/main.css"));
    expect(() => verifyAssets(assets, webInventory(packaged), true)).toThrow();
    writeFileSync(join(packaged, "assets/main.css"), "synthetic style");
    writeFileSync(join(packaged, "assets/stale.js"), "unreceipted script");
    expect(() => verifyAssets(assets, webInventory(packaged), true)).toThrow();
    rmSync(join(packaged, "assets/stale.js"));
    symlinkSync(join(dist, "assets/main.js"), join(packaged, "linked.js"));
    expect(() => webInventory(packaged)).toThrow();
    rmSync(join(packaged, "linked.js"));
    expect(() => verifyAssets(assets, webInventory(packaged), true)).not.toThrow();
    // If either wrapper is already a receipted dist file, its exact bytes
    // are checked as a normal source asset, not as a generated exemption.
    for (const name of ["cordova.js", "cordova_plugins.js"]) {
      writeFileSync(join(dist, name), "synthetic receipted asset");
      writeFileSync(join(packaged, name), "synthetic receipted asset");
    }
    const distWithWrappers = webInventory(dist);
    expect(() => verifyAssets(distWithWrappers, webInventory(packaged), true)).not.toThrow();
    writeFileSync(join(packaged, "cordova.js"), "");
    expect(() => verifyAssets(distWithWrappers, webInventory(packaged), true)).toThrow();
    for (const name of ["cordova.js", "cordova_plugins.js"]) rmSync(join(dist, name));
    writeFileSync(join(dist, "index.html"), "altered entry point");
    expect(() => verifyReceipt(receipt, identity, webInventory(dist))).toThrow();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
