export interface VerifyGate {
  name: string;
  run: string[];
}
export declare const TEST_TIMEOUT_MS: number;
export declare function verifyTempRoot(base?: string): string;
export declare const GATES: VerifyGate[];
