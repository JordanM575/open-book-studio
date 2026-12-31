import { type FormEvent, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { CheckCircle2, ExternalLink, KeyRound, Loader2, Monitor, Moon, Sun, Trash2 } from "lucide-react";
import type { BuildMetadata } from "@ai-book-studio/core/build";
import { BROWSER_CREDENTIAL_DISCLOSURE } from "@ai-book-studio/core/providers/credentials";
import { OPENROUTER_KEYS_PAGE_URL } from "@ai-book-studio/core/providers/links";
import type { ConnectionSummary, CredentialStatus, ModelInfo, ProviderDescription, ProviderErrorCode, ProviderId } from "@ai-book-studio/core/providers/types";
import { providerStatus, type ProviderLastCheck } from "@ai-book-studio/core/providers/status";
import type { SyncSettings, VoicePreferences, VoiceSpeakers } from "@ai-book-studio/core/ipc";
import type { StorageSummary } from "@ai-book-studio/core/library/storage";
import { browserAvailabilityCopy } from "@ai-book-studio/core/providers/registry";
import { speechModels } from "@ai-book-studio/core/providers/speech";
import { ttsModels } from "@ai-book-studio/core/providers/tts";
import { Button } from "@ai-book-studio/ui/button";
import { Badge } from "@ai-book-studio/ui/components/badge";
import { NativeSelect, NativeSelectOption } from "@ai-book-studio/ui/components/native-select";
import { Dialog, DialogContent, DialogFooter } from "@ai-book-studio/ui/dialog";
import { SyncSection } from "./SyncSection";
import { OpenSourceLicenses } from "./LicensesDialog";
import { must } from "../lib/utils";
import type { ThemeChoice } from "../hooks/use-theme";

export type SettingsSection = "appearance" | "providers" | "library";

const SETTINGS_DESTINATIONS = [
  { id: "appearance", label: "Appearance" },
  { id: "providers", label: "Provider connections" },
  { id: "connections", label: "Your connections" },
  { id: "voice", label: "Voice" },
  { id: "otherProviders", label: "Other providers" },
  { id: "addKey", label: "Add a key" },
  { id: "library", label: "Library" },
  { id: "about", label: "About" }
] as const;
type SettingsDestination = (typeof SETTINGS_DESTINATIONS)[number]["id"];

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onCloseAutoFocus?: ((event: Event) => void) | undefined;
  moreFocusEpoch?: number | undefined;
  agentFocusEpoch?: number | undefined;
  onNotice: (error: unknown) => void;
  theme: { choice: ThemeChoice; set: (choice: ThemeChoice) => void };
  libraryRoot?: string;
  storage?: StorageSummary | undefined;
  deviceName?: string | null | undefined;
  /** Run a drift scan and report whether it found anything to review. */
  onCheckForChanges?: (() => Promise<{ dirty: boolean }>) | undefined;
  /** Open on a particular section; reconnect uses "providers". */
  section?: SettingsSection | undefined;
  /** Tell the workspace when a saved voice choice or connection may have changed. */
  onVoiceConfigurationChanged?: (() => void) | undefined;
}

const PROVIDER_ERROR_CODES: readonly ProviderErrorCode[] = [
  "auth",
  "permission",
  "rate-limit",
  "quota",
  "context",
  "refusal",
  "offline",
  "invalid-request",
  "not-found",
  "unsupported",
  "unknown"
];

/** Narrows a bridge error code to the provider vocabulary, without inventing a cause. */
function toProviderErrorCode(code: string): ProviderErrorCode {
  return PROVIDER_ERROR_CODES.includes(code as ProviderErrorCode) ? (code as ProviderErrorCode) : "unknown";
}

function checkedTime(checkedAt: string): string {
  return new Date(checkedAt).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
}

/**
 * One connection's health from the author's last explicit Test. The check time is volatile:
 * it exists only for this Settings session and Settings never probes on its own (D-161).
 */
function ConnectionStatusLine({ check }: { check: ProviderLastCheck | undefined }) {
  const status = providerStatus({ configured: true, lastCheck: check ?? null });
  return (
    <>
      <p className="mt-0.5 text-(length:--text-caption-size) text-muted-foreground" data-testid="connection-status">
        {/* No Test this session says nothing about the key, so it is not a warning (D-161). */}
        {check ? status.label : "Saved"}
        {status.checkedAt ? ` · checked ${checkedTime(status.checkedAt)}` : " · not checked yet"}
      </p>
      {check && status.state !== "connected" ? (
        <p className="mt-0.5 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground">
          {status.message}
        </p>
      ) : null}
    </>
  );
}

/**
 * Voice availability from configured capability only. Voice is never probed, so there is
 * no check time here — only whether dictation and read-aloud have a connection (D-161).
 */
function VoiceStatus({
  voice,
  preferences,
  connections
}: {
  voice: { speakers: VoiceSpeakers | null } | null;
  preferences: VoicePreferences | null;
  connections: ConnectionSummary[] | null;
}) {
  if (voice === null) {
    return (
      <p className="mt-2 text-(length:--text-subheadline-size) text-muted-foreground" data-testid="voice-status">
        Reading voice…
      </p>
    );
  }
  const output = voice.speakers?.available === true;
  const inputConnection = connections?.find((connection) => connection.id === preferences?.transcription.connectionId);
  const input = Boolean(inputConnection && speechModels(inputConnection.provider).some((choice) => choice.id === preferences?.transcription.model));
  const inputSelected = Boolean(preferences?.transcription.connectionId);
  return (
    <div data-testid="voice-status">
      <p className="mt-2 text-(length:--text-subheadline-size) text-muted-foreground">
        {voice.speakers?.unavailable
          ? "The selected speaking connection is unavailable or its model or voice is no longer supported."
          : output
          ? `Read-aloud is available${voice.speakers?.connectionLabel ? ` through ${voice.speakers.connectionLabel}` : ""}.`
          : "Read-aloud is not set up."}{" "}
        {input
          ? `Dictation is set to ${inputConnection?.label ?? "this connection"}.`
          : inputSelected
            ? "The selected transcription connection is unavailable or its model is no longer supported."
            : "Dictation is not set up."}
      </p>
      <p className="mt-1 text-(length:--text-caption-size) text-muted-foreground">
        Voice is never tested automatically, so there is no check time here.
      </p>
    </div>
  );
}

const THEMES: Array<{ id: ThemeChoice; label: string; icon: typeof Sun }> = [
  { id: "system", label: "System", icon: Monitor },
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon }
];

export function SettingsDialog({ open, onOpenChange, onCloseAutoFocus, moreFocusEpoch, agentFocusEpoch, onNotice, theme, libraryRoot, storage, deviceName, onCheckForChanges, section, onVoiceConfigurationChanged }: Props) {
  const [syncSettings, setSyncSettings] = useState<SyncSettings | null>(null);
  const [syncUnsupported, setSyncUnsupported] = useState(false);
  const [syncBusy, setSyncBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setSyncSettings(null);
    setSyncUnsupported(false);
    void (async () => {
      try {
        setSyncSettings(await must(window.studio.sync.settings()));
      } catch {
        // Shells without a scan interval (the browser build) hide the editor, not the section.
        setSyncUnsupported(true);
      }
    })();
  }, [open]);

  const saveSyncInterval = useCallback(
    async (minutes: number) => {
      setSyncBusy(true);
      try {
        setSyncSettings(await must(window.studio.sync.updateSettings({ checkIntervalMinutes: minutes })));
      } finally {
        setSyncBusy(false);
      }
    },
    []
  );

  const checkForChanges = useCallback(async () => {
    if (!onCheckForChanges) return { dirty: false };
    return onCheckForChanges();
  }, [onCheckForChanges]);
  const appearanceRef = useRef<HTMLElement>(null);
  const providersRef = useRef<HTMLElement>(null);
  const libraryRef = useRef<HTMLElement>(null);
  const connectionsRef = useRef<HTMLElement>(null);
  const voiceRef = useRef<HTMLElement>(null);
  const otherProvidersRef = useRef<HTMLElement>(null);
  const addKeyRef = useRef<HTMLElement>(null);
  const aboutRef = useRef<HTMLElement>(null);
  const [jumpDestination, setJumpDestination] = useState<SettingsDestination>(section ?? "appearance");
  const pendingDestinationFocus = useRef<{ timer: number } | null>(null);
  const cancelDestinationFocus = useCallback(() => {
    const pending = pendingDestinationFocus.current;
    pendingDestinationFocus.current = null;
    if (pending) window.clearTimeout(pending.timer);
  }, []);
  const jumpToSection = (destination: SettingsDestination) => {
    cancelDestinationFocus();
    const target = {
      appearance: appearanceRef, providers: providersRef, connections: connectionsRef,
      voice: voiceRef, otherProviders: otherProvidersRef, addKey: addKeyRef,
      library: libraryRef, about: aboutRef
    }[destination].current;
    target?.scrollIntoView({ block: "start" });
    target?.focus({ preventScroll: true });
  };
  const [liveStorage, setLiveStorage] = useState<StorageSummary | undefined>(storage);
  const [build, setBuild] = useState<BuildMetadata | null>(null);
  const browserBuild = (build?.target ?? window.studio?.platform) === "web";
  const browserConnectionStorage = browserBuild ? build?.capabilities.find((capability) => capability.id === "providers.connections") : undefined;

  // The summary is a snapshot on LibraryInfo; ask the live library when the dialog opens so a
  // just-confirmed save shows its new time instead of the value from page load.
  useEffect(() => {
    if (!open) return;
    setLiveStorage(storage);
    void (async () => {
      try {
        const info = await window.studio.library.current();
        if (info.ok && info.data?.storage) setLiveStorage(info.data.storage);
      } catch {
        // Keep the passed summary; this only sharpens the displayed time.
      }
    })();
  }, [open, storage]);

  useEffect(() => {
    if (!open) return;
    void (async () => {
      try {
        setBuild(await must(window.studio.app.info()));
      } catch {
        setBuild(null);
      }
    })();
  }, [open]);

  useLayoutEffect(() => {
    cancelDestinationFocus();
    if (!open) return;
    setJumpDestination(section ?? "appearance");
    if (!section) return;
    const destination = section === "appearance" ? appearanceRef : section === "providers" ? providersRef : libraryRef;
    // Radix mounts the content on open. The delayed contextual entry belongs
    // to this visit only, and never overrides a newer author interaction.
    const initialTarget = destination.current;
    const initialOwner = initialTarget?.closest('[data-testid="settings-dialog"][data-slot="dialog-content"][data-state="open"]');
    const pending = { timer: 0 };
    pendingDestinationFocus.current = pending;
    pending.timer = window.setTimeout(() => {
      if (pendingDestinationFocus.current !== pending) return;
      pendingDestinationFocus.current = null;
      const target = destination.current;
      const owner = target?.closest<HTMLElement>('[data-testid="settings-dialog"][data-slot="dialog-content"][data-state="open"]');
      if (!target?.isConnected || (initialTarget && target !== initialTarget) || !owner?.isConnected || (initialOwner && owner !== initialOwner) ||
        owner.closest('[inert],[aria-hidden="true"]') || owner.ownerDocument.querySelectorAll('[data-testid="settings-dialog"]').length !== 1 ||
        owner.ownerDocument.querySelector('[data-testid="settings-dialog"]') !== owner) return;
      const active = owner.ownerDocument.activeElement;
      if (active !== owner.ownerDocument.body && !owner.contains(active)) return;
      target.scrollIntoView({ block: "start" });
      target.focus({ preventScroll: true });
    }, 80);
    return cancelDestinationFocus;
  }, [open, section, cancelDestinationFocus]);
  const [providers, setProviders] = useState<ProviderDescription[]>([]);
  const [connections, setConnections] = useState<ConnectionSummary[] | null>(null);
  const [waiting, setWaiting] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  type ConnectionPort = typeof window.studio.connections;
  type RemovalLedger = { pending: Map<string, ConnectionOperation>; retired: Map<string, ConnectionOperation> };
  type RemovalOwner = { libraryRoot: string | undefined; read: number; port: ConnectionPort; ledger: RemovalLedger };
  type RemovalVisit = { owner: RemovalOwner; connections: ConnectionSummary[] };
  type ConnectionOperation = { visit: RemovalVisit; connection: ConnectionSummary };
  const connectionPort = window.studio?.connections ?? null;
  // Connections belong to the bridge's credential store, not a library. This retained
  // Settings instance carries exact pending/acknowledged IDs only across the same port.
  const removalLedgers = useRef(new WeakMap<ConnectionPort, RemovalLedger>());
  const committedRemovalOwner = useRef<RemovalOwner | null>(null);
  const [listedOwner, setListedOwner] = useState<RemovalOwner | null>(null);
  const [retiredRows, setRetiredRows] = useState<ReadonlySet<string>>(() => new Set());
  const busyOperation = useRef<ConnectionOperation | null>(null);
  // Removal owns a separate exact pending row until acknowledgement, even if another
  // row becomes the most recent Test/Models operation.
  const [pendingRemoveRows, setPendingRemoveRows] = useState<ReadonlySet<string>>(() => new Set());
  type RemovalIntent = { visit: RemovalVisit; connection: ConnectionSummary };
  const [removalVisit, setRemovalVisit] = useState<RemovalVisit | null>(null);
  const committedRemovalVisit = useRef<RemovalVisit | null>(null);
  const [removing, setRemoving] = useState<RemovalIntent | null>(null);
  const pendingRemoval = useRef<RemovalIntent | null>(null);
  const latestRemovalIntent = useRef<RemovalIntent | null>(null);
  const [result, setResult] = useState<Record<string, string>>({});
  const [models, setModels] = useState<Record<string, ModelInfo[]>>({});
  /** The author's last explicit Test per connection. Volatile: cleared whenever Settings opens. */
  const [checks, setChecks] = useState<Record<string, ProviderLastCheck>>({});
  const [voice, setVoice] = useState<{ speakers: VoiceSpeakers | null } | null>(null);
  const [voicePreferences, setVoicePreferences] = useState<VoicePreferences | null>(null);
  const [voicePreferencesSupported, setVoicePreferencesSupported] = useState(false);
  const [savingVoicePreferences, setSavingVoicePreferences] = useState(false);
  const [storageAvailable, setStorageAvailable] = useState<boolean | null>(null);
  const connectionsUnavailable = storageAvailable === false || browserConnectionStorage?.available === false;
  const [credentialStatus, setCredentialStatus] = useState<CredentialStatus | null>(null);
  const [checkingKeychain, setCheckingKeychain] = useState(false);
  const connectBlocked = connectionsUnavailable || (browserBuild && (storageAvailable !== true || checkingKeychain));
  const storageVisit = useRef<{ read: number } | null>(null);
  const [keyProvider, setKeyProvider] = useState<ProviderId>("openai");
  const [keySecret, setKeySecret] = useState("");
  const [keyLabel, setKeyLabel] = useState("");
  const [keyBaseUrl, setKeyBaseUrl] = useState("");
  const [addingKey, setAddingKey] = useState(false);
  const [keyResult, setKeyResult] = useState<string | null>(null);
  // A successful removal is an observed fact even if its refresh cannot own the current
  // UI. Project that row out locally, without replacing the list or retiring other intents.
  const visibleConnections = listedOwner ? connections?.filter((connection) => !retiredRows.has(connection.id)) ?? null : null;
  const displayedVoice = !listedOwner ? null : voice?.speakers?.connectionId && retiredRows.has(voice.speakers.connectionId)
    ? { speakers: { ...voice.speakers, available: false, unavailable: true } }
    : voice;
  const transcriptionConnections = (visibleConnections ?? []).filter((connection) => speechModels(connection.provider).length > 0);
  const speakingConnections = (visibleConnections ?? []).filter((connection) => ttsModels(connection.provider).length > 0);
  const selectedTranscriptionConnection = visibleConnections?.find(
    (connection) => connection.id === voicePreferences?.transcription.connectionId
  );
  const selectedSpeakingConnection = visibleConnections?.find(
    (connection) => connection.id === voicePreferences?.speaking.connectionId
  );
  const transcriptionChoices = selectedTranscriptionConnection
    ? speechModels(selectedTranscriptionConnection.provider)
    : [];
  const speakingChoices = selectedSpeakingConnection
    ? ttsModels(selectedSpeakingConnection.provider)
    : [];
  const selectedSpeakingModel = speakingChoices.find((choice) => choice.id === voicePreferences?.speaking.model);

  // Async UI results belong to the committed open/library owner, independently of a
  // displayed list replacement. An old successful removal still notifies configuration.
  useLayoutEffect(() => {
    let ledger = connectionPort ? removalLedgers.current.get(connectionPort) : undefined;
    if (connectionPort && !ledger) {
      ledger = { pending: new Map(), retired: new Map() };
      removalLedgers.current.set(connectionPort, ledger);
    }
    committedRemovalOwner.current = open && connectionPort && ledger ? { libraryRoot, read: 0, port: connectionPort, ledger } : null;
    busyOperation.current = null;
    latestRemovalIntent.current = null;
    setBusy(null);
    setPendingRemoveRows(new Set(ledger?.pending.keys() ?? []));
    setRetiredRows(new Set(ledger?.retired.keys() ?? []));
    setListedOwner(null);
    return () => {
      committedRemovalOwner.current = null;
      busyOperation.current = null;
      latestRemovalIntent.current = null;
    };
  }, [open, libraryRoot, connectionPort]);

  // A confirmation belongs to one committed Settings visit and displayed connection list.
  // Keeping the same saved ID across close/reopen or owner/list replacement is not authority.
  useLayoutEffect(() => {
    const owner = committedRemovalOwner.current;
    const visit = owner && open && owner.libraryRoot === libraryRoot && owner.port === connectionPort &&
      listedOwner === owner && connections ? { owner, connections } : null;
    committedRemovalVisit.current = visit;
    pendingRemoval.current = null;
    setRemovalVisit(visit);
    setRemoving(null);
    return () => {
      committedRemovalVisit.current = null;
      pendingRemoval.current = null;
    };
  }, [open, libraryRoot, connectionPort, connections, listedOwner]);

  useLayoutEffect(() => {
    if (!browserBuild) return;
    storageVisit.current = open ? { read: 0 } : null;
    setStorageAvailable(null);
    setCredentialStatus(null);
    setCheckingKeychain(false);
    return () => { storageVisit.current = null; };
  }, [browserBuild, open]);

  const refresh = useCallback(async (stillCurrent?: () => boolean) => {
    const owner = committedRemovalOwner.current;
    if (!owner || owner.port !== window.studio?.connections || (stillCurrent && !stillCurrent())) return;
    const ownerRead = ++owner.read;
    const retiredBeforeRead = new Map(owner.ledger.retired);
    const visit = storageVisit.current;
    const read = visit ? ++visit.read : 0;
    const isCurrent = () => owner === committedRemovalOwner.current && owner.port === window.studio?.connections &&
      ownerRead === owner.read && (!stillCurrent || stillCurrent()) &&
      (!browserBuild || (visit !== null && visit === storageVisit.current && read === visit.read));
    if (!isCurrent()) return;
    // Check times are volatile: a fresh open forgets every previous explicit Test.
      setChecks({});
      setVoice(null);
      setVoicePreferences(null);
      setVoicePreferencesSupported(false);
    try {
      const [providerList, connectionResult, status] = await Promise.all([
        must(window.studio.providers.list()),
        owner.port.list(),
        must(owner.port.status())
      ]);
      if (!isCurrent()) return;
      setProviders(providerList);
      setCredentialStatus(status);
      setStorageAvailable(status.available);
      if (!connectionResult.ok && (!browserBuild || status.available)) {
        throw new Error(connectionResult.error.message);
      }
      if (connectionResult.ok) {
        // Only an actually current list started after the exact ACK may supersede it.
        // A pre-ACK read can disclose the other current rows, but not revive that ID.
        for (const [id, receipt] of retiredBeforeRead) {
          if (owner.ledger.retired.get(id) === receipt) owner.ledger.retired.delete(id);
        }
        setRetiredRows(new Set(owner.ledger.retired.keys()));
      }
      setConnections(connectionResult.ok ? connectionResult.data : []);
      setListedOwner(owner);
      // Voice availability is read, never probed: these calls inspect configured
      // capability and credential metadata, and carry no check time.
      try {
        if (window.studio.voice) {
          const speakers = await window.studio.voice.speakers();
          if (!isCurrent()) return;
          const settings = await window.studio.voice.settings();
          if (!isCurrent()) return;
          if (speakers.ok && settings.ok) {
            setVoice({ speakers: speakers.data });
            setVoicePreferences(settings.data);
            setVoicePreferencesSupported(true);
            return;
          }
        }
      } catch {
        // Voice stays "not set up" below when it cannot be read.
      }
      if (isCurrent()) setVoice({ speakers: null });
    } catch (error) {
      if (!isCurrent()) return;
      onNotice(error);
      setConnections([]);
      setListedOwner(owner);
      if (browserBuild) setStorageAvailable(false);
    }
  }, [browserBuild, onNotice]);

  const saveVoicePreferences = useCallback(async (preferences: VoicePreferences): Promise<void> => {
    setSavingVoicePreferences(true);
    try {
      setVoicePreferences(await must(window.studio.voice.updateSettings(preferences)));
      onVoiceConfigurationChanged?.();
      const currentSpeakers = await window.studio.voice.speakers();
      if (currentSpeakers.ok) {
        setVoice((current) => current ? { ...current, speakers: currentSpeakers.data } : current);
      }
    } catch (error) {
      onNotice(error);
    } finally {
      setSavingVoicePreferences(false);
    }
  }, [onNotice, onVoiceConfigurationChanged]);

  const checkKeychain = async (): Promise<void> => {
    const visit = storageVisit.current;
    const read = visit ? ++visit.read : 0;
    const isCurrent = () => !browserBuild || (visit !== null && visit === storageVisit.current && read === visit.read);
    setCheckingKeychain(true);
    try {
      const status = await must(window.studio.connections.check());
      if (!isCurrent()) return;
      setCredentialStatus(status);
      setStorageAvailable(status.available);
    } catch (error) {
      if (isCurrent()) onNotice(error);
    } finally {
      if (!browserBuild || visit === storageVisit.current) setCheckingKeychain(false);
    }
  };

  useEffect(() => {
    const owner = committedRemovalOwner.current;
    if (open && owner && owner.libraryRoot === libraryRoot && owner.port === connectionPort) void refresh();
  }, [open, libraryRoot, connectionPort, refresh]);

  const connect = async (): Promise<void> => {
    if (connectBlocked || waiting) return;
    setWaiting(true);
    setResult((current) => ({ ...current, openrouter: "" }));
    try {
      await must(window.studio.connections.startOpenRouter());
      onVoiceConfigurationChanged?.();
      await refresh();
      setResult((current) => ({
        ...current,
        openrouter:
          browserBuild
            ? "Connected. Your key is in this browser's origin storage."
            : "Connected. Your key is in this computer's protected storage."
      }));
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (!/cancel/i.test(message)) onNotice(error);
    } finally {
      setWaiting(false);
    }
  };

  const cancel = async (): Promise<void> => {
    try {
      await must(window.studio.connections.cancelOpenRouter());
    } catch (error) {
      onNotice(error);
    } finally {
      setWaiting(false);
    }
  };

  const beginConnectionOperation = (connection: ConnectionSummary): ConnectionOperation | null => {
    if (!open || !removalVisit || committedRemovalVisit.current !== removalVisit ||
        committedRemovalOwner.current !== removalVisit.owner || removalVisit.owner.libraryRoot !== libraryRoot ||
        removalVisit.owner.port !== window.studio?.connections || !removalVisit.connections.includes(connection) ||
        busyOperation.current?.connection.id === connection.id || removalVisit.owner.ledger.pending.has(connection.id) ||
        removalVisit.owner.ledger.retired.has(connection.id)) return null;
    const operation = { visit: removalVisit, connection };
    busyOperation.current = operation;
    setBusy(connection.id);
    return operation;
  };
  const isCurrentConnectionOperation = (operation: ConnectionOperation) =>
    committedRemovalOwner.current === operation.visit.owner && operation.visit.owner.port === window.studio?.connections &&
      committedRemovalVisit.current === operation.visit;
  const finishConnectionOperation = (operation: ConnectionOperation) => {
    if (busyOperation.current !== operation) return;
    busyOperation.current = null;
    setBusy(null);
  };

  const test = async (connection: ConnectionSummary): Promise<void> => {
    const operation = beginConnectionOperation(connection);
    if (!operation) return;
    try {
      // Read the envelope directly so a failure keeps its structured provider code;
      // must() would discard it and leave only the message.
      const response = await window.studio.connections.test(connection.id);
      if (!isCurrentConnectionOperation(operation)) return;
      const checkedAt = new Date().toISOString();
      if (response.ok) {
        setChecks((current) => ({ ...current, [connection.id]: { status: "success", checkedAt } }));
        setResult((current) => ({ ...current, [connection.id]: response.data.message }));
      } else {
        setChecks((current) => ({
          ...current,
          [connection.id]: {
            status: "failure",
            checkedAt,
            error: { code: toProviderErrorCode(response.error.code), message: response.error.message }
          }
        }));
        setResult((current) => {
          const next = { ...current };
          delete next[connection.id];
          return next;
        });
      }
    } catch (error) {
      if (isCurrentConnectionOperation(operation)) onNotice(error);
    } finally {
      finishConnectionOperation(operation);
    }
  };

  const loadModels = async (connection: ConnectionSummary): Promise<void> => {
    const operation = beginConnectionOperation(connection);
    if (!operation) return;
    try {
      const catalogue = await must(window.studio.providers.models(connection.id));
      if (!isCurrentConnectionOperation(operation)) return;
      setModels((current) => ({ ...current, [connection.id]: catalogue.models }));
      setResult((current) => ({
        ...current,
        [connection.id]: `${catalogue.models.length} models available${catalogue.fetchedAt ? "" : ""}.`
      }));
    } catch (error) {
      if (isCurrentConnectionOperation(operation)) {
        const message = error instanceof Error ? error.message : String(error);
        setResult((current) => ({ ...current, [connection.id]: message }));
      }
    } finally {
      finishConnectionOperation(operation);
    }
  };

  const addKey = async (event: FormEvent): Promise<void> => {
    event.preventDefault();
    const secret = keySecret.trim();
    if (secret.length < 8) return;
    setAddingKey(true);
    setKeyResult(null);
    try {
      const connection = await must(
        window.studio.connections.addKey({
          provider: keyProvider,
          secret,
          ...(keyLabel.trim() ? { label: keyLabel.trim() } : {}),
          ...(keyProvider === "meta" && keyBaseUrl.trim() ? { baseUrl: keyBaseUrl.trim() } : {})
        })
      );
      onVoiceConfigurationChanged?.();
      setKeySecret("");
      setKeyLabel("");
      setKeyBaseUrl("");
      setKeyResult(`${connection.label} added. The key was accepted and stored in protected storage.`);
      await refresh();
    } catch (error) {
      setKeyResult(error instanceof Error ? error.message : String(error));
    } finally {
      setAddingKey(false);
    }
  };

  /** FR-013: removing deletes the key here, but OpenRouter keeps its copy until the author revokes it. */
  const openOpenRouterKeys = async (): Promise<void> => {
    try {
      await must(window.studio.app.openLink(OPENROUTER_KEYS_PAGE_URL));
    } catch (error) {
      onNotice(error);
    }
  };

  const toggleRemoval = (connection: ConnectionSummary) => {
    if (!open || !removalVisit || committedRemovalVisit.current !== removalVisit ||
        committedRemovalOwner.current !== removalVisit.owner || removalVisit.owner.libraryRoot !== libraryRoot ||
        removalVisit.owner.port !== window.studio?.connections || !removalVisit.connections.includes(connection) ||
        busyOperation.current?.connection.id === connection.id || removalVisit.owner.ledger.pending.has(connection.id) ||
        removalVisit.owner.ledger.retired.has(connection.id)) return;
    const previous = pendingRemoval.current;
    if (previous?.visit === removalVisit && previous.connection === connection) {
      pendingRemoval.current = null;
      latestRemovalIntent.current = null;
      setRemoving(null);
      return;
    }
    const intent = { visit: removalVisit, connection };
    pendingRemoval.current = intent;
    latestRemovalIntent.current = intent;
    setRemoving(intent);
  };

  const remove = async (connection: ConnectionSummary, intent: RemovalIntent): Promise<void> => {
    if (!open || pendingRemoval.current !== intent || latestRemovalIntent.current !== intent ||
        committedRemovalVisit.current !== intent.visit || intent.connection !== connection) return;
    const operation = beginConnectionOperation(connection);
    if (!operation || operation.visit !== intent.visit) return;
    // Consume the exact confirmation before awaiting. Keep the row unavailable until its
    // exact removal settles, independently of the most recent other-row Test/Models operation.
    pendingRemoval.current = null;
    const { ledger, port } = intent.visit.owner;
    ledger.pending.set(connection.id, operation);
    setPendingRemoveRows(new Set(ledger.pending.keys()));
    const isCurrent = () => committedRemovalOwner.current === intent.visit.owner && port === window.studio?.connections &&
      busyOperation.current === operation && latestRemovalIntent.current === intent;
    try {
      await must(port.remove(connection.id));
      if (ledger.pending.get(connection.id) === operation) {
        ledger.retired.set(connection.id, operation);
        // A successful removal affects this exact global credential ID even across a
        // different library visit on the same bridge. Do not clear its other UI owners.
        if (committedRemovalOwner.current?.ledger === ledger && port === window.studio?.connections) {
          setRetiredRows(new Set(ledger.retired.keys()));
        }
      }
      onVoiceConfigurationChanged?.();
      if (isCurrent()) await refresh(isCurrent);
    } catch (error) {
      if (isCurrent()) onNotice(error);
    } finally {
      if (committedRemovalOwner.current === intent.visit.owner) {
        setRemoving((current) => current === intent ? null : current);
        if (latestRemovalIntent.current === intent) latestRemovalIntent.current = null;
      }
      if (ledger.pending.get(connection.id) === operation) {
        ledger.pending.delete(connection.id);
        if (committedRemovalOwner.current?.ledger === ledger && port === window.studio?.connections) {
          setPendingRemoveRows(new Set(ledger.pending.keys()));
        }
      }
      finishConnectionOperation(operation);
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!waiting) onOpenChange(next);
      }}
    >
      <DialogContent
        title="Settings"
        data-testid="settings-dialog"
        onPointerDownCapture={cancelDestinationFocus}
        onKeyDownCapture={cancelDestinationFocus}
        onWheelCapture={cancelDestinationFocus}
        onCloseAutoFocus={onCloseAutoFocus}
        data-more-dialog-epoch={moreFocusEpoch}
        data-agent-dialog-epoch={agentFocusEpoch}
        description="Appearance, provider connections, and where this library lives."
        className="w-[calc(100vw-48px)] max-w-[640px]"
        footer={
          <DialogFooter className="mt-0 flex-wrap">
            {/* Stay in the existing pinned footer. All destinations remain mounted, including
                forms, disclosure, pending operations and the public connection status. */}
            <form className="flex min-w-[144px] flex-1 items-center gap-2" onSubmit={(event) => {
              event.preventDefault();
              if (!waiting) jumpToSection(jumpDestination);
            }}>
              <NativeSelect
                aria-label="Jump to Settings section"
                data-testid="settings-section-select"
                className="min-w-0 flex-1 [&>select]:min-h-11"
                value={jumpDestination}
                disabled={waiting}
                onChange={(event) => {
                  cancelDestinationFocus();
                  setJumpDestination(event.target.value as SettingsDestination);
                }}
              >
                {SETTINGS_DESTINATIONS.map(({ id, label }) => <NativeSelectOption key={id} value={id}>{label}</NativeSelectOption>)}
              </NativeSelect>
              <Button type="submit" variant="secondary" className="min-h-11 min-w-11 px-3" aria-label="Go to selected Settings section" disabled={waiting}>Go</Button>
            </form>
            <Button variant="secondary" className="min-h-11" onClick={() => onOpenChange(false)} disabled={waiting}>
              Done
            </Button>
          </DialogFooter>
        }
        onInteractOutside={(event) => {
          if (waiting) event.preventDefault();
        }}
        onEscapeKeyDown={(event) => {
          if (waiting) event.preventDefault();
        }}
      >
        <section ref={appearanceRef} tabIndex={-1} aria-label="Appearance" className="outline-none">
          <h3 className="text-(length:--text-callout-size) font-medium">Appearance</h3>
          {/* biome-ignore lint/a11y/useSemanticElements: role="group" is the correct ARIA pattern here; a fieldset would inherit min-inline-size and border styles that change the picker layout */}
          <div className="mt-2 grid grid-cols-3 gap-2" role="group" aria-label="Theme">
            {THEMES.map(({ id, label, icon: Icon }) => (
              <Button
                key={id}
                variant={theme.choice === id ? "secondary" : "ghost"}
                size="sm"
                aria-pressed={theme.choice === id}
                onClick={() => theme.set(id)}
                data-testid={`theme-${id}`}
              >
                <Icon size={14} />
                {label}
              </Button>
            ))}
          </div>
          <p className="mt-2 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground">
            System follows this computer's light or dark setting.
          </p>
        </section>

        <section ref={providersRef} tabIndex={-1} aria-label="Provider connections" className="mt-6 outline-none">
          <h3 className="text-(length:--text-callout-size) font-medium">Provider connections</h3>
          <p className="mt-1 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground"
            data-testid={browserBuild ? "browser-credential-disclosure" : undefined}>
            {browserBuild
              ? BROWSER_CREDENTIAL_DISCLOSURE
              : "Bring your own account. Keys are kept on this computer, never in your book folder."}
          </p>
          {credentialStatus ? (
            <div className="mt-3 flex flex-wrap items-start justify-between gap-3 rounded-[var(--corner-lg)] border border-border bg-card/60 p-3">
              <div className="min-w-0">
                <p className="text-(length:--text-subheadline-size) font-medium">
                  {browserBuild
                    ? (credentialStatus.available ? "Available" : "Unavailable")
                    : (credentialStatus.available ? "Unlocked" : "Locked or unavailable")} · {credentialStatus.backend}
                </p>
                {(!browserBuild || credentialStatus.available) ? <p className="mt-0.5 text-(length:--text-caption-size) text-muted-foreground">
                  {!listedOwner || retiredRows.size > 0 ? "Connection count awaiting refresh" :
                    `${credentialStatus.connections} ${credentialStatus.connections === 1 ? "connection" : "connections"}`} ·{" "}
                  {browserBuild ? "keys are stored for this site in this browser profile." : "secrets are encrypted before they reach the credential file."}
                </p> : null}
                {credentialStatus.detail ? (
                  <p className="mt-1 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-destructive-text">
                    {credentialStatus.detail}
                  </p>
                ) : null}
              </div>
              <Button
                variant="secondary"
                size="sm"
                className="shrink-0"
                onClick={() => void checkKeychain()}
                disabled={checkingKeychain}
                data-testid="check-keychain"
              >
                {checkingKeychain ? <Loader2 size={13} className="animate-spin" /> : null}
                {browserBuild ? "Check browser storage" : "Check keychain"}
              </Button>
            </div>
          ) : null}
          <div className="mt-3 flex items-start justify-between gap-4 rounded-[var(--corner-lg)] border border-border bg-card/60 p-4">
            <div className="min-w-0">
              <h3 className="flex items-center gap-2 text-(length:--text-headline-size) font-semibold">
                <KeyRound size={16} />
                OpenRouter
              </h3>
              <p className="mt-1 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
                One sign-in reaches models from many companies. You approve the key in your browser and can revoke it at
                OpenRouter at any time.
              </p>
              {result.openrouter ? (
                <p className="mt-2 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-success-text">
                  {result.openrouter}
                </p>
              ) : null}
              {connectionsUnavailable ? (
                <p className="mt-2 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-destructive-text">
                  {browserBuild
                    ? (browserConnectionStorage?.reason ?? "Allow storage for this site to save a provider connection here.")
                    : "This computer's protected storage is locked, so a key cannot be saved. Unlock your keychain or keyring, then reopen this window."}
                </p>
              ) : null}
            </div>
            {waiting ? (
              <Button variant="secondary" size="sm" onClick={() => void cancel()}>
                Cancel
              </Button>
            ) : (
              <Button
                variant="primary"
                size="sm"
                className="shrink-0 dark:text-(color:--night-950)"
                disabled={connectBlocked}
                onClick={() => void connect()}
              >
                Connect
              </Button>
            )}
          </div>
          {waiting ? (
            <p className="mt-2 flex items-center gap-2 text-(length:--text-subheadline-size) text-muted-foreground" aria-live="polite">
              <Loader2 size={14} className="animate-spin" />
              Finish signing in in your browser. This window will update on its own.
            </p>
          ) : null}
        </section>

        <section ref={connectionsRef} tabIndex={-1} aria-label="Your connections" className="mt-6 outline-none">
          <h3 className="text-(length:--text-callout-size) font-medium">Your connections</h3>
          {visibleConnections === null ? (
            <p className="mt-2 text-(length:--text-subheadline-size) text-muted-foreground">Reading connections…</p>
          ) : visibleConnections.length === 0 ? (
            <p className="mt-2 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
              No connections yet. Connect OpenRouter above to use the writing agent.
            </p>
          ) : (
            <ul className="mt-2 space-y-3">
              {visibleConnections.map((connection) => (
                <li
                  key={connection.id}
                  className="rounded-[var(--corner-lg)] border border-border p-3.5"
                  data-testid="connection-card"
                  data-connection-id={connection.id}
                >
                  <div className="flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate text-(length:--text-body-size) font-medium">{connection.label}</p>
                      <p className="mt-0.5 text-(length:--text-caption-size) text-muted-foreground">
                        {connection.kind === "openrouter-oauth" ? "Signed in with OpenRouter" : "API key"}
                        {connection.lastUsedAt ? ` · last used ${new Date(connection.lastUsedAt).toLocaleDateString()}` : ""}
                      </p>
                      <ConnectionStatusLine check={checks[connection.id]} />
                    </div>
                    <div className={removing?.connection === connection
                      ? "flex min-w-0 flex-wrap items-center justify-end gap-1"
                      : "flex shrink-0 items-center gap-1"}>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy === connection.id || pendingRemoveRows.has(connection.id)}
                        onClick={() => void test(connection)}
                        data-testid="connection-test"
                      >
                        {busy === connection.id ? <Loader2 size={13} className="animate-spin" /> : <CheckCircle2 size={13} />}
                        Test
                      </Button>
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={busy === connection.id || pendingRemoveRows.has(connection.id)}
                        onClick={() => void loadModels(connection)}
                        data-testid="connection-models"
                      >
                        Models
                      </Button>
                      {/* The existing physical launcher becomes Keep while armed. A separate
                          confirmation is a new control, so repeated activation of Keep cannot remove. */}
                      <Button
                        variant="ghost"
                        size={removing?.connection === connection ? "sm" : "icon-sm"}
                        className={removing?.connection === connection ? "min-h-11 min-w-11" : undefined}
                        aria-label={removing?.connection === connection ? `Keep ${connection.label}` : `Remove ${connection.label}`}
                        disabled={busy === connection.id || pendingRemoveRows.has(connection.id)}
                        onClick={() => toggleRemoval(connection)}
                        data-testid="connection-remove"
                      >
                        {removing?.connection === connection ? "Keep" : <Trash2 size={14} />}
                      </Button>
                      {removing?.connection === connection ? (
                        <Button
                          variant="danger"
                          size="sm"
                          className="min-h-11 min-w-11"
                          disabled={busy === connection.id || pendingRemoveRows.has(connection.id)}
                          onClick={() => void remove(connection, removing)}
                          aria-describedby={connection.provider === "openrouter" ? `revoke-${connection.id}` : undefined}
                          data-testid="connection-remove-confirm"
                        >
                          Remove
                        </Button>
                      ) : null}
                    </div>
                  </div>
                  {removing?.connection === connection && connection.provider === "openrouter" ? (
                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2" data-testid="openrouter-revoke-note">
                      <p
                        id={`revoke-${connection.id}`}
                        className="min-w-0 flex-1 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground"
                      >
                        Remove deletes the key from {build?.target === "web" ? "this browser" : "this computer"}. The key also
                        exists in your OpenRouter account, where you can revoke it.
                      </p>
                      <Button
                        variant="ghost"
                        size="sm"
                        className="shrink-0"
                        onClick={() => void openOpenRouterKeys()}
                        data-testid="openrouter-keys-link"
                      >
                        <ExternalLink size={13} />
                        Open OpenRouter keys
                      </Button>
                    </div>
                  ) : null}
                  {result[connection.id] ? (
                    <p className="mt-2 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground">
                      {result[connection.id]}
                    </p>
                  ) : null}
                  {models[connection.id]?.length ? (
                    <div className="thin-scroll mt-2 max-h-40 overflow-y-auto rounded-[var(--corner-md)] bg-muted/50 p-2">
                      {models[connection.id]!.slice(0, 30).map((model) => (
                        <p key={model.id} className="flex items-center justify-between gap-3 py-1 text-(length:--text-caption-size)">
                          <span className="truncate">{model.name}</span>
                          <span className="tabular shrink-0 text-muted-foreground">
                            {model.contextLength ? `${Math.round(model.contextLength / 1000)}k` : "—"}
                          </span>
                        </p>
                      ))}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </section>

        <section ref={voiceRef} tabIndex={-1} aria-label="Voice" className="mt-6 outline-none">
          <h3 className="text-(length:--text-callout-size) font-medium">Voice</h3>
          <VoiceStatus voice={displayedVoice} preferences={voicePreferences} connections={visibleConnections} />
          {build?.target === "web" ? (
            <p className="mt-2 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground">
              Provider transcription and speaking choices are available in the desktop app only. This build does not send voice requests to a provider.
            </p>
          ) : voicePreferencesSupported && voicePreferences ? (
            <div className="mt-3 space-y-4" data-testid="voice-preferences">
              <div className="space-y-2">
                <h4 className="text-(length:--text-subheadline-size) font-medium">Dictation</h4>
                <NativeSelect
                  aria-label="Transcription connection"
                  value={voicePreferences.transcription.connectionId ?? ""}
                  disabled={savingVoicePreferences}
                  onChange={(event) => {
                    const connectionId = event.currentTarget.value || null;
                    const selected = transcriptionConnections.find((connection) => connection.id === connectionId);
                    const model = selected ? speechModels(selected.provider)[0]?.id ?? null : null;
                    void saveVoicePreferences({
                      ...voicePreferences,
                      transcription: { connectionId, model }
                    });
                  }}
                >
                  <NativeSelectOption value="">Choose a connection</NativeSelectOption>
                  {voicePreferences.transcription.connectionId &&
                  !transcriptionConnections.some((connection) => connection.id === voicePreferences.transcription.connectionId) ? (
                    <NativeSelectOption value={voicePreferences.transcription.connectionId}>Saved connection unavailable</NativeSelectOption>
                  ) : null}
                  {transcriptionConnections.map((connection) => (
                    <NativeSelectOption key={connection.id} value={connection.id}>
                      {connection.label} · {connection.provider === "meta" ? "Meta" : "OpenRouter"}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <NativeSelect
                  aria-label="Transcription model"
                  value={voicePreferences.transcription.model ?? ""}
                  disabled={savingVoicePreferences || !selectedTranscriptionConnection}
                  onChange={(event) => {
                    if (!selectedTranscriptionConnection) return;
                    void saveVoicePreferences({
                      ...voicePreferences,
                      transcription: { ...voicePreferences.transcription, model: event.currentTarget.value || null }
                    });
                  }}
                >
                  <NativeSelectOption value="">Choose a model</NativeSelectOption>
                  {voicePreferences.transcription.model && !transcriptionChoices.some((choice) => choice.id === voicePreferences.transcription.model) ? (
                    <NativeSelectOption value={voicePreferences.transcription.model}>Saved model unavailable</NativeSelectOption>
                  ) : null}
                  {transcriptionChoices.map((choice) => (
                    <NativeSelectOption key={choice.id} value={choice.id}>{choice.label}</NativeSelectOption>
                  ))}
                </NativeSelect>
              </div>

              <div className="space-y-2">
                <h4 className="text-(length:--text-subheadline-size) font-medium">Read-aloud and agent replies</h4>
                <NativeSelect
                  aria-label="Speaking connection"
                  value={voicePreferences.speaking.connectionId ?? ""}
                  disabled={savingVoicePreferences}
                  onChange={(event) => {
                    const connectionId = event.currentTarget.value || null;
                    const selected = speakingConnections.find((connection) => connection.id === connectionId);
                    const model = selected ? ttsModels(selected.provider)[0] : undefined;
                    void saveVoicePreferences({
                      ...voicePreferences,
                      speaking: {
                        connectionId,
                        model: model?.id ?? null,
                        voice: model?.voices[0] ?? null
                      }
                    });
                  }}
                >
                  <NativeSelectOption value="">Choose a connection</NativeSelectOption>
                  {voicePreferences.speaking.connectionId &&
                  !speakingConnections.some((connection) => connection.id === voicePreferences.speaking.connectionId) ? (
                    <NativeSelectOption value={voicePreferences.speaking.connectionId}>Saved connection unavailable</NativeSelectOption>
                  ) : null}
                  {speakingConnections.map((connection) => (
                    <NativeSelectOption key={connection.id} value={connection.id}>
                      {connection.label} · {connection.provider === "openrouter" ? "OpenRouter" : "OpenAI"}
                    </NativeSelectOption>
                  ))}
                </NativeSelect>
                <NativeSelect
                  aria-label="Speaking model"
                  value={voicePreferences.speaking.model ?? ""}
                  disabled={savingVoicePreferences || !selectedSpeakingConnection}
                  onChange={(event) => {
                    const model = speakingChoices.find((choice) => choice.id === event.currentTarget.value);
                    if (!model) return;
                    void saveVoicePreferences({
                      ...voicePreferences,
                      speaking: { ...voicePreferences.speaking, model: model.id, voice: model.voices[0] ?? null }
                    });
                  }}
                >
                  <NativeSelectOption value="">Choose a model</NativeSelectOption>
                  {voicePreferences.speaking.model && !speakingChoices.some((choice) => choice.id === voicePreferences.speaking.model) ? (
                    <NativeSelectOption value={voicePreferences.speaking.model}>Saved model unavailable</NativeSelectOption>
                  ) : null}
                  {speakingChoices.map((choice) => (
                    <NativeSelectOption key={choice.id} value={choice.id}>{choice.label}</NativeSelectOption>
                  ))}
                </NativeSelect>
                <NativeSelect
                  aria-label="Speaking voice"
                  value={voicePreferences.speaking.voice ?? ""}
                  disabled={savingVoicePreferences || !selectedSpeakingModel}
                  onChange={(event) => {
                    void saveVoicePreferences({
                      ...voicePreferences,
                      speaking: { ...voicePreferences.speaking, voice: event.currentTarget.value || null }
                    });
                  }}
                >
                  <NativeSelectOption value="">Choose a voice</NativeSelectOption>
                  {voicePreferences.speaking.voice && !selectedSpeakingModel?.voices.includes(voicePreferences.speaking.voice) ? (
                    <NativeSelectOption value={voicePreferences.speaking.voice}>Saved voice unavailable</NativeSelectOption>
                  ) : null}
                  {selectedSpeakingModel?.voices.map((choice) => (
                    <NativeSelectOption key={choice} value={choice}>{choice}</NativeSelectOption>
                  ))}
                </NativeSelect>
                <p className="text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground">
                  Choices are saved on this computer. Settings does not test a provider or send audio or text.
                </p>
              </div>
            </div>
          ) : (
            <p className="mt-2 text-(length:--text-caption-size) text-muted-foreground">
              Voice choices are unavailable in this build.
            </p>
          )}
        </section>

        <section ref={otherProvidersRef} tabIndex={-1} aria-label="Other providers" className="mt-6 outline-none">
          <h3 className="text-(length:--text-callout-size) font-medium">Other providers</h3>
          <ul className="mt-2 divide-y divide-border rounded-[var(--corner-lg)] border border-border">
            {providers
              .filter((provider) => provider.id !== "openrouter")
              .map((provider) => (
                <li
                  key={provider.id}
                  className="flex flex-col items-start gap-2 p-3 min-[520px]:flex-row min-[520px]:justify-between min-[520px]:gap-4"
                >
                  <div className="min-w-0 min-[520px]:flex-1">
                    <p className="text-(length:--text-body-size) font-medium">{provider.name}</p>
                    <p className="mt-0.5 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground">
                      {provider.note}
                    </p>
                  </div>
                  <Badge
                    variant="muted"
                    className="h-auto max-w-full self-start px-2 py-1 text-left font-normal whitespace-normal min-[520px]:shrink-0"
                  >
                    {browserAvailabilityCopy(provider.browserAccess)}
                  </Badge>
                </li>
              ))}
          </ul>
          <p className="mt-2 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground">
            A key is checked once with the provider, then stored only on this computer. A rejected key is never saved.
          </p>
        </section>

        <section ref={addKeyRef} tabIndex={-1} aria-label="Add a key" className="mt-6 outline-none">
          <h3 className="text-(length:--text-callout-size) font-medium">Add a key</h3>
          <form className="mt-2 space-y-2" onSubmit={(event) => void addKey(event)}>
            <div className="flex flex-wrap gap-2">
              <NativeSelect
                aria-label="Provider"
                value={keyProvider}
                onChange={(event) => {
                  setKeyProvider(event.target.value as ProviderId);
                  setKeyResult(null);
                }}
              >
                {providers
                  .filter((provider) => provider.id !== "openrouter")
                  .map((provider) => (
                    <NativeSelectOption key={provider.id} value={provider.id}>
                      {provider.name}
                    </NativeSelectOption>
                  ))}
              </NativeSelect>
              <input
                aria-label="Connection label"
                value={keyLabel}
                onChange={(event) => setKeyLabel(event.target.value)}
                placeholder="Label (optional)"
                maxLength={80}
                className="h-9 min-w-0 flex-1 rounded-[var(--corner-md)] bg-card px-3 text-(length:--text-body-size) shadow-[inset_0_0_0_1px_var(--input-border),var(--elevation-1)] outline-none placeholder:text-muted-foreground"
              />
            </div>
            {keyProvider === "meta" ? (
              <input
                aria-label="Meta base URL"
                value={keyBaseUrl}
                onChange={(event) => setKeyBaseUrl(event.target.value)}
                placeholder="Base URL from Meta's developer console"
                maxLength={500}
                className="h-9 w-full rounded-[var(--corner-md)] bg-card px-3 text-(length:--text-body-size) shadow-[inset_0_0_0_1px_var(--input-border),var(--elevation-1)] outline-none placeholder:text-muted-foreground"
              />
            ) : null}
            <div className="flex gap-2">
              <input
                aria-label="API key"
                type="password"
                value={keySecret}
                onChange={(event) => setKeySecret(event.target.value)}
                placeholder="Paste the API key"
                autoComplete="off"
                spellCheck={false}
                className="h-9 min-w-0 flex-1 rounded-[var(--corner-md)] bg-card px-3 font-(family-name:--font-code) text-(length:--text-caption-size) shadow-[inset_0_0_0_1px_var(--input-border),var(--elevation-1)] outline-none placeholder:font-(family-name:--font-ui) placeholder:text-muted-foreground"
              />
              <Button
                type="submit"
                size="sm"
                variant="primary"
                className="dark:text-(color:--night-950)"
                disabled={
                  addingKey ||
                  storageAvailable === false ||
                  keySecret.trim().length < 8 ||
                  (keyProvider === "meta" && !keyBaseUrl.trim())
                }
              >
                {addingKey ? <Loader2 size={13} className="animate-spin" /> : null}
                Add connection
              </Button>
            </div>
          </form>
          {keyResult ? (
            <p className="mt-2 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-muted-foreground" aria-live="polite">
              {keyResult}
            </p>
          ) : null}
        </section>

        <section ref={libraryRef} tabIndex={-1} aria-label="Library" className="mt-6 outline-none">
          <h3 className="text-(length:--text-callout-size) font-medium">Library</h3>
          <p className="mt-1 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
            Each book is a folder: <span className="font-mono">book.json</span> for the idea and cast,{" "}
            <span className="font-mono">chapters/*.md</span> for the prose. Open them in any editor.
          </p>
          {libraryRoot ? (
            <p className="mt-2 truncate rounded-[var(--corner-md)] bg-[var(--secondary)] px-3 py-2 font-mono text-[11px] text-muted-foreground" title={libraryRoot}>
              {libraryRoot}
            </p>
          ) : null}
          {liveStorage ? (
            <>
              <dl className="mt-3 space-y-1 text-(length:--text-caption-size)" data-testid="storage-summary">
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-muted-foreground">Storage</dt>
                  <dd>{liveStorage.tier === "browser" ? "This browser" : liveStorage.label}</dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-muted-foreground">Last confirmed save</dt>
                  <dd>{liveStorage.lastCommittedAt ? new Date(liveStorage.lastCommittedAt).toLocaleString() : "None yet"}</dd>
                </div>
                {liveStorage.permission !== "granted" ? (
                  <div className="flex flex-wrap justify-between gap-2">
                    <dt className="text-muted-foreground">Permission</dt>
                    <dd>{liveStorage.permission}</dd>
                  </div>
                ) : null}
              </dl>
              {liveStorage.warning ? (
                <p className="mt-2 text-(length:--text-caption-size) leading-[var(--text-caption-leading)] text-[var(--destructive-text)]">
                  {liveStorage.warning}
                </p>
              ) : null}
            </>
          ) : null}
          <SyncSection
            deviceName={deviceName}
            libraryRoot={libraryRoot}
            settings={syncSettings}
            unsupported={syncUnsupported}
            busy={syncBusy}
            onSaveInterval={saveSyncInterval}
            onCheck={checkForChanges}
            onCloseSettings={() => onOpenChange(false)}
            onNotice={onNotice}
          />
        </section>

        <section ref={aboutRef} tabIndex={-1} aria-label="About" className="mt-6 outline-none" data-testid="about">
          <h3 className="text-(length:--text-callout-size) font-medium">About</h3>
          <p className="mt-1 text-(length:--text-subheadline-size) leading-[var(--text-subheadline-leading)] text-muted-foreground">
            Private preview. The manuscript stays a folder of ordinary files; this build never uploads it.
          </p>
          {build ? (
            <>
              <dl className="mt-3 space-y-1 text-(length:--text-caption-size)">
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-muted-foreground">Build</dt>
                  <dd>{build.target === "desktop" ? "Desktop" : "Web"}</dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-muted-foreground">Signing</dt>
                  <dd>{build.signing.status === "signed" ? `Signed — ${build.signing.identity ?? "unknown identity"}` : "Unsigned"}</dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-muted-foreground">Version</dt>
                  <dd>{build.version}</dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-muted-foreground">Commit</dt>
                  <dd className="min-w-0 max-w-full wrap-anywhere font-mono">{build.commit}</dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-muted-foreground">Format</dt>
                  <dd>{build.schemaVersion}</dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-muted-foreground">Platform</dt>
                  <dd>{build.platform}</dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-muted-foreground">Architecture</dt>
                  <dd>{build.arch === "unknown" ? "Unknown" : build.arch}</dd>
                </div>
                <div className="flex flex-wrap justify-between gap-2">
                  <dt className="text-muted-foreground">Storage</dt>
                  <dd>
                    {liveStorage
                      ? liveStorage.tier === "browser"
                        ? "Browser storage"
                        : liveStorage.label
                      : libraryRoot
                        ? "A folder on this computer"
                        : "No library open"}
                  </dd>
                </div>
              </dl>
              <ul className="mt-3 space-y-1.5 text-(length:--text-caption-size)" aria-label="Capabilities">
                {build.capabilities.map((capability) => (
                  <li key={capability.id} className="flex flex-wrap items-baseline gap-x-2">
                    <span className={capability.available ? "text-success-text" : "text-muted-foreground"}>
                      {capability.available ? "Available" : "Not available"}
                    </span>
                    <span>{capability.label}</span>
                    {!capability.available && capability.reason ? (
                      <span className="text-muted-foreground">— {capability.reason}</span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </>
          ) : (
            <p className="mt-2 text-(length:--text-caption-size) text-muted-foreground">
              Build information is not available.
            </p>
          )}
          <div className="mt-3">
            <OpenSourceLicenses />
          </div>
        </section>

      </DialogContent>
    </Dialog>
  );
}
