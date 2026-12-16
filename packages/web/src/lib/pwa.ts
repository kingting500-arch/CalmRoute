import { create } from 'zustand';
import { registerSW } from 'virtual:pwa-register';

interface InstallRequest extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

export interface UndoEntry {
  tripId: string;
  optId: string;
  revision: number;
  backupCount: number;
}

interface ShellState {
  undo?: UndoEntry & { expires: number };
  lastUndo: Map<string, UndoEntry>;
  timelineRequest?: { tripId: string; day: 'backup' | 'first' };
  online: boolean;
  diagnosed: boolean;
  install?: InstallRequest;
  dismissed: boolean;
  updateReady: boolean;
}

export const useShell = create<ShellState>(() => ({
  lastUndo: new Map(),
  online: navigator.onLine, diagnosed: false, dismissed: false, updateReady: false,
}));
export const completeDiagnosis = () => useShell.setState({ diagnosed: true });

const undoKey = (tripId: string) => 'calmroute.undo.' + tripId;

export function rememberUndo(entry: UndoEntry) {
  try { sessionStorage.setItem(undoKey(entry.tripId), JSON.stringify(entry)); }
  catch { /* Session storage may be disabled. Keep the in-memory action. */ }
  useShell.setState(state => ({
    lastUndo: new Map(state.lastUndo).set(entry.tripId, entry),
    undo: { ...entry, expires: Date.now() + 30_000 },
  }));
}

// Restore only the per-trip action, never restart the transient countdown.
export function restoreUndo(tripId: string) {
  if (useShell.getState().lastUndo.has(tripId)) return;
  try {
    const saved = sessionStorage.getItem(undoKey(tripId));
    if (!saved) return;
    const entry: UndoEntry = JSON.parse(saved);
    if (entry?.tripId !== tripId || typeof entry.optId !== 'string' || !entry.optId
      || !Number.isSafeInteger(entry.revision) || entry.revision < 1
      || !Number.isSafeInteger(entry.backupCount) || entry.backupCount < 0) return;
    useShell.setState(state => ({ lastUndo: new Map(state.lastUndo).set(tripId, entry) }));
  } catch { /* Ignore malformed or unavailable storage. */ }
}

export function forgetUndo({ tripId, optId }: UndoEntry, keepToast = false) {
  const { lastUndo, undo } = useShell.getState();
  if (lastUndo.get(tripId)?.optId !== optId) return;
  const remaining = new Map(lastUndo);
  remaining.delete(tripId);
  try { sessionStorage.removeItem(undoKey(tripId)); } catch { /* Memory only. */ }
  useShell.setState({
    lastUndo: remaining,
    undo: !keepToast && undo?.tripId === tripId && undo.optId === optId ? undefined : undo,
  });
}

window.addEventListener('online', () => useShell.setState({ online: true }));
window.addEventListener('offline', () => useShell.setState({ online: false }));
window.addEventListener('beforeinstallprompt', event => {
  event.preventDefault();
  useShell.setState({ install: event as InstallRequest });
});
window.addEventListener('appinstalled', () => useShell.setState({ install: undefined, dismissed: true }));

export const updateApp = registerSW({
  immediate: true,
  onNeedRefresh: () => useShell.setState({ updateReady: true }),
});

export async function installApp() {
  const request = useShell.getState().install;
  if (!request) return;
  useShell.setState({ dismissed: true, install: undefined });
  await request.prompt();
  await request.userChoice;
}
