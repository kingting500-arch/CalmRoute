import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { CalmProof, TripOptimization, TripSnapshot } from '@huaixu/shared';
import { ArrowLeft, ArrowRight, BadgeCheck, Check, ChevronDown, CloudSun, Leaf, Route, TriangleAlert } from 'lucide-react';
import { useLocale } from '../i18n';
import { api, ApiError } from '../lib/api';
import { loadProof } from '../lib/travel';
import { refreshChange, refreshConflict } from '../lib/optimization-change';
import { completeDiagnosis, useShell } from '../lib/pwa';
import { Missing, Source } from '../components/Itinerary';
import { ProofMetrics } from '../components/ProofMetrics';
import { ProofComparison } from '../components/ProofComparison';
import { OptimizationProgress } from '../components/OptimizationProgress';
import '../styles/proof.css';

function method(result: TripOptimization, proof: CalmProof, recorded: boolean) {
  if (recorded) return 'methodDemo';
  if (result.beforeSnapshot.metadata?.planningSource === 'demo') return 'methodSample';
  if (proof.engineSource === 'llm_verified') return proof.routingCoverageRatio > 0 ? 'methodAiMap' : 'methodAi';
  return result.progress.some(event => event.stage === 'ai_refining' && event.skipped) ? 'methodSkipped' : 'methodSolver';
}

function ProofSummary({ result, proof, recorded, calm }: {
  result: TripOptimization; proof: CalmProof; recorded: boolean; calm: boolean;
}) {
  const { t, locale } = useLocale();
  const [expanded, setExpanded] = useState(true);
  const n = proof.blockedCountBefore - proof.blockedCountAfter;
  const minutes = proof.commuteMinutesSaved;
  const ratio = proof.routingCoverageRatio.toLocaleString(locale, { style: 'percent', maximumFractionDigits: 1 });
  const headline = n > 0 && minutes > 0 ? t(n === 1 ? 'easedOne' : 'eased', { n, minutes }) : t('proof');
  return <section className="surface proof-summary" aria-live="polite">
    <div>
      <div className="row">
        <span className="method"><BadgeCheck size={16} />{t(method(result, proof, recorded))}</span>
        <button className="collapse-proof" aria-label={t('proofTitle')} aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}><ChevronDown size={19} /></button>
      </div>
      {calm ? <h2 className="calm"><Leaf size={21} />{t('calm')}</h2> : <h2>{headline}</h2>}
      <div className="proof-details">
        {recorded && <p>{t('demoNote')}</p>}
        {calm ? <p>{t('noGain')}</p> :
          result.locale === locale && result.verifiedReasons.map((reason, i) => <p key={i}>{reason}</p>)}
        <div className="coverage">
          <span><Route size={15} />{t('coverage', { ratio })}</span>
          <span><CloudSun size={16} />{t('weatherStatus', { state: t('weather_' + proof.weatherCoverage) })}</span>
          <span><TriangleAlert size={15} />{t('checkHours')}</span>
        </div>
      </div>
    </div>
    <ProofMetrics figures={proof} after={!calm} />
  </section>;
}

function Proposal({ result, after, readOnly }: {
  result: TripOptimization; after: TripSnapshot; readOnly: boolean;
}) {
  const { locale, t } = useLocale();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const { id, tripId, expectedRevision, appliedOps: ops } = result;
  const [excluded, setExcluded] = useState<number[]>([]);
  const [stale, setStale] = useState(false);
  const selected = ops.map((_, i) => i).filter(i => !excluded.includes(i));
  const apply = useMutation({
    mutationFn: () => api.apply(tripId, id, { expectedRevision, selectedOpIndices: selected }),
    onSuccess: async ({ optimization, revision }) => {
      await refreshChange(cache, optimization);
      useShell.setState({ undo: { tripId, optId: id, revision, expires: Date.now() + 10_000 } });
      navigate('/trips/' + encodeURIComponent(tripId));
    },
    onError: async error => {
      if (error instanceof ApiError && error.status === 409) {
        const revision = await refreshConflict(cache, tripId, id, locale);
        setStale(revision !== expectedRevision);
      }
    },
  });
  function toggle(index: number) {
    apply.reset();
    setExcluded(previous => previous.includes(index) ? previous.filter(i => i !== index) : [...previous, index]);
  }
  const editable = !readOnly && result.status === 'pending' && !stale;
  const conflict = apply.error instanceof ApiError && apply.error.status === 409;
  return <ProofComparison before={result.beforeSnapshot} after={after} ops={ops} selected={selected}
    toggle={editable ? toggle : undefined} busy={apply.isPending}>
    {stale && <p role="alert">{t('staleTrip')}</p>}
    {editable && <div className="decision">
      <div aria-live="polite">
        <strong>{t('selectedCount', { selected: selected.length, total: ops.length })}</strong>
        {!!excluded.length && <p>{t('selectionHint')}</p>}
      </div>
      {apply.isError && <p role="alert">{t(conflict ? 'conflict' : 'unavailable')}</p>}
      <div className="decision-buttons">
        <Link className="text-button" to={'/trips/' + encodeURIComponent(tripId)}>{t('keep')}</Link>
        <button className="action" disabled={!selected.length || apply.isPending} onClick={() => apply.mutate()}>
          <Check size={18} />{t(apply.isPending ? 'rechecking' : 'applyChanges')}
        </button>
      </div>
    </div>}
  </ProofComparison>;
}

export function OptimizeProofPage() {
  const { id = '', optId = '' } = useParams();
  const { t, locale } = useLocale();
  const online = useShell(state => state.online);
  const query = useQuery({
    queryKey: ['proof', id, optId, locale], queryFn: () => loadProof(id, optId, locale),
  });
  const result = query.data?.value;
  const proof = result?.proof;
  useEffect(() => { if (proof) completeDiagnosis(); }, [proof]);
  if (query.error) return <Missing kind={query.error instanceof ApiError && query.error.status === 404 ? 'notFound' : 'unavailable'} />;
  if (!query.data || !result) return <p role="status">{t('loading')}</p>;
  const { recorded = false, savedAt } = query.data;
  const { beforeSnapshot, afterSnapshot, status } = result;
  const calm = result.engineSource === 'no_significant_change' || proof?.engineSource === 'no_significant_change'
    || !result.appliedOps.length;
  const trip = '/trips/' + encodeURIComponent(id);
  return <div className="proof-page">
    <div className="proof-nav">
      <Link className="text-button" to={trip}><ArrowLeft size={17} />{t('open')}</Link>
      <h1>{beforeSnapshot.destination && beforeSnapshot.destination + ' · '}{t('proofTitle')}</h1>
      <Link className="text-button" to={trip + '/today'}>{t('today')}<ArrowRight size={17} /></Link>
    </div>
    <Source savedAt={savedAt} />
    {proof ? <>
      <ProofSummary result={result} proof={proof} recorded={recorded} calm={calm} />
      {(status === 'applied' || status === 'undone') && <p role="status" className="source">{t(status)}</p>}
      {!calm && afterSnapshot && <Proposal key={result.id} result={result} after={afterSnapshot}
        readOnly={recorded || !!savedAt || !online} />}
    </> : <OptimizationProgress key={result.id} result={result} onDone={query.refetch}
      offline={!!savedAt || !online || recorded} />}
  </div>;
}
