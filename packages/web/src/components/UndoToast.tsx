import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { Check, Undo2, X } from 'lucide-react';
import { useLocale } from '../i18n';
import { ApiError } from '../lib/api';
import { useUndoOptimization } from '../lib/optimization-change';
import { useShell } from '../lib/pwa';

function close() {
  useShell.setState({ undo: undefined });
}

export function UndoToast({ change }: { change: NonNullable<ReturnType<typeof useShell.getState>['undo']> }) {
  const { t } = useLocale();
  const { tripId, backupCount, expires } = change;
  const undo = useUndoOptimization(tripId, 'toast');
  const conflict = undo.error instanceof ApiError && undo.error.status === 409;
  const [seconds, setSeconds] = useState(() => Math.ceil((expires - Date.now()) / 1000));
  const applied = backupCount ? t(backupCount === 1 ? 'backupSavedOne' : 'backupSaved', { n: backupCount }) : t('applied');
  useEffect(() => {
    if (undo.isPending) return;
    const done = undo.isSuccess || conflict;
    const timer = window.setTimeout(close, done ? 2500 : Math.max(0, expires - Date.now()));
    const tick = done ? undefined : window.setInterval(() => setSeconds(Math.ceil((expires - Date.now()) / 1000)), 1000);
    return () => { clearTimeout(timer); clearInterval(tick); };
  }, [expires, undo.isPending, undo.isSuccess, conflict]);
  return <aside className="banner undo-toast">
    {!undo.isError && <Check size={29} className="stamp" />}
    <div className="undo-copy">
      <span role="status">{conflict ? t('staleTrip') : undo.isError ? t('unavailable') : undo.isSuccess ? t('undone') : applied}</span>
      {backupCount > 0 && !undo.isSuccess && !conflict && <Link to={'/trips/' + encodeURIComponent(tripId)}
        onClick={() => useShell.setState({ timelineRequest: { tripId, day: 'backup' } })}>{t('viewBackup')}</Link>}
    </div>
    {!undo.isSuccess && !conflict && <button className="action" disabled={undo.busy}
      onClick={() => Date.now() < expires ? undo.mutate(change) : close()}>
      <Undo2 size={17} />{t('undo')}
      <span aria-hidden="true">({seconds}s)</span>
    </button>}
    <button onClick={close} aria-label={t('close')}><X size={18} /></button>
  </aside>;
}
