import { create } from 'zustand';
import { registerSW } from 'virtual:pwa-register';

interface InstallRequest extends Event {
  prompt(): Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

interface ShellState {
  undo?: { tripId: string; optId: string; revision: number; expires: number };
  online: boolean;
  diagnosed: boolean;
  install?: InstallRequest;
  dismissed: boolean;
  updateReady: boolean;
}

export const useShell = create<ShellState>(() => ({
  online: navigator.onLine, diagnosed: false, dismissed: false, updateReady: false,
}));
export const completeDiagnosis = () => useShell.setState({ diagnosed: true });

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
