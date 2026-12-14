import { useState } from 'react';
import { useNavigate } from 'react-router';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, ArrowUpLeft, CheckCheck, ClipboardList, Clock3, Lock, LockOpen, MapPin, MapPinOff, Trash2, TriangleAlert } from 'lucide-react';
import type { ImportCommitRow, ImportDraft, ImportRow, NodeType } from '@huaixu/shared';
import { useLocale } from '../i18n';
import { api, ApiError, getGuestId } from '../lib/api';
import { saveTrip } from '../lib/offline';
import { completeDiagnosis } from '../lib/pwa';
import lake from '../assets/v2/thumb-lake.jpg';
import meal from '../assets/v2/thumb-meal.jpg';
import street from '../assets/v2/thumb-street.jpg';
import '../styles/entry.css';
import '../styles/import.css';

const samples = [
  ['importLake', lake], ['importFood', meal], ['importFamily', street],
] as const;
const types = ['ATTRACTION', 'DINING', 'ACCOMMODATION', 'TRANSPORT', 'FREE_TIME'] as const;
const startPattern = '([01][0-9]|2[0-3]):[0-5][0-9]';

export function ImportPage() {
  const { t } = useLocale();
  const [text, setText] = useState('');
  const extract = useMutation({ mutationFn: api.extract });
  if (extract.data) return <Review draft={extract.data} text={text} onEdit={extract.reset} />;

  const noStops = extract.error instanceof ApiError && extract.error.status === 400;
  return <div className="entry-page import-entry">
    <h1>{t('check')}</h1>
    <p>{t('importHint')}</p>
    <div className="entry-layout">
      <form className="surface entry-panel" onSubmit={event => {
        event.preventDefault();
        extract.mutate(text);
      }}>
        <div className="row">
          <label htmlFor="import-source"><ClipboardList size={19} />{t('source')}</label>
          <span className="tabular-nums">{text.length} / 6000</span>
        </div>
        <textarea id="import-source" required maxLength={6000} placeholder={t('paste')}
          value={text} onChange={event => setText(event.target.value)} disabled={extract.isPending} />
        {extract.isError && <p role="alert">{t(noStops ? 'importEmpty' : 'unavailable')}</p>}
        <button className="action" disabled={extract.isPending || !text.trim()} aria-live="polite">
          {t(extract.isPending ? 'busy' : 'extractAndCheck')} <ArrowRight size={18} />
        </button>
      </form>
      <aside className="entry-aside">
        <h2>{t('importTry')}</h2>
        {samples.map(([name, image]) => <button type="button" key={name} className="entry-example"
          disabled={extract.isPending} aria-pressed={text === t(name + 'Text')}
          onClick={() => { extract.reset(); setText(t(name + 'Text')); }}>
          <img src={image} alt="" width="52" height="52" /><span>{t(name)}</span><ArrowUpLeft size={17} />
        </button>)}
      </aside>
    </div>
  </div>;
}

// Keep the original quote and coordinates separate from edits. A renamed place
// must not inherit a map match for its previous name.
function hasMapMatch(row: ImportRow, original: ImportRow) {
  return row.title.trim() === original.title && original.latitude != null && original.longitude != null;
}

function confirmedRow(row: ImportRow, original: ImportRow): ImportCommitRow {
  const { dayIndex, start, end, isLocked, type } = row;
  const { latitude, longitude } = original;
  return { title: row.title.trim(), dayIndex, start, end, type, isLocked,
    ...(hasMapMatch(row, original) ? { latitude, longitude } : {}) };
}

function Review({ draft, text, onEdit }: { draft: ImportDraft; text: string; onEdit: () => void }) {
  const { t, locale } = useLocale();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const [dateMissing, setDateMissing] = useState(false);
  const [items, setItems] = useState(() => draft.rows.map((row, id) => ({
    id, row, verified: !!row.quote && text.includes(row.quote) && row.quote.includes(row.title),
  })));
  const commit = useMutation({
    mutationFn: (startDate: string) => api.commit({
      draftId: draft.draftId, startDate, rows: items.map(({ id, row }) => confirmedRow(row, draft.rows[id])),
    }),
    onSuccess: ({ trip }) => {
      cache.setQueryData(['trip', trip.id, locale], { value: trip });
      void saveTrip(getGuestId() ?? '', trip);
      void cache.invalidateQueries({ queryKey: ['trips'] });
      completeDiagnosis();
      navigate('/trips/' + encodeURIComponent(trip.id));
    },
  });
  const expired = commit.error instanceof ApiError && commit.error.status === 404;
  const invalid = !items.length || items.some(({ verified, row }) => !verified || row.start >= row.end);
  return <form className="import-review" noValidate onSubmit={event => {
    event.preventDefault();
    const date = event.currentTarget.elements.namedItem('date') as HTMLInputElement;
    if (!date.value) {
      setDateMissing(true);
      date.focus();
      return;
    }
    if (!invalid && event.currentTarget.reportValidity()) commit.mutate(date.value);
  }}>
    <div className="row">
      <h1>{t('importReview')}</h1>
      <span className="import-source">{t(draft.source === 'rules' ? 'importRules' : 'importAI')}</span>
    </div>
    <p>{t('review')} {t('importZone')}</p>
    <div className="surface">
      <div className="import-date">
        <div><label htmlFor="import-date">{t('date')}</label><span aria-hidden="true">*</span></div>
        <input id="import-date" name="date" type="date" required disabled={commit.isPending}
          defaultValue={draft.suggestedStartDate} aria-invalid={dateMissing}
          aria-describedby={dateMissing ? 'import-date-error' : undefined}
          onChange={event => setDateMissing(!event.currentTarget.value)} />
        {dateMissing && <p id="import-date-error" role="alert">{t('importDateRequired')}</p>}
      </div>
      {items.length ? <table aria-label={t('importReview')}>
        <thead><tr>
          {['importDay', 'stop', 'importType', 'startTime', 'endTime', 'importMap', 'fixed'].map(key =>
            <th key={key} scope="col">{t(key)}</th>)}
          <th scope="col" aria-label={t('importRemove')} />
        </tr></thead>
        <tbody>{items.map(({ id, row, verified }) => <DraftRow key={id} row={row} original={draft.rows[id]}
          verified={verified} busy={commit.isPending}
          remove={() => setItems(items.filter(item => item.id !== id))}
          update={patch => setItems(items.map(item => item.id === id ? { ...item, row: { ...row, ...patch } } : item))} />)}
        </tbody>
      </table> : <p role="status">{t('importEmpty')}</p>}
      {commit.isError && <p role="alert">{t(expired ? 'importExpired' : 'unavailable')}</p>}
      <div className="row import-actions">
        <button type="button" className="text-button" disabled={commit.isPending} onClick={onEdit}>
          <ArrowLeft size={16} />{t('edit')}
        </button>
        <button className="action" disabled={invalid || commit.isPending || expired}>
          {t(commit.isPending ? 'busy' : 'create')}<ArrowRight size={18} />
        </button>
      </div>
    </div>
  </form>;
}

interface RowProps {
  original: ImportRow;
  row: ImportRow;
  verified: boolean;
  busy: boolean;
  update: (patch: Partial<ImportCommitRow>) => void;
  remove: () => void;
}

function DraftRow({ row, original, verified, busy, remove, update }: RowProps) {
  const { t } = useLocale();
  const low = !hasMapMatch(row, original) || original.confidence === 'low';
  const estimated = original.timeEstimated && row.start === original.start;
  const badOrder = row.end.length === 5 && row.start >= row.end;
  return <tr>
    <td><label><span>{t('importDay')}</span>
      <input type="number" aria-label={t('importDay')} required min={1} value={row.dayIndex || ''} disabled={busy}
        onChange={event => update({ dayIndex: Number(event.target.value) })} />
    </label></td>
    <td><label><span>{t('stop')}</span>
      <input aria-label={t('stop')} required maxLength={120} pattern=".*\S.*" value={row.title} disabled={busy}
        onChange={event => update({ title: event.target.value })} />
    </label>
      {verified ? <div className="import-quote">
        <span><CheckCheck size={15} />{t('importQuote')}</span> <q>{original.quote}</q>
      </div> : <small role="alert"><TriangleAlert size={15} />{t('importMismatch')}</small>}
    </td>
    <td><label><span>{t('importType')}</span>
      <select aria-label={t('importType')} value={row.type} disabled={busy} onChange={event => update({ type: event.target.value as NodeType })}>
        {types.map(type => <option key={type} value={type}>{t('import' + type)}</option>)}
      </select>
    </label></td>
    <td><label><span>{t('startTime')}</span>
      <input aria-label={t('startTime')} required pattern={startPattern} maxLength={5} value={row.start} disabled={busy}
        onChange={event => update({ start: event.target.value })} />
    </label>
      {estimated && <small><Clock3 size={14} />{t('estimated')}</small>}
    </td>
    <td><label><span>{t('endTime')}</span>
      <input aria-label={t('endTime')} required pattern={startPattern + '|24:00'} maxLength={5} value={row.end} disabled={busy}
        aria-invalid={badOrder} onChange={event => update({ end: event.target.value })} />
    </label>
      {badOrder && <small role="alert">{t('importTimeOrder')}</small>}
    </td>
    <td>{low ? <div className="import-warning">
      <strong><MapPinOff size={16} />{t('importLow')}</strong>
      {t('importSearch')}
    </div> : <div className="import-match"><MapPin size={16} />{t(original.confidence === 'high' ? 'importHigh' : 'importMedium')}</div>}</td>
    <td><label className="import-lock" title={t('fixed')}>
      <input type="checkbox" aria-label={t('fixed')} checked={row.isLocked} disabled={busy}
        onChange={event => update({ isLocked: event.target.checked })} />
      {row.isLocked ? <Lock size={18} /> : <LockOpen size={18} />}<span>{t('fixed')}</span>
    </label></td>
    <td><button type="button" aria-label={t('importRemove')} title={t('importRemove')} disabled={busy}
      onClick={remove}><Trash2 size={17} /></button></td>
  </tr>;
}
