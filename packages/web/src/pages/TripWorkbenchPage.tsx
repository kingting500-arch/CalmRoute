import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate, useParams } from 'react-router';
import { dayKey, isLocked, isStop, type CreateNodeDto, type OptimizeRequest, type Trip, type TripNode } from '@huaixu/shared';
import { AlertTriangle, Check, CircleGauge, Clock3, Compass, Copy, Share2, Sparkles, X } from 'lucide-react';
import { useLocale } from '../i18n';
import { demoStops } from '../i18n/showcase';
import { api, ApiError } from '../lib/api';
import { completeDiagnosis, forgetUndo, restoreUndo, useShell } from '../lib/pwa';
import { useUndoOptimization } from '../lib/optimization-change';
import { hasCoordinates } from '../lib/navigation';
import { loadTrip, recording, type Reading } from '../lib/travel';
import { diagnose } from '../lib/workbench';
import { AdjustBar } from '../components/AdjustBar';
import { DailyTimeline } from '../components/DailyTimeline';
import { TripDiagnostics } from '../components/TripDiagnostics';
import { RouteSketch } from '../components/RouteSketch';
import { Missing, Source } from '../components/Itinerary';
import { WorkbenchDialog } from '../components/WorkbenchDialog';
import '../styles/workbench.css';

type Pace = NonNullable<OptimizeRequest['pace']>;
const paces: [Pace, string][] = [['relaxed', 'wbRelaxed'], ['balanced', 'wbBalanced'], ['compact', 'wbCompact']];
const tabs = [['timeline', 'wbTimeline'], ['route', 'wbRoute'], ['radar', 'wbRisks']] as const;
type Tab = typeof tabs[number][0];

function useMobile() {
  const [mobile, set] = useState(() => window.matchMedia('(max-width: 639px)').matches);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 639px)');
    const change = () => set(query.matches);
    query.addEventListener('change', change);
    return () => query.removeEventListener('change', change);
  }, []);
  return mobile;
}

function Heading({ trip, disabled }: { trip: Trip; disabled: boolean }) {
  const { t, locale } = useLocale();
  const [copied, setCopied] = useState(false);
  const share = useMutation({
    mutationFn: async () => {
      const { shareToken } = await api.createShare(trip.id);
      const url = new URL('/s/' + encodeURIComponent(shareToken), window.location.origin).href;
      try { await navigator.clipboard.writeText(url); setCopied(true); }
      catch { setCopied(false); }
      return url;
    },
  });
  const date = new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric', timeZone: 'UTC' });
  return <div className="wb-head">
    <div className="wb-title">
      <h1 title={trip.title}>{trip.title}</h1>
      <span>{date.format(Date.parse(trip.startDate))} – {date.format(Date.parse(trip.endDate))}</span>
    </div>
    <Link className="wb-secondary" data-testid="today-link" to={'/trips/' + encodeURIComponent(trip.id) + '/today'}>
      <Compass size={17} />{t('today')}
    </Link>
    <button className="wb-secondary wb-share" data-testid="share-create" aria-label={t('wbShare')}
      disabled={disabled || share.isPending} onClick={() => share.mutate()}><Share2 size={17} /><span>{t('wbShare')}</span></button>
    {share.data && <WorkbenchDialog title={t(copied ? 'wbCopied' : 'wbManual')} close={share.reset}>
      <input aria-label={t('wbShare')} readOnly value={share.data} onFocus={event => event.target.select()} />
      <div className="row">
        <button className="text-button" onClick={async event => {
          const field = event.currentTarget.closest('dialog')?.querySelector('input');
          try { await navigator.clipboard.writeText(share.data); setCopied(true); }
          catch { setCopied(false); field?.select(); }
        }}>{copied ? <Check size={16} /> : <Copy size={16} />}{t(copied ? 'wbCopied' : 'wbManual')}</button>
        <Link className="action" data-testid="share-link" to={new URL(share.data).pathname}>{t('wbPublic')}</Link>
      </div>
    </WorkbenchDialog>}
    {share.isError && <button className="banner" role="alert" onClick={share.reset}>{t('unavailable')}<X size={16} /></button>}
  </div>;
}

function OptimizeLauncher({ trip, recorded, disabled, mobile, conflict }: {
  trip: Trip; recorded?: boolean; disabled: boolean; mobile: boolean; conflict: () => void;
}) {
  const { t, locale } = useLocale();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const [open, show] = useState(false);
  const [preference, setPreference] = useState('');
  const [pace, setPace] = useState<Pace>(trip.metadata?.pace === 'packed' ? 'compact' : trip.metadata?.pace ?? 'balanced');
  const request = useRef<{ params: string; key: string }>();
  const optimize = useMutation({
    mutationFn: async () => {
      const options = { expectedRevision: trip.revision, pace, preference: preference.trim() || undefined };
      const params = JSON.stringify([locale, options]);
      if (request.current?.params !== params) request.current = { params, key: crypto.randomUUID() };
      return recording(trip.id, locale)?.optimization ?? api.optimize(trip.id, { ...options, idempotencyKey: request.current.key });
    },
    onSuccess: value => {
      cache.setQueryData(['proof', trip.id, value.id, locale], { value, recorded });
      navigate('/trips/' + encodeURIComponent(trip.id) + '/optimize/' + encodeURIComponent(value.id));
    },
    onError: error => { if (error instanceof ApiError && error.status === 409) conflict(); },
  });
  const label = t(recorded ? 'view' : 'optimize');
  const form = <form className="wb-launcher" onSubmit={event => { event.preventDefault(); if (!optimize.isPending) optimize.mutate(); }}>
    {!recorded && <>
      <div className="segments" role="group" aria-label={t('wbPace')}>
        {paces.map(([value, key]) => <button key={value} type="button" aria-pressed={pace === value}
          onClick={() => setPace(value)}>{t(key)}</button>)}
      </div>
      <input aria-label={t('wbPreference')} placeholder={t('wbPreference')} value={preference} maxLength={120}
        onChange={e => setPreference(e.target.value)} />
      {preference.trim() && trip.origin === 'demo' && <p>{t('wbSampleHint')}</p>}
    </>}
    {optimize.isError && <p role="alert">{t(optimize.error instanceof ApiError && optimize.error.status === 409 ? 'wbStale' : 'unavailable')}</p>}
    <button className="action" data-testid="optimize-launch" disabled={disabled || optimize.isPending}>
      <Sparkles size={19} />{optimize.isPending ? t('busy') : label}
    </button>
  </form>;
  return mobile ? <>
    <button className="action" data-testid="optimize-open" disabled={disabled} onClick={() => show(true)}><Sparkles size={18} />{label}</button>
    {open && <WorkbenchDialog title={label} close={() => show(false)} busy={optimize.isPending}>{form}</WorkbenchDialog>}
  </> : form;
}

function Workbench({ reading, refreshing }: { reading: Reading<Trip>; refreshing: boolean }) {
  const { t, locale } = useLocale();
  const { value: trip, recorded, savedAt } = reading;
  const { id, revision } = trip;
  const cache = useQueryClient();
  const online = useShell(s => s.online);
  const readOnly = !online || !!recorded || !!savedAt || !revision;
  const mobile = useMobile();
  const [tab, setTab] = useState<Tab>('timeline');
  const [day, setDay] = useState<string>();
  const [selected, setSelected] = useState<string>();
  const [hover, setHover] = useState<string>();
  const [message, setMessage] = useState<string>();
  const container = useRef<HTMLDivElement>(null);
  const stored = useShell(s => s.lastUndo.get(id));
  const request = useShell(s => s.timelineRequest);
  const undo = useUndoOptimization(id, 'backup');
  useEffect(() => { restoreUndo(id); }, [id]);
  useEffect(() => {
    // On return from Apply, React Query can still be showing the pre-apply trip.
    if (!refreshing && !readOnly && stored && stored.revision !== revision) forgetUndo(stored);
  }, [refreshing, readOnly, stored, revision]);
  useEffect(() => {
    if (request?.tripId !== id) return;
    setDay(request.day === 'backup' ? 'backup' : undefined);
    setTab('timeline');
    setSelected(undefined);
    setHover(undefined);
    useShell.setState({ timelineRequest: undefined });
    requestAnimationFrame(() => {
      container.current?.querySelector('.wb-days [aria-pressed=true]')?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    });
  }, [request, id]);
  const key = ['insights', id, revision];
  const insight = useQuery({ queryKey: key, queryFn: () => api.insights(id), enabled: !readOnly, retry: false });
  const report = useMemo(() => diagnose(trip.origin === 'demo' && locale !== 'zh-CN' ? {
    ...trip, nodes: demoStops(trip.nodes ?? [], locale),
    backupNodes: trip.backupNodes && demoStops(trip.backupNodes, locale),
  } : trip, insight.data), [trip, insight.data, locale]);
  const attempts = useRef(0);
  const { refetch, isFetching, dataUpdatedAt } = insight;
  useEffect(() => { attempts.current = 0; }, [id, revision]);
  useEffect(() => {
    const status = report.insight?.coverage?.map?.status;
    if (readOnly || report.demo || isFetching || attempts.current >= 2
      || (status !== 'partial' && status !== 'timeout' && status !== 'not_requested')) return;
    const missing = [...report.days.values()].some(day => day.filter(isStop).some((to, i, stops) => {
      const from = stops[i - 1];
      return from && hasCoordinates(from) && hasCoordinates(to) && !report.facts.routes?.some(route =>
        route.source === 'tencent_map' && route.fromNodeId === from.id && route.toNodeId === to.id);
    }));
    if (!missing) return;
    const timer = window.setTimeout(() => {
      if (!navigator.onLine) return;
      attempts.current++;
      void refetch({ cancelRefetch: false });
    }, attempts.current ? 3200 : 2200);
    return () => window.clearTimeout(timer);
  }, [report, readOnly, isFetching, dataUpdatedAt, refetch]);
  const { snapshot, days, score, travel, issues, blocked } = report;
  const dates = days.size ? [...days.keys()] : [trip.startDate];
  const date = day === 'backup' || (day && dates.includes(day)) ? day : dates[0];
  const index = Math.max(0, dates.indexOf(date));
  const current = dates[index];
  const active = hover ?? selected;
  const time = new Intl.DateTimeFormat(locale, { month: 'numeric', day: 'numeric', timeZone: 'UTC' });
  useEffect(() => { if (snapshot.nodes.length) completeDiagnosis(); }, [snapshot.nodes.length]);
  useEffect(() => {
    if (!message) return;
    const timer = window.setTimeout(() => setMessage(undefined), 4200);
    return () => clearTimeout(timer);
  }, [message]);

  async function refresh() {
    void cache.invalidateQueries({ queryKey: ['trips'] });
    await cache.invalidateQueries({ queryKey: ['trip', id] });
  }
  function failure(error: Error) {
    if (error instanceof ApiError && error.status === 409) {
      setMessage('wbStale');
      void refresh();
    } else setMessage('unavailable');
  }
  const syncFacts = useMutation({
    mutationFn: async () => {
      await api.refreshInsights(id);
      return api.insights(id);
    },
    onSuccess: data => cache.setQueryData(key, data),
    onError: failure,
  });
  const update = useMutation({
    mutationFn: async (input: TripNode | CreateNodeDto | string) => {
      if (typeof input === 'string') {
        const result = await api.applyInsight(id, report.insight!.snapshotId, input, snapshot.revision);
        cache.setQueryData(['insights', id, result.tripRevision], result.insight);
      } else if ('id' in input) {
        await api.patchNode(id, input.id, { isLocked: !isLocked(input), expectedRevision: revision });
      } else await api.createNode(id, { ...input, expectedRevision: revision });
    },
    onSuccess: async (_, input) => {
      await refresh();
      if (typeof input === 'string') setMessage('wbResolved');
    },
    onError: failure,
  });
  const disabled = readOnly || update.isPending || undo.busy;
  const last = !readOnly && stored?.tripId === id && stored.revision === revision ? stored : undefined;
  function reveal(nodeId: string) {
    requestAnimationFrame(() => {
      const ticket = container.current?.querySelector('[data-node-id="' + CSS.escape(nodeId) + '"]');
      ticket?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    });
  }
  function select(nodeId: string) {
    const node = snapshot.nodes.find(n => n.id === nodeId);
    if (!node) return;
    setDay(dayKey(node.startTime, snapshot.timeZone));
    setSelected(nodeId);
    setHover(undefined);
    setTab('timeline');
    reveal(nodeId);
  }
  const adjust = <AdjustBar snapshot={snapshot} date={current} selected={selected}
    disabled={disabled || date === 'backup'} mobile={mobile} refresh={refresh} />;
  const optimize = <OptimizeLauncher trip={trip} mobile={mobile} recorded={recorded}
    disabled={(!recorded && disabled) || !snapshot.nodes.length} conflict={refresh} />;
  return <div className="workbench" data-testid="workbench" ref={container}>
    <Heading trip={trip} disabled={readOnly} />
    <Source {...reading} />
    {mobile && <>
      <div className="wb-overview">
        <span><CircleGauge size={16} />{t('wbComfortShort')} <b>{score ?? '—'}</b></span>
        <span><AlertTriangle size={15} />{blocked} {t('wbBlocking')}</span>
        <span><Clock3 size={15} />{travel == null ? '—' : (travel >= 60 ? Math.floor(travel / 60) + t('hourShort') : '') + travel % 60 + t('minuteShort')} {t('wbTravel')}</span>
      </div>
      <div className="segments wb-tabs">
        {tabs.map(([name, label]) => <button key={name} data-testid={'tab-' + name}
          aria-pressed={tab === name} onClick={() => { setTab(name); setHover(undefined); }}>
          {t(label)}{name === 'radar' && ' (' + issues.length + ')'}
        </button>)}
      </div>
    </>}
    <div className="wb-grid" data-panel={tab}>
      <section className="surface wb-left" aria-label={t('wbTimeline')}>
        <div className="wb-days">
          {dates.map((value, i) => <button key={value} data-testid="day-tab" aria-pressed={date === value}
            onClick={() => { setDay(value); setSelected(undefined); setHover(undefined); }}>
            {t('wbDay', { n: i + 1 })} · {time.format(Date.parse(value))}
          </button>)}
          <button data-has-items={!!snapshot.backupNodes?.length} aria-pressed={date === 'backup'}
            onClick={() => { setDay('backup'); setTab('timeline'); setSelected(undefined); setHover(undefined); }}>
            {t('wbBackup')} ({snapshot.backupNodes?.length ?? 0})
          </button>
        </div>
        <DailyTimeline key={date} report={report} date={date} active={active} disabled={disabled}
          lastOptimization={last && { count: last.backupCount, undo: () => undo.mutate(last, {
            onError: error => setMessage(error instanceof ApiError && error.status === 409 ? 'wbStale' : 'unavailable'),
          }) }}
          select={setSelected} hover={setHover} busy={update.isPending} clear={() => setMessage(undefined)}
          error={update.isError ? message : undefined} save={(value, done) => update.mutate(value, { onSuccess: done })} />
        {!mobile && adjust}
      </section>
      <section className="surface wb-map">
        <RouteSketch nodes={days.get(current) ?? []} zone={snapshot.timeZone} destination={trip.destination}
          facts={report.facts} mode={trip.metadata?.preferredTransport} dayIndex={index} activeId={active}
          onSelect={select} onHover={value => { setHover(value); if (value && !mobile) reveal(value); }} />
      </section>
      <section className="surface wb-right" aria-label={t('wbRadar')}>
        <TripDiagnostics report={report} select={select} disabled={disabled} fix={value => update.mutate(value)}
          refresh={syncFacts.mutate} refreshing={syncFacts.isPending} local={insight.isError || !!savedAt} />
        {!mobile && optimize}
      </section>
    </div>
    {mobile && <div className="wb-dock">{adjust}{optimize}</div>}
    {message && <aside className="banner wb-message" role={message === 'wbResolved' ? 'status' : 'alert'}>
      {t(message)}<button aria-label={t('close')} onClick={() => setMessage(undefined)}><X size={17} /></button>
    </aside>}
  </div>;
}

export function TripWorkbenchPage() {
  const { id = '' } = useParams();
  const { t, locale } = useLocale();
  const query = useQuery({ queryKey: ['trip', id, locale], queryFn: () => loadTrip(id, locale), refetchOnReconnect: 'always' });
  if (query.error) return <Missing kind={query.error instanceof ApiError && query.error.status === 404 ? 'notFound' : 'unavailable'} />;
  if (!query.data) return <p role="status">{t('loading')}</p>;
  return <Workbench key={id} reading={query.data} refreshing={query.isFetching} />;
}
