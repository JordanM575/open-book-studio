export interface NativeWebIdentity {
  commit: string;
  tree: string;
  embeddedCommit: string;
  version: string;
  lockSha256: string;
}

export type NativeWebAssets = Record<string, { bytes: number; sha256: string }>;
export function webInventory(directory: string): NativeWebAssets;
export function verifyAssets(expected: NativeWebAssets, actual: NativeWebAssets, packaged?: boolean): void;
export function verifyReceipt(receipt: unknown, identity: NativeWebIdentity, assets: NativeWebAssets): void;
