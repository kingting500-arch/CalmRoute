import { useState } from 'react';
import { Link, Navigate, useParams, useSearchParams } from 'react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ArrowUpRight, LockKeyhole, MapPin } from 'lucide-react';
import { type DemoSlug, type TripSnapshot } from '@huaixu/shared';
import { useLocale } from '../i18n';
import { getDemoSummaries, getRecordedDemo } from '../lib/demo-bundle';
import { api } from '../lib/api';
import { useShell } from '../lib/pwa';
import { openDemo } from '../lib/travel';
import { isFixed } from '../lib/offline';
import { Missing, Switch } from '../components/Itinerary';
import { ProofMetrics } from '../components/ProofMetrics';
import { RouteOverlaySvg } from '../components/RouteOverlaySvg';
import hero from '../assets/v2/home-hero.jpg';
import small from '../assets/v2/home-hero-420.webp';
import '../styles/landing.css';

// The art-directed example is separate from the versioned, solver-verified recordings.
const illustration = {
  scoreBefore: 54, scoreAfter: 81, commuteMinutesBefore: 232, commuteMinutesAfter: 158,
  blockedCountBefore: 3, blockedCountAfter: 0,
};
const hangzhou = 'hangzhou-2d-messy';

export function TryDemoPage() {
  const { slug } = useParams();
  const [params] = useSearchParams();
  const workbench = params.get('view') === 'workbench';
  const { t, locale } = useLocale();
  const cache = useQueryClient();
  const demo = getDemoSummaries(locale).find(item => item.slug === slug);
  // A single user navigation creates one clone, even under StrictMode.
  const open = useQuery({
    queryKey: ['try', slug, workbench], enabled: !!demo, staleTime: Infinity, gcTime: 0,
    retry: false, refetchOnReconnect: false,
    queryFn: async () => {
      const { trip, optimization } = await openDemo(demo!.slug, locale);
      const recorded = trip.id.startsWith('recorded-');
      if (!recorded) void cache.invalidateQueries({ queryKey: ['trips'] });
      cache.setQueryData(['trip', trip.id, locale], { value: trip, recorded });
      cache.setQueryData(['proof', trip.id, optimization.id, locale], { value: optimization, recorded });
      return '/trips/' + trip.id + (workbench ? '' : '/optimize/' + optimization.id);
    },
  });
  if (!demo || open.error) return <Missing kind={demo ? 'unavailable' : 'notFound'} />;
  return open.data ? <Navigate to={open.data} replace /> : <p role="status">{t('loading')}</p>;
}

function MiniSchedule({ snapshot, after, active }: { snapshot: TripSnapshot; after: boolean; active: boolean }) {
  const { t, locale } = useLocale();
  const clock = new Intl.DateTimeFormat(locale, { timeZone: snapshot.timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const stops = snapshot.nodes;
  const selected = stops.length > 4 ? [...stops.slice(0, 3), stops[stops.length - 1]] : stops;
  return <section className={after ? 'mini-after' : 'mini-before'} data-active={active}>
    <h3>{t(after ? 'afterTitle' : 'beforeTitle')}</h3>
    {selected.map(node => <div key={node.id}>
      <time dateTime={node.startTime}>{clock.format(Date.parse(node.startTime))}</time>
      {isFixed(node) && <LockKeyhole size={13} aria-label={t('fixed')} />}
      <span title={node.title}>{node.title}</span>
    </div>)}
  </section>;
}

function Preview() {
  const { t, locale } = useLocale();
  const [slug, select] = useState<DemoSlug>();
  const [after, compare] = useState(true);
  const demos = getDemoSummaries(locale);
  const { optimization } = getRecordedDemo(slug ?? hangzhou, locale);
  const { beforeSnapshot: before, afterSnapshot: revised, proof } = optimization;
  const city = t((slug ?? hangzhou).split('-')[0]);
  return <section className="preview surface" aria-label={t('proof')}>
    <div className="row preview-head">
      <h2>{slug ? t('recordedPreview', { city }) : t('illustration')}</h2>
      <Switch after={after} onChange={compare} />
    </div>
    <ProofMetrics compact figures={slug ? proof! : illustration} after={after} />
    <div className="mini-schedules">
      <MiniSchedule snapshot={before} after={false} active={!after} />
      <MiniSchedule snapshot={revised!} after active={after} />
    </div>
    <div className="preview-route">
      <RouteOverlaySvg compact before={before.nodes} after={revised!.nodes} focus={after ? 'after' : 'before'} />
      <div><h3>{t('routeSketch')}</h3><p>{t('routeHint')}</p></div>
    </div>
    <div className="cities" role="group" aria-label={t('choose')}>
      {demos.map(item => <button key={item.slug} aria-pressed={item.slug === slug} onClick={() => select(item.slug)}>
        {item.slug === slug && <MapPin size={16} />}{t(item.slug.split('-')[0])}
      </button>)}
      <Link className="text-button" to={'/try/' + (slug ?? hangzhou)}>{t('view')}<ArrowUpRight size={16} /></Link>
    </div>
    <p className="preview-foot">{slug ? t('demoNote') : t('previewNote')}</p>
  </section>;
}

export function LandingPage() {
  const { t, locale } = useLocale();
  const online = useShell(state => state.online);
  const summaries = useQuery({ queryKey: ['demos', locale], queryFn: api.demos, enabled: online, staleTime: 300_000 });
  const description = summaries.data?.find(item => item.slug === hangzhou)?.description;
  return <div className="landing">
    <section className="intro">
      <h1>{t('hero')}{locale !== 'en' && <span lang="en">Make room for the trip.</span>}</h1>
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
          <h2>{t('demoHangzhou')}</h2><p>{description || t('demoChallenge')}</p>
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
