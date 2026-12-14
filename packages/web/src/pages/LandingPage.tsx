import { useMemo, useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ArrowUpRight, LockKeyhole, MapPin } from 'lucide-react';
import { dayKey, type DemoSlug, type TripSnapshot } from '@huaixu/shared';
import { useLocale } from '../i18n';
import { getDemoPreview, getDemoSummaries } from '../lib/demo-bundle';
import { useShell } from '../lib/pwa';
import { openDemo } from '../lib/travel';
import { isFixed } from '../lib/offline';
import { Missing, Switch } from '../components/Itinerary';
import { ProofMetrics } from '../components/ProofMetrics';
import { RouteOverlaySvg } from '../components/RouteOverlaySvg';
import hero from '../assets/v2/home-hero.jpg';
import small from '../assets/v2/home-hero-420.webp';
import '../styles/landing.css';

const hangzhou = 'hangzhou-2d-messy';

export function TryDemoPage() {
  const { slug } = useParams();
  const [params] = useSearchParams();
  const workbench = params.get('view') === 'workbench';
  const { t, locale } = useLocale();
  const cache = useQueryClient();
  const demo = getDemoSummaries(locale).find(item => item.slug === slug);
  const online = useShell(state => state.online);
  // Reuse the same IDs across both entry links. Never restore the clone over later edits.
  const open = useQuery({
    queryKey: ['try', slug, online], enabled: !!demo, staleTime: Infinity, gcTime: 5 * 60_000,
    retry: false, refetchOnReconnect: false,
    queryFn: async () => {
      const { trip, optimization } = await openDemo(demo!.slug, locale);
      const recorded = trip.id.startsWith('recorded-');
      if (!recorded) void cache.invalidateQueries({ queryKey: ['trips'] });
      cache.setQueryData(['trip', trip.id, locale], { value: trip, recorded });
      cache.setQueryData(['proof', trip.id, optimization.id, locale], { value: optimization, recorded });
      return { tripId: trip.id, optId: optimization.id };
    },
  });
  if (!demo || open.error) return <Missing kind={demo ? 'unavailable' : 'notFound'} />;
  if (!open.data) return <p role="status">{t('loading')}</p>;
  const path = '/trips/' + open.data.tripId + (workbench ? '' : '/optimize/' + open.data.optId);
  return <Navigate to={path} replace />;
}

function MiniSchedule({ snapshot, risks }: { snapshot: TripSnapshot; risks?: Map<string, string> }) {
  const { t, locale } = useLocale();
  const clock = new Intl.DateTimeFormat(locale, { timeZone: snapshot.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const multiDay = snapshot.startDate !== snapshot.endDate;
  return <section className={risks ? 'mini-before' : 'mini-after'}>
    <h3>{t(risks ? 'beforeTitle' : 'afterTitle')}</h3>
    {snapshot.nodes.map(node => {
      const date = dayKey(node.startTime, snapshot.timeZone);
      const n = 1 + (Date.parse(date) - Date.parse(snapshot.startDate)) / 86400000;
      const risk = risks?.get(node.id);
      return <div className="mini-stop" key={node.id}>
        {multiDay && <span className="mini-day">{t('demoDay', { n })}</span>}
        <time dateTime={node.startTime}>{clock.format(Date.parse(node.startTime))}</time>
        <span className="mini-name">{node.title}{isFixed(node) && <LockKeyhole size={13} aria-label={t('fixed')} />}</span>
        {risk && <small>{t(risk)}</small>}
      </div>;
    })}
  </section>;
}

function Preview() {
  const { t, locale } = useLocale();
  const [slug, select] = useState<DemoSlug>(hangzhou);
  const [after, compare] = useState(true);
  const demos = getDemoSummaries(locale);
  const { before, after: revised, proof, risks } = useMemo(() => getDemoPreview(slug, locale), [slug, locale]);
  const demo = demos.find(item => item.slug === slug)!;
  return <section className="preview surface" aria-label={t('proof')}>
    <div className="row preview-head">
      <h2>{t('recordedPreview', { city: demo.destination })}</h2>
      <Switch after={after} onChange={compare} />
    </div>
    <ProofMetrics compact figures={proof} after={after} />
    <div className="mini-schedules">
      <MiniSchedule snapshot={after ? revised : before} risks={after ? undefined : risks} />
    </div>
    <div className="preview-route">
      <RouteOverlaySvg compact before={before.nodes} after={after ? revised.nodes : undefined}
        timeZone={before.timeZone} focus={after ? 'after' : 'before'} />
      <div><h3>{t('routeSketch')}</h3><p>{t(after ? 'routeHint' : 'routeOriginal')}</p></div>
    </div>
    <div className="cities" role="group" aria-label={t('choose')}>
      {demos.map(item => <button key={item.slug} aria-pressed={item.slug === slug} onClick={() => select(item.slug)}>
        {item.slug === slug && <MapPin size={16} />}{item.destination}
      </button>)}
      <Link className="text-button" to={'/try/' + slug}>{t('view')}<ArrowUpRight size={16} /></Link>
    </div>
    <p className="preview-foot">{t('recordedScores')}</p>
  </section>;
}

export function LandingPage() {
  const { t, locale } = useLocale();
  const sample = getDemoSummaries(locale).find(item => item.slug === hangzhou)!;
  return <div className="landing">
    <section className="intro">
      <h1>{t('hero')}</h1>
      <p>{t('intro')}</p>
      <img className="watercolor" src={hero} alt="" srcSet={small + ' 420w, ' + hero + ' 700w'}
        sizes="(max-width: 640px) 94vw, 650px" width="700" height="360" />
      <div className="entries">
        <Link className="check" to="/import">
          <div><h2>{t('check')}</h2><p>{t('checkNote')}</p></div>
          <strong>{t('start')} <ArrowRight size={18} /></strong>
        </Link>
        <Link className="tile surface" to="/plan">
          <h2>{t('plan')}</h2><p>“{t('prompt')}”</p>
          <strong>{t('next')} <ArrowRight size={18} /></strong>
        </Link>
        <Link className="tile sample surface" to={'/try/' + hangzhou + '?view=workbench'}>
          <h2>{t('demoHangzhou')}</h2><p>{sample.description}</p>
          <strong>{t('open')}<ArrowRight size={18} /></strong>
        </Link>
      </div>
      <div className="more-demos"><span>{t('demoLinks')}</span>
        <Link className="text-button" to="/try/chengdu-1d-foodie">{t('chengduTrip')}<ArrowUpRight size={15} /></Link>
        <Link className="text-button" to="/try/beijing-2d-family">{t('beijingTrip')}<ArrowUpRight size={15} /></Link>
      </div>
    </section>
    <Preview />
  </div>;
}
