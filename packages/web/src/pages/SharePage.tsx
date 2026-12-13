import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useParams } from 'react-router';
import { dayKey, type SharedTripNode, type ShareView } from '@huaixu/shared';
import { BookOpen, CalendarDays, Copy, Route, Sparkles } from 'lucide-react';
import { Missing, Source } from '../components/Itinerary';
import { ProofMetrics } from '../components/ProofMetrics';
import { RouteSketch } from '../components/RouteSketch';
import { useLocale } from '../i18n';
import { publicText } from '../i18n/public';
import { api, ApiError } from '../lib/api';
import { useShell } from '../lib/pwa';
import { loadShare } from '../lib/travel';
import '../styles/public.css';

function SharedItinerary({ trip }: { trip: ShareView['trip'] }) {
  const { locale } = useLocale();
  const text = publicText(locale);
  const [selected, setDay] = useState(0);
  const [active, setActive] = useState<string>();
  const [hover, setHover] = useState<string>();
  const zone = trip.timeZone;
  // Keep the public renderer independent of private metadata, even for cached responses.
  const days = useMemo(() => {
    const groups = new Map<string, SharedTripNode[]>();
    const sorted = [...trip.nodes].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime) || a.sortOrder - b.sortOrder);
    for (const { id, tripId, type, title, location, startTime, endTime, sortOrder } of sorted) {
      const key = dayKey(startTime, zone);
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push({ id, tripId, type, title, location, startTime, endTime, sortOrder });
    }
    return [...groups.values()];
  }, [trip.nodes, zone]);
  const day = days[selected] ? selected : 0;
  const stops = days[day] ?? [];
  const date = new Intl.DateTimeFormat(locale, { timeZone: zone, month: 'short', day: 'numeric', weekday: 'short' });
  const clock = new Intl.DateTimeFormat(locale, { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const activeId = hover ?? active ?? stops[0]?.id;
  return <div className="share-itinerary">
    <section className="share-timeline surface">
      <h2><Route size={20} />{text('timeline')}</h2>
      <div className="days" role="group" aria-label={text('timeline')}>
        {days.map(([first], i) => <button key={first.id} aria-pressed={day === i}
          onClick={() => { setDay(i); setActive(undefined); setHover(undefined); }}>
          {date.format(Date.parse(first.startTime))}
        </button>)}
      </div>
      {!stops.length && <p>{text('emptyDay')}</p>}
      <ol>{stops.map((node, i) => <li key={node.id}>
        <button aria-pressed={activeId === node.id} onClick={() => setActive(node.id)}
          onMouseEnter={() => setHover(node.id)} onMouseLeave={() => setHover(undefined)}
          onFocus={() => setHover(node.id)} onBlur={() => setHover(undefined)}>
          <span>{i + 1}</span>
          <time dateTime={node.startTime}>{clock.format(Date.parse(node.startTime))}–{clock.format(Date.parse(node.endTime))}</time>
          <strong>{node.title}</strong>
        </button>
      </li>)}</ol>
    </section>
    <div className="share-route surface">
      <RouteSketch nodes={stops} zone={zone} destination={trip.destination} dayIndex={day}
        activeId={activeId} onHover={setHover} onSelect={setActive} />
    </div>
  </div>;
}

export function SharePage() {
  const { token = '' } = useParams();
  const { t, locale } = useLocale();
  const text = publicText(locale);
  const navigate = useNavigate();
  const cache = useQueryClient();
  const online = useShell(s => s.online);
  const query = useQuery({ queryKey: ['share', token], queryFn: () => loadShare(token), staleTime: 0 });
  const fork = useMutation({
    mutationFn: () => api.fork(token),
    onSuccess: ({ trip }) => {
      void cache.invalidateQueries({ queryKey: ['trips'] });
      navigate('/trips/' + encodeURIComponent(trip.id));
    },
  });
  if (query.error instanceof ApiError && [403, 404, 410].includes(query.error.status)) return <Missing kind="expired" />;
  if (query.error) return <Missing kind="unavailable" />;
  if (!query.data) return <p role="status">{t('loading')}</p>;
  const { trip, proof } = query.data.value;
  const date = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
  const format = (value: string) => date.format(Date.parse(value));
  return <article className="share-page">
    <header className="share-heading row">
      <div>
        <strong><BookOpen size={17} />{text('public')}</strong>
        <h1>{trip.title}</h1>
        <p><CalendarDays size={16} />{format(trip.startDate)}{trip.startDate !== trip.endDate && ' – ' + format(trip.endDate)}</p>
      </div>
      <button className="action share-fork" disabled={!!query.data.savedAt || !online || fork.isPending}
        onClick={() => fork.mutate()}><Copy size={17} />{t(fork.isPending ? 'busy' : 'fork')}{!fork.isPending && ' (Fork)'}</button>
    </header>
    <Source {...query.data} />
    {fork.isError && <p role="alert">{text('forkFailed')}</p>}
    <section className="share-proof surface">
      <h2><Sparkles size={19} />Calm Proof · {text('latest')}</h2>
      {proof ? <ProofMetrics figures={proof} /> : <p>{text('noProof')}</p>}
    </section>
    <SharedItinerary key={token} trip={trip} />
  </article>;
}
