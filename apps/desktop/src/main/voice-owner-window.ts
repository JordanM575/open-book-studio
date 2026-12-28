import { VOICE_OPERATION_CHANNEL, type VoiceOperationView } from "@ai-book-studio/core/ipc";

interface VoiceOwnerContents {
  readonly id: number;
  isDestroyed(): boolean;
  send(channel: string, view: VoiceOperationView): void;
}

interface VoiceOwnerWindow {
  isDestroyed(): boolean;
  readonly webContents: VoiceOwnerContents;
}

type CurrentVoiceWindow = () => VoiceOwnerWindow | null;

/** The voice host owns the current Studio webContents id, not a BrowserWindow id. */
export function currentVoiceOwnerContents(current: CurrentVoiceWindow, ownerWindowId: number): VoiceOwnerContents | null {
  const window = current();
  // Electron throws when reading webContents from a destroyed BrowserWindow.
  if (!window || window.isDestroyed()) return null;
  const contents = window.webContents;
  if (contents.isDestroyed() || contents.id !== ownerWindowId) return null;
  return contents;
}

/** Deliver synchronously to the same live owner that can admit voice work. Never search other windows. */
export function emitVoiceOperationToOwner(current: CurrentVoiceWindow, ownerWindowId: number, view: VoiceOperationView): boolean {
  const contents = currentVoiceOwnerContents(current, ownerWindowId);
  if (!contents) return false;
  contents.send(VOICE_OPERATION_CHANNEL, view);
  return true;
}
