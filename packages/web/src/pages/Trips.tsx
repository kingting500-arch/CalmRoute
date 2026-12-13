import { useEffect, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { OptStreamEvent, Trip, TripOptimization } from '@huaixu/shared';
import { ArrowRight, Clock3 } from 'lucide-react';
import { useLocale } from '../i18n';
import { api, ApiError } from '../lib/api';
import { loadProof, loadShare, loadTrip, recording } from '../lib/travel';
import { shiftLate } from '../lib/offline';
import { completeDiagnosis, useShell } from '../lib/pwa';
import { useTrips } from '../components/AppShell';
import { Metrics, Missing, Source, Switch, Timeline } from '../components/Itinerary';
import cover from '../assets/v2/hangzhou-cover.jpg';
import small from '../assets/v2/hangzhou-cover-420.webp';

function Waiting({ error }: { error: Error | null }) {
  const { t } = useLocale();
  if (!error) return <p role="status">{t('loading')}</p>;
  return <Missing kind={error instanceof ApiError && error.status === 404 ? 'notFound' : 'unavailable'} />;
}

export function TripsPage() {
  const query = useTrips();
  const { t } = useLocale();
  if (!query.data) return <Waiting error={query.error} />;
  return <section className="sheet surface">
    <h1>{t('trips')} ({query.data.length})</h1>
    {!query.data.length && <Missing kind="empty" />}
    {query.data.map(trip => <Link key={trip.id} to={'/trips/' + trip.id} className="row trip-link">
      <div><h2>{trip.title}</h2><p>{trip.startDate} – {trip.endDate}</p></div><ArrowRight />
    </Link>)}
  </section>;
}

function OnTheGo({ trip }: { trip: Trip }) {
  const { t } = useLocale();
  const [delayed, setDelayed] = useState(false);
  const nodes = trip.nodes ?? [];
  const zone = trip.timeZone ?? 'Asia/Shanghai';
  const now = new Date();
  const day = new Intl.DateTimeFormat('en', { timeZone: zone });
  const active = nodes.some(node => day.format(new Date(node.startTime)) === day.format(now));
  // Recorded samples are pinned to a Monday. Replay their first day outside its date.
  const from = trip.origin === 'demo' && !active && nodes.length ? nodes[0].startTime : now.toISOString();
  const preview = delayed ? shiftLate(nodes, from, zone) : nodes;
  return <>
    <button className="action" aria-pressed={delayed} onClick={() => setDelayed(!delayed)}>
      <Clock3 size={18} />{t(delayed ? 'reset' : 'late')}
    </button>
    <p role="status">{t('localOnly')}</p>
    <Timeline nodes={preview} zone={zone} />
    <Link className="text-button" to={'/trips/' + trip.id}>{t('open')}</Link>
  </>;
}

export function TripPage({ today = false }: { today?: boolean }) {
  const { id = '' } = useParams();
  const { locale, t } = useLocale();
  const online = useShell(state => state.online);
  const navigate = useNavigate();
  const query = useQuery({ queryKey: ['trip', id, locale], queryFn: () => loadTrip(id, locale) });
  const trip = query.data?.value;
  const optimize = useMutation({
    mutationFn: async () => recording(id, locale)?.optimization ?? api.optimize(id, { expectedRevision: trip?.revision }),
    onSuccess: result => navigate('/trips/' + id + '/optimize/' + result.id),
  });
  if (!query.data || !trip || query.error) return <Waiting error={query.error} />;
  return <section className="sheet surface">
    <h1>{trip.title}</h1><Source {...query.data} />
    {today ? <OnTheGo key={id} trip={trip} /> : <>
      {trip.destination === '杭州' && <img className="cover" src={cover} srcSet={small + ' 420w, ' + cover + ' 700w'} sizes="(max-width: 640px) 92vw, 700px" alt="" />}
      <Timeline nodes={trip.nodes ?? []} zone={trip.timeZone ?? 'Asia/Shanghai'} />
      <div className="row">
        <Link className="text-button" to={'/trips/' + id + '/today'}>{t('today')}</Link>
        <button className="action" disabled={optimize.isPending || (!query.data.recorded && (!online || !!query.data.savedAt))}
          onClick={() => optimize.mutate()}>{t(query.data.recorded ? 'view' : 'optimize')}</button>
      </div>
      {optimize.isError && <p role="alert">{t('unavailable')}</p>}
    </>}
  </section>;
}

function Progress({ result, onDone }: { result: TripOptimization; onDone: () => void }) {
  const { t } = useLocale();
  const [event, setEvent] = useState<OptStreamEvent | undefined>(result.progress.at(-1));
  const [failed, fail] = useState(false);
  useEffect(() => {
    if (result.progress.at(-1)?.stage === 'error') return;
    return api.stream(result.tripId, result.id, next => {
      setEvent(next);
      if (next.stage === 'done') onDone();
    }, () => fail(true));
  }, [result, onDone]);
  return <p role="status">{t(failed ? 'error' : event?.stage ?? 'reading')} {event?.skipped && t('skipped')}</p>;
}

export function ComparisonPage() {
  const { id = '', optId = '' } = useParams();
  const { locale, t } = useLocale();
  const [after, compare] = useState(true);
  const query = useQuery({ queryKey: ['proof', id, optId, locale], queryFn: () => loadProof(id, optId, locale) });
  const result = query.data?.value;
  useEffect(() => { if (result?.proof) completeDiagnosis(); }, [result]);
  if (!query.data || !result || query.error) return <Waiting error={query.error} />;
  const snapshot = after ? result.afterSnapshot : result.beforeSnapshot;
  return <section className="sheet surface">
    <h1>{t('proof')}</h1><Source {...query.data} />
    {result.proof && snapshot ? <>
      <div className="row">
        <strong>{snapshot.destination}</strong>
        <Switch after={after} onChange={compare} />
      </div>
      <Metrics proof={result.proof} after={after} />
      {result.locale === locale && result.verifiedReasons.map(reason => <p key={reason}>{reason}</p>)}
      <Timeline nodes={snapshot.nodes} zone={snapshot.timeZone} />
    </> : !query.data.savedAt && <Progress key={optId} result={result} onDone={query.refetch} />}
    <div className="row">
      <Link className="text-button" to={'/trips/' + id}>{t('open')}</Link>
      <Link className="action" to={'/trips/' + id + '/today'}>{t('today')} <ArrowRight size={18} /></Link>
    </div>
  </section>;
}

export function SharePage() {
  const { token = '' } = useParams();
  const { t } = useLocale();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const online = useShell(state => state.online);
  const query = useQuery({ queryKey: ['share', token], queryFn: () => loadShare(token), staleTime: 0 });
  const fork = useMutation({
    mutationFn: () => api.fork(token),
    onSuccess: ({ trip }) => {
      void cache.invalidateQueries({ queryKey: ['trips'] });
      navigate('/trips/' + trip.id);
    },
  });
  if (query.error instanceof ApiError && [403, 404, 410].includes(query.error.status)) return <Missing kind="expired" />;
  if (!query.data || query.error) return <Waiting error={query.error} />;
  const { trip, proof } = query.data.value;
  return <section className="sheet surface">
    <p>{t('share')}</p><h1>{trip.title}</h1><Source {...query.data} />
    {proof && <Metrics proof={proof} after />}
    <Timeline nodes={trip.nodes} zone={trip.timeZone} />
    <button disabled={!!query.data.savedAt || !online || fork.isPending} className="action" onClick={() => fork.mutate()}>{t('fork')}</button>
    {fork.isError && <p role="alert">{t('unavailable')}</p>}
  </section>;
}

export function StatusPage() {
  const { t, locale } = useLocale();
  const query = useQuery({ queryKey: ['status'], queryFn: api.status, staleTime: 0 });
  if (!query.data || query.error) return <Waiting error={query.error} />;
  const { configured, lastHour } = query.data;
  return <section className="sheet surface">
    <h1>{t('status')}</h1>
    <p>{t(configured ? 'configured' : 'unconfigured')}</p>
    <dl className="metrics">
      <div><dt>{t('calls')}</dt><dd>{lastHour.count}</dd></div>
      <div><dt>{t('success')}</dt><dd>{lastHour.successRate == null ? '—' : lastHour.successRate.toLocaleString(locale, { style: 'percent' })}</dd></div>
      <div><dt>{t('latency')}</dt><dd>{lastHour.avgLatencyMs == null ? '—' : lastHour.avgLatencyMs + ' ms'}</dd></div>
    </dl>
    <button className="action" onClick={() => void query.refetch()}>{t('refresh')}</button>
  </section>;
}
