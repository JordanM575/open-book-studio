import type { ReactNode } from "react";
import { useTheme } from "@ai-book-studio/app/hooks/use-theme";

/** Own the normal theme while restoring/choosing a Library, before App owns it. */
export function PreAppTheme({ children }: { children: ReactNode }) {
  useTheme();
  return <>{children}</>;
}
