import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useParams } from 'react-router';
import { ArrowLeft, Check, Clock3, CloudCheck, CloudUpload, LockKeyhole, Navigation, TimerReset, WifiOff } from 'lucide-react';
import { isLocked, type Trip, type TripInsight, type TripNode } from '@huaixu/shared';
import { useLocale } from '../i18n';
import { onTripText } from '../i18n/ontrip';
import { publicText } from '../i18n/public';
import { Missing } from '../components/Itinerary';
import { api, ApiError } from '../lib/api';
import { mapLinks } from '../lib/navigation';
import { clearOnTrip, readOnTrip, saveOnTrip, saveTrip } from '../lib/offline';
import { completed, editOnTrip, syncOnTrip, todayStops, type OnTripDraft, type StopAction } from '../lib/ontrip';
import { useShell } from '../lib/pwa';
import { loadTrip, type Reading } from '../lib/travel';
import '../styles/ontrip.css';

export function OnTripPage() {
  const { id = '' } = useParams();
  const { locale, t } = useLocale();
  const query = useQuery({
    queryKey: ['trip', id, locale], queryFn: () => loadTrip(id, locale), refetchOnReconnect: 'always',
  });
  if (query.error) return <Missing kind={query.error instanceof ApiError && query.error.status === 404 ? 'notFound' : 'unavailable'} />;
  if (!query.data) return <p role="status">{t('loading')}</p>;
  return <Today key={id + query.data.value.userId} reading={query.data} syncedAt={query.data.savedAt ?? query.dataUpdatedAt} />;
}

function Today({ reading, syncedAt }: { reading: Reading<Trip>; syncedAt: number }) {
  const { locale, t } = useLocale();
  const copy = onTripText(locale);
  const maps = publicText(locale);
  const { id, userId } = reading.value;
  const online = useShell(state => state.online);
  const cache = useQueryClient();
  const draftKey = ['on-trip', userId, id];
  const { data: draft } = useQuery({
    queryKey: draftKey, queryFn: async () => (await readOnTrip(userId, id)) ?? null, staleTime: Infinity,
  });
  const [now, setNow] = useState(Date.now);
  const [noRoom, setNoRoom] = useState(false);
  const [unsaved, setUnsaved] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000);
    return () => clearInterval(timer);
  }, []);

  const trip = draft?.value ?? reading.value;
  const insight = cache.getQueryData<TripInsight>(['insights', id, trip.revision]);
  const { zone, date, preview, current, next, rest, source, minutes, leaveBy } = todayStops(trip, now, insight);
  const clock = new Intl.DateTimeFormat(locale, { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const day = new Intl.DateTimeFormat(locale, { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' });
  const wait = leaveBy == null ? null : Math.ceil((leaveBy - now) / 60_000);

  async function persist(value: OnTripDraft) {
    setUnsaved(!await saveOnTrip(value));
    cache.setQueryData(draftKey, value);
  }
  const edit = useMutation({
    mutationFn: async ({ node, action }: { node: TripNode; action: StopAction }) => {
      const value = editOnTrip(draft ?? { value: trip, savedAt: syncedAt, pending: [] }, node, action);
      setNoRoom(!value);
      if (value) await persist(value);
    },
  });
  const sync = useMutation({
    mutationFn: async (pending: OnTripDraft | null) => {
      if (pending) {
        // Save a checkpoint after each acknowledged revision, including when
        // connectivity drops between the write and reading the new snapshot.
        for (const [index, change] of pending.pending.entries()) {
          await syncOnTrip(id, change);
          await persist({ ...pending, value: { ...trip, revision: change.expectedRevision + 1 },
            pending: pending.pending.slice(index + 1) });
        }
      }
      await cache.cancelQueries({ queryKey: ['trip', id] });
      const { trip: latest } = await api.getTrip(id);
      await saveTrip(userId, latest);
      await clearOnTrip(userId, id);
      return latest;
    },
    onSuccess: latest => {
      cache.setQueriesData({ queryKey: ['trip', id] }, { value: latest });
      cache.setQueryData(draftKey, null);
      void cache.invalidateQueries({ queryKey: ['trips'] });
      void cache.invalidateQueries({ queryKey: ['insights', id] });
    },
  });
  // Auto-replay once per online session. A conflict keeps the local copy
  // visible until the traveller chooses to reload the server version.
  const started = useRef(false);
  const { mutate: replay, isPending: syncing } = sync;
  useEffect(() => {
    if (!online || !draft) started.current = false;
    if (!online || !draft || reading.recorded || started.current || syncing) return;
    started.current = true;
    replay(draft);
  }, [online, draft, reading.recorded, replay, syncing]);

  if (draft === undefined) return <p role="status">{t('loading')}</p>;
  const busy = edit.isPending || syncing || Boolean(draft && online && !reading.recorded);
  const conflict = sync.error instanceof ApiError && sync.error.status === 409;
  const offline = !online || !!reading.savedAt;
  function time(node: TripNode) {
    return <time dateTime={node.startTime}>{clock.format(Date.parse(node.startTime))}–{clock.format(Date.parse(node.endTime))}</time>;
  }
  function stop(node: TripNode, isNext: boolean) {
    const links = mapLinks(node, trip.metadata?.preferredTransport);
    const label = isNext ? 'next' : !preview && Date.parse(node.startTime) > now ? 'first' : 'now';
    return <article className={'surface ontrip-card ' + (isNext ? 'ontrip-next' : 'ontrip-current')} data-node-id={node.id}>
      <div className="ontrip-meta">{copy(label)} · {time(node)}
        {isLocked(node) && <LockKeyhole size={16} aria-label={t('fixed')} />}
      </div>
      <h2>{node.title}</h2>
      {isNext && <p className="ontrip-depart">{minutes == null || leaveBy == null ? copy('unknown') : <>
        {copy(source, minutes)} · {copy('depart', clock.format(leaveBy))}
        {!preview && wait != null && <strong><Clock3 size={15} />{wait > 0 ? copy('left', wait) : copy('leave')}</strong>}
      </>}</p>}
      <div className="ontrip-actions">
        {links && <div className="ontrip-links" role="group" aria-label={copy('directions')}>
          <a href={links.tencent} rel="noreferrer" target="_blank"><Navigation size={15} />{maps('tencent')}</a>
          <a href={links.amap} rel="noreferrer" target="_blank">{maps('amap')}</a>
        </div>}
        <button disabled={busy} onClick={() => edit.mutate({ node, action: 'done' })}><Check size={16} />{copy('markDone')}</button>
        <button disabled={busy} onClick={() => edit.mutate({ node, action: 'skipped' })}>{copy('skip')}</button>
      </div>
    </article>;
  }
  return <section className="ontrip">
    <div className="ontrip-head">
      <Link to={'/trips/' + id} aria-label={t('open')}><ArrowLeft size={21} /></Link>
      <h1>{copy(preview ? 'preview' : 'today')} · {trip.destination || trip.title}</h1>
      <span>{day.format(Date.parse(date))}</span>
    </div>
    {offline && <div className="notice ontrip-offline" role="status"><WifiOff size={17} />
      {reading.recorded ? copy('sample') : copy('offline', clock.format(draft?.savedAt ?? syncedAt))}
    </div>}
    {reading.recorded && !offline && <p className="source">{t('recorded')} · {t('demoNote')}</p>}
    <div className="ontrip-cards">
      {current ? stop(current, false) : <p className="surface ontrip-card">{copy(rest.length ? 'empty' : 'none')}</p>}
      {next && stop(next, true)}
    </div>
    {current && <div className="surface ontrip-delay">
      <h2>{copy('catchup')}</h2>
      <button className="ontrip-late" disabled={busy} onClick={() => edit.mutate({ node: current, action: 'delay30' })}>
        <TimerReset size={19} />{t('late')}
      </button>
      <p role="status">{copy(noRoom ? 'noRoom' : 'protected')}</p>
    </div>}
    {draft ? <div className="ontrip-pending" role="status">
      <span><CloudUpload size={17} />{copy(unsaved ? 'unsaved' : reading.recorded ? 'local' : !online ? 'pending'
        : sync.isError ? conflict ? 'conflict' : 'failed' : 'syncing')}</span>
      {reading.recorded && <button onClick={async () => {
        await clearOnTrip(userId, id);
        cache.setQueryData(draftKey, null);
        setNoRoom(false);
      }}>{t('reset')}</button>}
      {sync.isError && online && <button onClick={() => replay(conflict ? null : draft)}>{copy(conflict ? 'discard' : 'retry')}</button>}
    </div> : sync.isSuccess && <div className="ontrip-synced" role="status"><CloudCheck size={17} />{copy('synced')}</div>}
    {edit.isError && <p role="alert">{t('unavailable')}</p>}
    {rest.length > 0 && <ol className="ontrip-rest" aria-label={copy('following')}>{rest.map(node =>
      <li key={node.id} data-node-id={node.id} className="surface">
        <div>{time(node)}<h3>{node.title}</h3></div>
        {completed(node) ? copy(completed(node)!) : isLocked(node) && <span><LockKeyhole size={15} />{t('fixed')}</span>}
      </li>)}</ol>}
  </section>;
}
