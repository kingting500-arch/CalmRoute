import { useEffect, useId, useRef, type ReactNode } from 'react';
import { X } from 'lucide-react';
import { useLocale } from '../i18n';

export function WorkbenchDialog({ children, title, close, busy }: {
  title: string; children: ReactNode; close: () => void; busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const label = useId();
  const { t } = useLocale();
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return <dialog className="wb-dialog" ref={ref} aria-labelledby={label}
    onCancel={event => { event.preventDefault(); if (!busy) close(); }}>
    <div className="row"><h2 id={label}>{title}</h2>
      <button type="button" onClick={close} aria-label={t('close')} disabled={busy}><X size={20} /></button>
    </div>
    {children}
  </dialog>;
}
