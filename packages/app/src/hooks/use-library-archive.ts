import { useRef, useState } from "react";

export type LibraryArchiveAction = "export" | "import";

export function useLibraryArchive() {
  const [pending, setPending] = useState<LibraryArchiveAction | null>(null);
  // Reserve synchronously so another click cannot enter before the pending render.
  const lease = useRef<symbol | null>(null);

  function begin(action: LibraryArchiveAction): (() => void) | undefined {
    if (lease.current !== null) return;
    const owner = Symbol(action);
    lease.current = owner;
    setPending(action);
    return () => {
      if (lease.current !== owner) return;
      lease.current = null;
      setPending(null);
    };
  }

  return { pending, begin };
}
