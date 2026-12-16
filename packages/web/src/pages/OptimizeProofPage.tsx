import { useEffect, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CalmProof, TripInsight, TripOptimization } from '@huaixu/shared';
import { ArrowLeft, ArrowRight, BadgeCheck, Check, ChevronDown, CloudSun, Leaf, Route, TriangleAlert } from 'lucide-react';
import { useLocale } from '../i18n';
import { demoDescription, demoPlace, demoStops } from '../i18n/showcase';
import { api, ApiError } from '../lib/api';
import { loadProof } from '../lib/travel';
import { refreshChange, refreshConflict } from '../lib/optimization-change';
import { completeDiagnosis, rememberUndo, useShell } from '../lib/pwa';
import { Missing, Source } from '../components/Itinerary';
import { ProofMetrics } from '../components/ProofMetrics';
import { ProofComparison, type Pane } from '../components/ProofComparison';
import { OptimizationProgress } from '../components/OptimizationProgress';
import '../styles/proof.css';

function method(result: TripOptimization, proof: CalmProof, recorded: boolean) {
  if (recorded) return 'methodDemo';
  if (result.beforeSnapshot.metadata?.planningSource === 'demo') return 'methodSample';
  if (proof.engineSource === 'llm_verified') return proof.routingCoverageRatio > 0 ? 'methodAiMap' : 'methodAi';
  return result.progress.some(event => event.stage === 'ai_refining' && event.skipped) ? 'methodSkipped' : 'methodSolver';
}

function ProofSummary({ result, proof, recorded, calm, reasons, state }: {
  result: TripOptimization; proof: CalmProof; recorded: boolean; calm: boolean;
  reasons: string[]; state: 'ready' | 'checking' | 'failed' | 'invalid';
}) {
  const { t, locale } = useLocale();
  const [expanded, setExpanded] = useState(true);
  const checking = state === 'checking';
  const n = proof.blockedCountBefore - proof.blockedCountAfter;
  const minutes = proof.commuteMinutesSaved;
  const ratio = proof.routingCoverageRatio.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 });
  const headline = state === 'ready' && n > 0 && minutes > 0 ? t(n === 1 ? 'easedOne' : 'eased', { n, minutes }) : t('proof');
  return <section className="surface proof-summary" aria-live="polite" aria-busy={checking}>
    <div>
      <div className="row">
        <span className="method"><BadgeCheck size={16} />{t(method(result, proof, recorded))}</span>
        <button className="collapse-proof" aria-label={t('proofTitle')} aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}><ChevronDown size={19} /></button>
      </div>
      {calm ? <h2 className="calm"><Leaf size={21} />{t(reasons.length > 1 ? 'proofTitle' : 'calm')}</h2>
        : <h2>{checking ? t('rechecking') : headline}</h2>}
      <div className="proof-details">
        {recorded && <p>{t('demoNote')}</p>}
        {calm && (!reasons.length || result.engineSource !== 'no_significant_change') ? <p>{t('noGain')}</p> :
          state === 'ready' && reasons.map((reason, i) => <p key={i}>{reason}</p>)}
        <div className="coverage">
          <span><Route size={15} />{t('coverage', { ratio })}</span>
          <span><CloudSun size={16} />{t('weatherStatus', { state: t('weather_' + proof.weatherCoverage) })}</span>
          <span><TriangleAlert size={15} />{t('checkHours')}</span>
        </div>
      </div>
    </div>
    <ProofMetrics figures={proof} after={!calm && !checking && state !== 'failed'} />
  </section>;
}

function Proposal({ result, proof, recorded, readOnly }: {
  result: TripOptimization; proof: CalmProof; recorded: boolean; readOnly: boolean;
}) {
  const { locale, t } = useLocale();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const { id, tripId, expectedRevision, appliedOps: ops, changes = [], afterSnapshot, status } = result;
  const routes = cache.getQueryData<TripInsight>(['insights', tripId, expectedRevision])?.facts?.routes;
  const calm = result.engineSource === 'no_significant_change' || proof.engineSource === 'no_significant_change' || !ops.length;
  const ids = changes.map(change => change.id);
  const [selected, setSelected] = useState(ids);
  const [pane, setPane] = useState<Pane>('after');
  const firstBackup = useRef<HTMLInputElement>(null);
  const backupMoves = changes.filter(change => change.type === 'to_backup' && selected.includes(change.id));
  const firstTitle = result.beforeSnapshot.nodes.find(node => node.id === backupMoves[0]?.nodeId)?.title;
  function reviewChanges() {
    flushSync(() => setPane('changes'));
    firstBackup.current?.focus({ preventScroll: true });
    firstBackup.current?.scrollIntoView?.({ block: 'center', inline: 'nearest' });
  }
  const [stale, setStale] = useState(false);
  // The mutation observer follows only the latest call, even for A → B → A.
  const preview = useMutation({
    mutationFn: (changeIds: string[]) => api.preview(tripId, id, { changeIds, locale }),
  });
  const apply = useMutation({
    mutationFn: () => api.apply(tripId, id, { expectedRevision, changeIds: selected, locale }),
    onSuccess: async ({ optimization, revision }) => {
      await refreshChange(cache, optimization);
      rememberUndo({ tripId, optId: id, revision, backupCount: backupMoves.length });
      navigate('/trips/' + encodeURIComponent(tripId));
    },
    onError: async error => {
      if (error instanceof ApiError && error.status === 409 && !error.blockers.length) {
        const revision = await refreshConflict(cache, tripId, id, locale);
        setStale(revision !== undefined && revision !== expectedRevision);
      }
    },
  });
  function toggle(changeId: string) {
    const next = ids.filter(id => id === changeId ? !selected.includes(id) : selected.includes(id));
    setSelected(next);
    apply.reset();
    preview.mutate(next);
  }
  const pending = !readOnly && status === 'pending' && !calm && !!afterSnapshot;
  const editable = pending && changes.length > 0 && !stale;
  const partial = selected.length !== changes.length;
  const reasons = !partial && result.locale === locale ? result.verifiedReasons : preview.data?.verifiedReasons ?? [];
  const error = apply.error ?? preview.error;
  const conflict = error instanceof ApiError && error.status === 409 ? error : undefined;
  const invalid = preview.data?.valid === false;
  const state = preview.isPending ? 'checking' : preview.isError ? 'failed' : invalid || conflict ? 'invalid' : 'ready';
  const blockers = conflict?.blockers ?? preview.data?.blockers ?? [];
  const display = (text: string) => result.beforeSnapshot.metadata?.planningSource === 'demo'
    ? demoDescription(text, locale) : text;
  const message = conflict ? conflict.detail || (!stale && t('conflict'))
    : error ? t('unavailable') : invalid && !blockers.length && t('conflict');
  const disabled = !selected.length || state !== 'ready' || apply.isPending;
  return <>
    <ProofSummary result={result} proof={preview.data?.proof ?? proof} recorded={recorded} calm={calm}
      reasons={reasons} state={state} />
    {(status === 'applied' || status === 'undone') && <p role="status" className="source">{t(status)}</p>}
    {!calm && afterSnapshot && <ProofComparison routes={routes} before={result.beforeSnapshot} after={afterSnapshot} ops={ops}
      pane={pane} setPane={setPane} firstBackup={{ id: backupMoves[0]?.id, ref: firstBackup }}
      changes={changes} selected={selected} toggle={editable ? toggle : undefined} busy={apply.isPending} />}
    {pending && <div className="surface decision">
      <div className="decision-status">
        {editable && <div className="selection-summary" aria-live="polite">
          <strong>{t('selectedCount', { selected: selected.length, total: changes.length })}</strong>
          {preview.isPending ? <p>{t('rechecking')}</p>
            : partial && state === 'ready' && <p>{t('selectionHint')}</p>}
        </div>}
        {editable && backupMoves.length > 0 && !blockers.length && <div className="backup-warning">
          <TriangleAlert size={16} aria-hidden="true" />
          <strong aria-live="polite">
            <span>{t('movingToBackup')} · {firstTitle || t('stop')}</span>
            {backupMoves.length > 1 && ` (+${backupMoves.length - 1})`}
          </strong>
          <div><span>{t('backupReassurance')}</span>
            <button type="button" disabled={apply.isPending} onClick={reviewChanges}>{t('reviewChanges')}</button>
          </div>
        </div>}
        {(message || blockers.length > 0 || stale || !changes.length) && <div role="alert" className="proof-blockers">
          {message && <strong>{display(message)}</strong>}
          {blockers.length > 0 && <ul>{blockers.map((line, i) => <li key={i}>{display(line)}</li>)}</ul>}
          {stale && <strong>{t('staleTrip')}</strong>}
          {!changes.length && <strong>{t('renewProof')}</strong>}
        </div>}
      </div>
      <div className="decision-buttons">
        <Link className="text-button" to={'/trips/' + encodeURIComponent(tripId)}>{t(editable ? 'keep' : 'open')}</Link>
        {editable && preview.isError && <button className="text-button" onClick={() => preview.mutate(selected)}>
          {t('retryPreview')}
        </button>}
        {editable && <button className="action" disabled={disabled} onClick={() => apply.mutate()}>
          <Check size={18} />{t(apply.isPending ? 'rechecking' : 'applyChanges')}
        </button>}
      </div>
    </div>}
  </>;
}

export function OptimizeProofPage() {
  const { id = '', optId = '' } = useParams();
  const { t, locale } = useLocale();
  const online = useShell(state => state.online);
  const query = useQuery({
    queryKey: ['proof', id, optId, locale], queryFn: () => loadProof(id, optId, locale),
  });
  const raw = query.data?.value;
  const result = raw?.beforeSnapshot.metadata?.planningSource === 'demo' && locale !== 'zh-CN' ? {
    ...raw,
    beforeSnapshot: { ...raw.beforeSnapshot, destination: demoPlace(raw.beforeSnapshot.destination ?? '', locale),
      nodes: demoStops(raw.beforeSnapshot.nodes, locale) },
    afterSnapshot: raw.afterSnapshot && { ...raw.afterSnapshot, nodes: demoStops(raw.afterSnapshot.nodes, locale) },
    changes: raw.changes?.map(change => ({ ...change, description: demoDescription(change.description, locale) })),
  } : raw;
  const proof = result?.proof;
  useEffect(() => { if (proof) completeDiagnosis(); }, [proof]);
  if (query.error) return <Missing kind={query.error instanceof ApiError && query.error.status === 404 ? 'notFound' : 'unavailable'} />;
  if (!query.data || !result) return <p role="status">{t('loading')}</p>;
  const { recorded = false, savedAt } = query.data;
  const { beforeSnapshot } = result;
  const trip = '/trips/' + encodeURIComponent(id);
  return <div className="proof-page">
    <div className="proof-nav">
      <Link className="text-button" to={trip}><ArrowLeft size={17} />{t('open')}</Link>
      <h1>{beforeSnapshot.destination && beforeSnapshot.destination + ' · '}{t('proofTitle')}</h1>
      <Link className="text-button" to={trip + '/today'}>{t('today')}<ArrowRight size={17} /></Link>
    </div>
    <Source savedAt={savedAt} />
    {proof ? <Proposal key={`${result.id}:${result.status}:${locale}`} result={result} proof={proof}
      recorded={recorded} readOnly={recorded || !!savedAt || !online} />
      : <OptimizationProgress key={result.id} result={result} onDone={query.refetch}
        offline={!!savedAt || !online || recorded} />}
  </div>;
}
