import { useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, ArrowUpRight, BookOpen, Feather, MapPin } from 'lucide-react';
import { useLocale } from '../i18n';
import { getDemoSummaries, getRecordedDemo } from '../lib/demo-bundle';
import { api } from '../lib/api';
import { useShell } from '../lib/pwa';
import { openDemo } from '../lib/travel';
import { Metrics, Switch, Timeline } from '../components/Itinerary';
import hero from '../assets/v2/home-hero.jpg';
import small from '../assets/v2/home-hero-420.webp';

export function Home() {
  const { t, locale } = useLocale();
  const [index, select] = useState(0);
  const [after, compare] = useState(true);
  const navigate = useNavigate();
  const cache = useQueryClient();
  const online = useShell(state => state.online);
  const summaries = useQuery({
    queryKey: ['demos', locale], queryFn: api.demos, enabled: online, staleTime: 300_000,
  });
  const demos = getDemoSummaries(locale);
  const demo = demos[index];
  const title = summaries.data?.find(item => item.slug === demo.slug)?.title ?? demo.title;
  const { optimization } = getRecordedDemo(demo.slug, locale);
  const snapshot = after ? optimization.afterSnapshot! : optimization.beforeSnapshot;
  const proof = optimization.proof!;
  const open = useMutation({
    mutationFn: () => openDemo(demo.slug, locale),
    onSuccess: ({ trip, optimization: result }) => {
      const recorded = trip.id.startsWith('recorded-');
      if (!recorded) void cache.invalidateQueries({ queryKey: ['trips'] });
      cache.setQueryData(['trip', trip.id, locale], { value: trip, recorded });
      cache.setQueryData(['proof', trip.id, result.id, locale], { value: result, recorded });
      navigate('/trips/' + trip.id + '/optimize/' + result.id);
    },
  });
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
          <h2><Feather />{t('plan')}</h2><p>“{t('prompt')}”</p>
          <strong>{t('next')} <ArrowRight size={18} /></strong>
        </Link>
        <button className="tile sample surface" onClick={() => open.mutate()} disabled={open.isPending}>
          <h2><BookOpen />{t('demo')}</h2><p>{title}</p>
          <strong>{t('savedMinutes', { minutes: proof.commuteMinutesSaved })}<ArrowRight size={18} /></strong>
        </button>
      </div>
      {open.isError && <p role="alert">{t('unavailable')}</p>}
    </section>

    <section className="preview surface" aria-label={t('proof')}>
      <div className="row">
        <h2>{t('proof')}</h2><Switch after={after} onChange={compare} />
      </div>
      <div className="cities" role="group" aria-label={t('choose')}>
        {demos.map(({ slug }, i) => <button key={slug} aria-pressed={i === index}
          onClick={() => select(i)} disabled={open.isPending}>
          {i === index && <MapPin size={16} />}{t(slug.split('-')[0])}
        </button>)}
      </div>
      <Metrics proof={proof} after={after} />
      <Timeline key={demo.slug} nodes={snapshot.nodes} zone={snapshot.timeZone} compact />
      <div className="preview-foot row">
        <span>{t('recorded')}</span>
        <button className="text-button" onClick={() => open.mutate()} disabled={open.isPending}>
          {open.isPending ? t('busy') : t('view')} <ArrowUpRight size={18} />
        </button>
      </div>
    </section>
  </div>;
}
