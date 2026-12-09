/**
 * Test-only proof of the browser storage transaction contract (spec 010 T023/T026).
 *
 * A write is durable only when IndexedDB fires the transaction's terminal `complete` event. A
 * request's `success` event fires first and says nothing on its own: the transaction can still
 * abort afterwards and roll the request back. The production adapter in
 * `../src/storage/indexeddb.ts` settles on the request, which is the known defect; nothing here
 * changes it. This module lives under `check/` and is imported only by `main.ts`, so the contract
 * helper is never exported to production code.
 */

const DB_NAME = "ai-book-studio-contract-proof";
const DB_VERSION = 1;
const STORE = "contract";

export type TerminalEvent = "request-success" | "request-error" | "complete" | "abort" | "sync-error";

export interface TerminalTrace {
  events: TerminalEvent[];
  requestError: DOMException | null;
  abortError: DOMException | null;
  /** The event the helper settled on. Only `complete` may ever resolve. */
  resolvedOn: "complete" | null;
  settled: boolean;
}

export interface TransactionTerminalOptions<T> {
  trace?: TerminalTrace;
  /**
   * Runs inside the request's own `success` handler, after the event is recorded and before the
   * transaction's terminal event. The abort cases use it to abort a transaction whose request has
   * already succeeded.
   */
  afterRequestSuccess?: (request: IDBRequest<T>, transaction: IDBTransaction) => void;
}

/**
 * The contract under test: register the terminal listeners before queueing work, resolve only on
 * `complete`, and reject on `abort`, on request error, or on a synchronous exception. A request
 * `success` event alone never settles this promise.
 */
export function transactionTerminal<T>(
  db: IDBDatabase,
  storeName: string,
  mode: IDBTransactionMode,
  work: (store: IDBObjectStore) => IDBRequest<T>,
  options: TransactionTerminalOptions<T> = {}
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    let requestSucceeded = false;
    let requestResult: T | undefined;
    const trace = options.trace;

    const settle = (action: () => void): void => {
      if (settled) return;
      settled = true;
      if (trace) trace.settled = true;
      action();
    };

    let transaction: IDBTransaction;
    try {
      transaction = db.transaction(storeName, mode);
    } catch (error) {
      settle(() => reject(error));
      return;
    }

    // Terminal listeners are registered before any work is queued.
    transaction.oncomplete = () => {
      trace?.events.push("complete");
      if (!requestSucceeded) {
        settle(() =>
          reject(
            new DOMException(
              "The transaction completed before its request reported success.",
              "InvalidStateError"
            )
          )
        );
        return;
      }
      settle(() => {
        if (trace) trace.resolvedOn = "complete";
        resolve(requestResult as T);
      });
    };
    transaction.onabort = () => {
      const error =
        transaction.error ??
        new DOMException("The browser storage transaction aborted.", "AbortError");
      if (trace) trace.abortError = error;
      trace?.events.push("abort");
      settle(() => reject(error));
    };

    let request: IDBRequest<T>;
    try {
      request = work(transaction.objectStore(storeName));
    } catch (error) {
      trace?.events.push("sync-error");
      // Preserve the exact synchronous exception (for example DataCloneError) and never
      // relabel it as a commit or as a generic abort.
      settle(() => reject(error));
      try {
        transaction.abort();
      } catch {
        // The transaction may already be aborting because of the same exception.
      }
      return;
    }

    request.onsuccess = () => {
      requestSucceeded = true;
      requestResult = request.result;
      trace?.events.push("request-success");
      options.afterRequestSuccess?.(request, transaction);
    };
    request.onerror = () => {
      const error =
        request.error ?? new DOMException("The browser storage request failed.", "UnknownError");
      if (trace) trace.requestError = error;
      trace?.events.push("request-error");
      // Reject with the request's own error. The transaction aborts next; the settled guard
      // keeps that generic terminal event from replacing this error.
      settle(() => reject(error));
    };
  });
}

function deleteContractDatabase(): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const request = indexedDB.deleteDatabase(DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () =>
      reject(request.error ?? new Error("The contract proof database could not be removed."));
    request.onblocked = () =>
      reject(new Error("The contract proof database is still open in another connection."));
  });
}

function openContractDatabase(): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, DB_VERSION);
    request.onupgradeneeded = () => {
      if (!request.result.objectStoreNames.contains(STORE)) request.result.createObjectStore(STORE);
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("The contract proof database could not be opened."));
    request.onblocked = () =>
      reject(new Error("The contract proof database is blocked by another tab."));
  });
}

function emptyTrace(): TerminalTrace {
  return { events: [], requestError: null, abortError: null, resolvedOn: null, settled: false };
}

function errorName(error: unknown): string {
  if (error instanceof DOMException) return error.name;
  if (error instanceof Error) return error.name;
  return typeof error;
}

/**
 * Run the proof through the harness' own `check` recorder. Every case throws on a contract
 * violation, so the harness fails if the terminal event is not observed.
 */
export async function runTransactionContractProof(
  check: (name: string, work: () => Promise<string>) => Promise<void>
): Promise<void> {
  if (typeof indexedDB === "undefined") {
    await check("IndexedDB contract: the proof requires IndexedDB", async () => {
      throw new Error("This browser does not offer IndexedDB, so the terminal contract cannot be proven.");
    });
    return;
  }

  await check("IndexedDB contract: the proof database resets", async () => {
    await deleteContractDatabase();
    return "stale proof database removed";
  });

  let db: IDBDatabase;
  try {
    db = await openContractDatabase();
  } catch (error) {
    await check("IndexedDB contract: the proof database opens", async () => {
      throw error;
    });
    return;
  }

  const runId = crypto.randomUUID();
  const key = (name: string): string => `proof:${runId}:${name}`;

  const read = (name: string): Promise<unknown> =>
    transactionTerminal<unknown>(db, STORE, "readonly", (store) => store.get(key(name)));
  const commit = (name: string, value: unknown): Promise<IDBValidKey> =>
    transactionTerminal<IDBValidKey>(db, STORE, "readwrite", (store) => store.put(value, key(name)));

  await check("IndexedDB contract: request success precedes complete and resolves on complete", async () => {
    const trace = emptyTrace();
    let pendingAtRequestSuccess: boolean | null = null;
    const value = { label: "delayed-complete", at: runId };
    await transactionTerminal<IDBValidKey>(
      db,
      STORE,
      "readwrite",
      (store) => store.put(value, key("delayed")),
      {
        trace,
        afterRequestSuccess: () => {
          pendingAtRequestSuccess = trace.settled === false && trace.resolvedOn === null;
        }
      }
    );
    if (pendingAtRequestSuccess !== true) {
      throw new Error("The helper settled during request success, before the terminal event.");
    }
    if (trace.events.join(">") !== "request-success>complete") {
      throw new Error(`Unexpected event order: ${trace.events.join(">") || "none"}`);
    }
    if (trace.resolvedOn !== "complete") throw new Error("The helper did not resolve on complete.");
    const stored = await read("delayed");
    if (!stored || (stored as { label?: string }).label !== "delayed-complete") {
      throw new Error("The committed value was not readable after complete.");
    }
    return "request-success → complete · resolved on complete";
  });

  await check("IndexedDB contract: abort after request success rejects and keeps the prior value", async () => {
    await commit("abort-put", "prior");
    const trace = emptyTrace();
    let rejected: unknown = null;
    try {
      await transactionTerminal<IDBValidKey>(
        db,
        STORE,
        "readwrite",
        (store) => store.put("replaced", key("abort-put")),
        {
          trace,
          afterRequestSuccess: (_request, transaction) => transaction.abort()
        }
      );
    } catch (error) {
      rejected = error;
    }
    if (rejected === null) {
      throw new Error("The helper resolved even though the transaction aborted after request success.");
    }
    if (rejected !== trace.abortError) {
      throw new Error(`The abort did not surface the terminal error (${errorName(rejected)}).`);
    }
    if (trace.events.join(">") !== "request-success>abort") {
      throw new Error(`Unexpected event order: ${trace.events.join(">") || "none"}`);
    }
    if ((await read("abort-put")) !== "prior") {
      throw new Error("The aborted put changed the stored value.");
    }
    return `request-success → abort · ${errorName(rejected)} · prior value kept`;
  });

  await check("IndexedDB contract: a same-value put followed by abort is not committed", async () => {
    await commit("same-value", "unchanged");
    const trace = emptyTrace();
    let rejected: unknown = null;
    try {
      await transactionTerminal<IDBValidKey>(
        db,
        STORE,
        "readwrite",
        (store) => store.put("unchanged", key("same-value")),
        {
          trace,
          afterRequestSuccess: (_request, transaction) => transaction.abort()
        }
      );
    } catch (error) {
      rejected = error;
    }
    if (rejected === null) {
      throw new Error("The helper reported a same-value put as committed despite the abort.");
    }
    if (trace.events.join(">") !== "request-success>abort") {
      throw new Error(`Unexpected event order: ${trace.events.join(">") || "none"}`);
    }
    if ((await read("same-value")) !== "unchanged") {
      throw new Error("The aborted same-value put changed the stored value.");
    }
    return `request-success → abort · ${errorName(rejected)} · prior value kept`;
  });

  await check("IndexedDB contract: a delete followed by abort rejects and keeps the key", async () => {
    await commit("delete-key", "still here");
    const trace = emptyTrace();
    let rejected: unknown = null;
    try {
      await transactionTerminal<undefined>(
        db,
        STORE,
        "readwrite",
        (store) => store.delete(key("delete-key")),
        {
          trace,
          afterRequestSuccess: (_request, transaction) => transaction.abort()
        }
      );
    } catch (error) {
      rejected = error;
    }
    if (rejected === null) {
      throw new Error("The helper reported a delete as committed despite the abort.");
    }
    if (trace.events.join(">") !== "request-success>abort") {
      throw new Error(`Unexpected event order: ${trace.events.join(">") || "none"}`);
    }
    if ((await read("delete-key")) !== "still here") {
      throw new Error("The aborted delete removed the key.");
    }
    return `request-success → abort · ${errorName(rejected)} · key kept`;
  });

  await check("IndexedDB contract: the original request error is preserved", async () => {
    await commit("request-error", "existing");
    const trace = emptyTrace();
    let rejected: unknown = null;
    try {
      // `add` on an existing out-of-line key fails with ConstraintError.
      await transactionTerminal<IDBValidKey>(
        db,
        STORE,
        "readwrite",
        (store) => store.add("duplicate", key("request-error")),
        { trace }
      );
    } catch (error) {
      rejected = error;
    }
    if (rejected === null) throw new Error("The request error was reported as a commit.");
    if (rejected !== trace.requestError) {
      throw new Error("The helper replaced the original request error.");
    }
    if (errorName(rejected) !== "ConstraintError") {
      throw new Error(`Unexpected request error: ${errorName(rejected)}`);
    }
    if (trace.events.includes("complete") || !trace.events.includes("request-error")) {
      throw new Error(`Unexpected event trail: ${trace.events.join(">") || "none"}`);
    }
    return `request-error · ${errorName(rejected)} · original error preserved`;
  });

  await check("IndexedDB contract: a synchronous DataCloneError is preserved", async () => {
    const trace = emptyTrace();
    let thrown: unknown = null;
    let rejected: unknown = null;
    try {
      await transactionTerminal<IDBValidKey>(
        db,
        STORE,
        "readwrite",
        (store) => {
          try {
            return store.put(() => undefined, key("clone-error"));
          } catch (error) {
            thrown = error;
            throw error;
          }
        },
        { trace }
      );
    } catch (error) {
      rejected = error;
    }
    if (rejected === null) throw new Error("An uncloneable value was reported as committed.");
    if (rejected !== thrown) throw new Error("The synchronous exception identity was not preserved.");
    if (errorName(rejected) !== "DataCloneError") {
      throw new Error(`Unexpected synchronous error: ${errorName(rejected)}`);
    }
    if (!trace.events.includes("sync-error") || trace.events.includes("complete")) {
      throw new Error(`Unexpected event trail: ${trace.events.join(">") || "none"}`);
    }
    if ((await read("clone-error")) !== undefined) {
      throw new Error("The uncloneable value was written.");
    }
    return "sync-error · DataCloneError · original exception preserved";
  });

  await check("IndexedDB contract: a fresh transaction commits immediately after an abort", async () => {
    let aborted = false;
    try {
      await transactionTerminal<IDBValidKey>(
        db,
        STORE,
        "readwrite",
        (store) => store.put("poison", key("next-commit")),
        { afterRequestSuccess: (_request, transaction) => transaction.abort() }
      );
    } catch (error) {
      aborted = errorName(error) === "AbortError";
    }
    if (!aborted) throw new Error("The preparatory attempt did not abort as expected.");
    const trace = emptyTrace();
    await transactionTerminal<IDBValidKey>(
      db,
      STORE,
      "readwrite",
      (store) => store.put("fresh", key("next-commit")),
      { trace }
    );
    if (trace.resolvedOn !== "complete") throw new Error("The fresh transaction did not complete.");
    if ((await read("next-commit")) !== "fresh") {
      throw new Error("The fresh transaction did not commit its value.");
    }
    return "abort → fresh complete · new value read back";
  });

  await check("IndexedDB contract: the proof database is removed", async () => {
    db.close();
    await deleteContractDatabase();
    return "proof database removed";
  });

  try {
    db.close();
    await deleteContractDatabase();
  } catch (error) {
    // The cleanup check already reported the exact failure; this is only a best-effort release.
    void error;
  }
}
