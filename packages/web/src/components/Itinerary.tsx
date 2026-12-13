import { useState } from 'react';
import { Link } from 'react-router';
import { motion, useReducedMotion } from 'framer-motion';
import { Clock3, LockKeyhole, NotebookText } from 'lucide-react';
import type { CalmProof, SharedTripNode, TripNode } from '@huaixu/shared';
import { useLocale } from '../i18n';
import { isFixed } from '../lib/offline';
import empty from '../assets/v2/search-empty.jpg';
import expired from '../assets/v2/share-expired.jpg';
import network from '../assets/v2/network-error.jpg';
import lake from '../assets/v2/thumb-lake.jpg';
import street from '../assets/v2/thumb-street.jpg';
import meal from '../assets/v2/thumb-meal.jpg';
import rest from '../assets/v2/thumb-rest.jpg';

export function Missing({ kind = 'notFound' }: { kind?: 'notFound' | 'expired' | 'unavailable' | 'empty' }) {
  const { t } = useLocale();
  return <section className="empty">
    <img src={kind === 'expired' ? expired : kind === 'unavailable' ? network : empty} alt="" />
    <h2>{t(kind)}</h2><Link className="action" to="/">{t('home')}</Link>
  </section>;
}

export function Source({ recorded, savedAt }: { recorded?: boolean; savedAt?: number }) {
  const { t, locale } = useLocale();
  if (recorded) return <p className="source"><NotebookText size={17} />{t('recorded')} · {t('demoNote')}</p>;
  if (savedAt) return <p className="source"><Clock3 size={17} />{t('saved', {
    time: new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' }).format(savedAt),
  })}</p>;
  return null;
}

export function Switch({ after, onChange }: { after: boolean; onChange: (next: boolean) => void }) {
  const { t } = useLocale();
  return <div className="segments" role="group" aria-label={t('proof')}>
    {[false, true].map(value => <button key={String(value)} aria-pressed={after === value}
      onClick={() => onChange(value)}>{t(value ? 'after' : 'before')}</button>)}
  </div>;
}

export function Metrics({ proof, after }: { proof: CalmProof; after: boolean }) {
  const { t } = useLocale();
  const reduced = useReducedMotion();
  const metrics = [
    [t('score'), proof.scoreBefore, proof.scoreAfter],
    [t('commute'), proof.commuteMinutesBefore, proof.commuteMinutesAfter],
    [t('conflicts'), proof.blockedCountBefore, proof.blockedCountAfter],
  ] as const;
  return <dl className="metrics" aria-live="polite">
    {metrics.map(([name, from, to], i) => <div key={name}>
      <dt>{name}</dt>
      <motion.dd key={String(after)} initial={reduced ? false : { y: 4, opacity: 0.55 }}
        animate={{ y: 0, opacity: 1 }} transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}>
        {after && <s>{from}</s>}<strong>{after ? to : from}</strong>{i === 1 && <span>{t('minute')}</span>}
      </motion.dd>
    </div>)}
  </dl>;
}

function thumb(node: SharedTripNode) {
  if (node.type === 'DINING') return meal;
  if (node.type === 'FREE_TIME') return rest;
  return /湖|桥|湿地|公园|园|塔/.test(node.title) ? lake : street;
}

type Stop = TripNode | SharedTripNode;
export function Timeline({ nodes, zone, compact = false }: { nodes: Stop[]; zone: string; compact?: boolean }) {
  const { locale, t } = useLocale();
  const [selected, setSelected] = useState(0);
  const day = new Intl.DateTimeFormat(locale, { timeZone: zone, weekday: 'short', month: 'short', day: 'numeric' });
  const clock = new Intl.DateTimeFormat(locale, { timeZone: zone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const groups = new Map<string, Stop[]>();
  for (const node of [...nodes].sort((a,b) => Date.parse(a.startTime) - Date.parse(b.startTime))) {
    const date = day.format(new Date(node.startTime));
    if (!groups.has(date)) groups.set(date, []);
    groups.get(date)!.push(node);
  }
  const days = [...groups.keys()];
  const index = days[selected] ? selected : 0;
  const stops = groups.get(days[index]) ?? [];
  return <div className={compact ? 'timeline compact' : 'timeline'}>
    <div className="days">{days.map((date, i) => <button key={date}
      aria-pressed={i === index} onClick={() => setSelected(i)}>{date}</button>)}</div>
    <ol>{stops.map(node => <li key={node.id}>
      <time dateTime={node.startTime}>{clock.format(new Date(node.startTime))}–{clock.format(new Date(node.endTime))}</time>
      <img src={thumb(node)} alt="" width="52" height="36" />
      <span>{node.title}</span>
      {'metadata' in node && isFixed(node) && <LockKeyhole aria-label={t('fixed')} size={16} />}
    </li>)}</ol>
  </div>;
}
