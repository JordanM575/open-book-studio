export declare function safeToken(value: unknown, max?: number): string;
export declare function safeArtifactName(kind: string, index: number, filename: string): string;
export declare function redactText(value: unknown, maxBytes?: number, maxLines?: number): string;
export declare function binaryIsSafe(bytes: Uint8Array): boolean;
export declare function archiveIsSafe(bytes: Uint8Array): boolean;
export declare function runGate(argv: string[], logDir?: string): Promise<number>;
export declare function collect(options?: {
  logsDir?: string;
  artifactsDir?: string;
  outDir?: string;
}): Promise<{ gates: number; artifacts: number; bytes: number; skipped: number }>;
