import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ArrowDown, Check, LockKeyhole, PencilLine, Undo2 } from 'lucide-react';
import { dayKey, isLocked, type TripSnapshot } from '@huaixu/shared';
import { useLocale } from '../i18n';
import { api, ApiError, type AdjustmentPreview, type AdjustmentRequest } from '../lib/api';
import { clock } from '../lib/workbench';
import { WorkbenchDialog } from './WorkbenchDialog';

const chips = ['wbLater', 'wbEasy', 'wbIndoor', 'wbWalk'];

export function AdjustBar({ snapshot, date, selected, disabled, mobile, refresh }: {
  snapshot: TripSnapshot; date: string; selected?: string; disabled: boolean; mobile: boolean; refresh: () => Promise<void>;
}) {
  const { t, locale } = useLocale();
  const { tripId, revision, nodes, timeZone } = snapshot;
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<AdjustmentPreview>();
  const [undo, setUndo] = useState<{ id: string; expires: number }>();
  const [error, setError] = useState('');
  const proposing = useRef(false);
  const [submitting, setSubmitting] = useState(false);
  const retry = useRef<{ input: string; key: string }>();
  const input = useRef<HTMLInputElement>(null);
  const time = clock(timeZone);
  const fixed = nodes.filter(isLocked);
  const safe = !!preview?.changes.length && preview.expectedRevision === revision && preview.changes.every(change =>
    nodes.some(n => n.id === change.nodeId && !isLocked(n)));

  useEffect(() => {
    if (!undo) return;
    const timer = window.setTimeout(() => setUndo(undefined), Math.max(0, undo.expires - Date.now()));
    return () => clearTimeout(timer);
  }, [undo]);

  function failure(reason: Error) {
    const status = reason instanceof ApiError && reason.status;
    setError(status === 409 ? 'wbStale' : status === 400 ? 'wbReject' : 'unavailable');
    if (status === 409) {
      setPreview(undefined);
      setUndo(undefined);
      void refresh();
    }
  }
  const propose = useMutation({
    mutationFn: (body: AdjustmentRequest) => api.adjust(tripId, body),
    onSuccess: value => { setPreview(value); retry.current = undefined; },
    onError: failure,
    onSettled: () => { proposing.current = false; setSubmitting(false); },
  });
  const apply = useMutation({
    mutationFn: (change: AdjustmentPreview) => api.applyAdjustment(tripId, change.id, change.expectedRevision),
    onSuccess: async value => {
      setPreview(undefined);
      setText('');
      setOpen(false);
      setUndo({ id: value.id, expires: Date.now() + 10000 });
      await refresh();
    },
    onError: failure,
  });
  const restore = useMutation({
    mutationFn: (id: string) => api.undoAdjustment(tripId, id),
    onSuccess: async () => { setUndo(undefined); await refresh(); },
    onError: failure,
  });
  const busy = submitting || apply.isPending || restore.isPending;
  const formDisabled = disabled || busy || !!preview;
  function submit(event: FormEvent) {
    event.preventDefault();
    const request = text.trim();
    if (!request || proposing.current || formDisabled) return;
    setError('');
    const indoor = request === t('wbIndoor');
    const candidates = nodes.filter(n => n.type === 'ATTRACTION' && !isLocked(n) && dayKey(n.startTime, timeZone) === date);
    const stop = candidates.find(n => n.id === selected) ?? candidates.find(n => n.metadata.outdoor) ?? candidates[0];
    if (indoor && !stop) { setError('wbReject'); return; }
    const body: AdjustmentRequest = { action: indoor ? 'replace' : 'text', text: request,
      expectedRevision: revision, selectedDate: date, nodeId: indoor ? stop.id : undefined };
    const key = JSON.stringify([body, locale]);
    if (key !== retry.current?.input) retry.current = { input: key, key: crypto.randomUUID() };
    // A second submit can arrive before React commits the disabled controls.
    proposing.current = true;
    setSubmitting(true);
    propose.mutate({ ...body, idempotencyKey: retry.current.key });
  }

  const form = <form className="wb-adjust" onSubmit={submit}>
    <div className="wb-chips">
      {chips.map(key => <button key={key} type="button" disabled={formDisabled}
        aria-pressed={text === t(key)} onClick={() => { setText(t(key)); setError(''); input.current?.focus(); }}>
        <span>{t(key)}</span>
      </button>)}
    </div>
    <div className="wb-input">
      <input data-testid="adjust-input" aria-label={t('wbChange')} ref={input}
        placeholder={t('wbChange')} maxLength={120} disabled={formDisabled}
        value={text} onChange={event => { setText(event.target.value); setError(''); }} />
      <button className="action" type="submit" data-testid="adjust-propose" disabled={!text.trim() || formDisabled}>
        {t(submitting ? 'busy' : 'wbAdjust')}
      </button>
    </div>
    {error && !preview && <p role="alert">{t(error)}</p>}
  </form>;
  const span = (n: AdjustmentPreview['changes'][number]['before']) =>
    dayKey(n.startTime, timeZone).slice(5).replace('-', '/') + ' · ' + time(n.startTime) + '–' + time(n.endTime);

  return <>
    {mobile ? <button className="wb-secondary" data-testid="adjust-open" disabled={formDisabled}
      onClick={() => setOpen(true)}><PencilLine size={17} />{t('wbAdjust')}</button> : form}
    {mobile && open && !preview && <WorkbenchDialog title={t('wbAdjust')} close={() => setOpen(false)} busy={busy}>{form}</WorkbenchDialog>}
    {preview && <WorkbenchDialog title={t('wbDiff')} close={() => { setPreview(undefined); setError(''); }} busy={busy}>
      {safe ? <p className="source"><LockKeyhole size={16} />{t('wbProtected', { n: fixed.length })}</p>
        : <p role="alert">{t(preview.expectedRevision !== revision ? 'wbStale' : 'wbReject')}</p>}
      <ol className="wb-diff">{preview.changes.map(({ nodeId, before, after }) =>
        <li key={nodeId}>
          <p>{span(before)} · {before.title}</p>
          <ArrowDown size={16} aria-label={t('after')} />
          <strong>{span(after)} · {after.title}</strong>
          {before.location !== after.location && after.location && <p>{after.location}</p>}
        </li>)}</ol>
      {preview.reasons?.map((reason, index) => <p key={index}>{reason}</p>)}
      {error && <p role="alert">{t(error)}</p>}
      <button className="action" data-testid="adjust-apply" disabled={!safe || busy || disabled}
        onClick={() => { setError(''); apply.mutate(preview); }}><Check size={18} />{t('wbApply')}</button>
    </WorkbenchDialog>}
    {undo && <aside className="banner wb-undo" role="status">
      <Check size={18} /><span>{t('wbApplied')}</span>
      <button className="action" data-testid="adjust-undo" disabled={restore.isPending || disabled}
        onClick={() => { if (Date.now() < undo.expires) restore.mutate(undo.id); }}><Undo2 size={17} />{t('undo')}</button>
    </aside>}
    {mobile && error && !open && <p className="banner" role="alert">{t(error)}</p>}
  </>;
}
