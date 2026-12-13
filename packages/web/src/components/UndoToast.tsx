import { useEffect } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Undo2, X } from 'lucide-react';
import { useLocale } from '../i18n';
import { api, ApiError } from '../lib/api';
import { refreshChange, refreshConflict } from '../lib/optimization-change';
import { useShell } from '../lib/pwa';

function close() {
  useShell.setState({ undo: undefined });
}

export function UndoToast({ change }: { change: NonNullable<ReturnType<typeof useShell.getState>['undo']> }) {
  const { t, locale } = useLocale();
  const cache = useQueryClient();
  const { tripId, optId, revision, expires } = change;
  const undo = useMutation({
    mutationFn: () => api.undo(tripId, optId, { expectedRevision: revision }),
    onSuccess: ({ optimization }) => refreshChange(cache, optimization),
    onError: async error => {
      if (error instanceof ApiError && error.status === 409) await refreshConflict(cache, tripId, optId, locale);
    },
  });
  const conflict = undo.error instanceof ApiError && undo.error.status === 409;
  useEffect(() => {
    if (undo.isPending) return;
    const timer = window.setTimeout(close, undo.isSuccess ? 2500 : Math.max(0, expires - Date.now()));
    return () => clearTimeout(timer);
  }, [expires, undo.isPending, undo.isSuccess]);
  return <aside className="banner undo-toast" role="status">
    {!undo.isError && <Check size={29} className="stamp" />}
    <span>{t(conflict ? 'staleTrip' : undo.isError ? 'unavailable' : undo.isSuccess ? 'undone' : 'applied')}</span>
    {!undo.isSuccess && !conflict && <button className="action" disabled={undo.isPending}
      onClick={() => Date.now() < expires ? undo.mutate() : close()}>
      <Undo2 size={17} />{t('undo')}
    </button>}
    <button onClick={close} aria-label={t('close')}><X size={18} /></button>
  </aside>;
}
