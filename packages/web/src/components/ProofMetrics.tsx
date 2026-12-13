import { motion, useReducedMotion } from 'framer-motion';
import type { CalmProof } from '@huaixu/shared';
import { useLocale } from '../i18n';

type Figures = Pick<CalmProof, 'scoreBefore' | 'scoreAfter' | 'commuteMinutesBefore' | 'commuteMinutesAfter'
  | 'blockedCountBefore' | 'blockedCountAfter'>;

export function ProofMetrics({ figures, after = true, compact = false }: { figures: Figures | CalmProof; after?: boolean; compact?: boolean }) {
  const { t, locale } = useLocale();
  const reduced = useReducedMotion();
  const { scoreBefore, scoreAfter, commuteMinutesBefore: from, commuteMinutesAfter: to,
    blockedCountBefore: blocked, blockedCountAfter: remaining } = figures;
  const full = !compact && 'backtrackIndexBefore' in figures;
  const number = (n: number, signed = false) => n.toLocaleString(locale, {
    maximumFractionDigits: 3, signDisplay: signed ? 'exceptZero' : 'auto',
  });
  const diff = to - from;
  const columns = [
    [t(full ? 'scoreFull' : 'score'), scoreBefore, scoreAfter, number(scoreAfter - scoreBefore, true)],
    [t(full ? 'travelFull' : 'commute'), from + 'm', to + 'm', number(diff, true) + ' ' + t('minute')
      + (from && diff ? ' (' + number(Math.round(diff / from * 100), true) + '%)' : '')],
    [t(full ? 'blockedFull' : 'conflicts'), blocked, remaining, !remaining && blocked
      ? t('cleared') : t('remaining', { n: remaining })],
  ];
  if (full) {
    const { backtrackIndexBefore: start, backtrackIndexAfter: end } = figures;
    columns.push([t('backtrack'), number(start), number(end), number(end - start, true)]);
  }
  return <dl className="metrics proof-numbers" aria-live="polite">
    {columns.map(([name, start, end, delta]) => <div key={name}>
      <dt>{name}</dt>
      <motion.dd key={String(after)} initial={reduced ? false : { y: 4, opacity: 0.55 }}
        animate={{ y: 0, opacity: 1 }} transition={{ duration: 0.22, ease: [0.22, 1, 0.36, 1] }}>
        {after ? <><s>{start}</s><strong>{end}</strong></> : <strong>{start}</strong>}
      </motion.dd>
      {after && <dd className="delta">{delta}</dd>}
    </div>)}
  </dl>;
}
