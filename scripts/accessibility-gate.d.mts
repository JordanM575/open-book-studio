export declare const FAILING_IMPACTS: string[];
export declare const EDITOR_FOCUS_LIMIT: number;
export declare const COMPOSER_FOCUS_LIMIT: number;
export declare const TRAP_WINDOW: number;
export declare function reachFrom(stops: readonly string[], match: (stop: string) => boolean): {
  reached: boolean;
  stops: number;
};
export declare function focusTrapped(stops: readonly string[], window?: number): boolean;
export interface AxeGateViolation {
  impact?: string;
  id: string;
  help: string;
  nodes?: Array<{ target?: string[] }>;
}
export declare function summarizeAxe(violations: AxeGateViolation[] | null | undefined): {
  failing: AxeGateViolation[];
  reported: AxeGateViolation[];
};
