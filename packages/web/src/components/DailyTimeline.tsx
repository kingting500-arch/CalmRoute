import { useState } from 'react';
import { AlertTriangle, CheckCircle2, Clock3, LockKeyhole, LockKeyholeOpen, MapPin, Plus } from 'lucide-react';
import { isLocked, isStop, NodeType, type CreateNodeDto, type TripNode } from '@huaixu/shared';
import { useLocale } from '../i18n';
import { clock, gap, localInstant, type Diagnosis } from '../lib/workbench';
import { WorkbenchDialog } from './WorkbenchDialog';

type Slot = { date: string; after?: TripNode; next?: TripNode };

function InsertStop({ slot, report, close, submit, busy, error }: {
  slot: Slot; report: Diagnosis; close: () => void; submit: (body: CreateNodeDto) => void; busy: boolean; error?: string;
}) {
  const { t } = useLocale();
  const { snapshot } = report;
  const zone = snapshot.timeZone;
  const time = clock(zone);
  const { after, next, date } = slot;
  const [meal, setMeal] = useState(false);
  const [start, setStart] = useState(after ? time(after.endTime) : '12:00');
  const [end, setEnd] = useState(after
    ? next && gap(after, next) > 0 && gap(after, next) < 30 ? time(next.startTime)
      : time(new Date(Date.parse(after.endTime) + 1800000).toISOString()) : '12:30');
  const startTime = localInstant(date, start, zone);
  const endTime = localInstant(date, end, zone);
  const valid = startTime && endTime && startTime < endTime;
  const overlap = valid && snapshot.nodes.some(n => Date.parse(n.startTime) < Date.parse(endTime) && Date.parse(n.endTime) > Date.parse(startTime));
  return <WorkbenchDialog title={t('wbInsert')} close={close} busy={busy}>
    <p>{date} · {zone}</p>
    <div className="segments">
      <button aria-pressed={!meal} onClick={() => setMeal(false)}>{t('wbBreak')}</button>
      <button aria-pressed={meal} onClick={() => setMeal(true)}>{t('wbMeal')}</button>
    </div>
    <div className="wb-slot">
      <label>{t('startTime')}<input type="time" value={start} onChange={e => setStart(e.target.value)} /></label>
      <label>{t('endTime')}<input type="time" value={end} onChange={e => setEnd(e.target.value)} /></label>
    </div>
    {!valid && <p role="alert">{t('wbBreakTime')}</p>}
    {overlap && <p role="status">{t('wbTimeWarning')}</p>}
    {error && <p role="alert">{t(error)}</p>}
    <button className="action" data-testid="insert-submit" disabled={!valid || busy}
      onClick={() => valid && submit({ type: meal ? NodeType.DINING : NodeType.FREE_TIME, startTime, endTime,
        title: t(meal ? 'wbMeal' : 'wbBreak'), metadata: { kind: meal ? 'meal' : 'rest' } })}>
      <Plus size={18} />{t('wbAdd')}
    </button>
  </WorkbenchDialog>;
}

export function DailyTimeline({ report, date, active, disabled, select, hover, save, busy, error, clear, lastOptimization }: {
  lastOptimization?: { count: number; undo: () => void };
  report: Diagnosis; date: string; active?: string; disabled: boolean; select: (id: string) => void;
  hover: (id?: string) => void; save: (node: TripNode | CreateNodeDto, done?: () => void) => void;
  busy: boolean; error?: string; clear: () => void;
}) {
  const { t } = useLocale();
  const { snapshot, days, leg, issues, demo } = report;
  const [slot, setSlot] = useState<Slot>();
  const time = clock(snapshot.timeZone);
  const backup = date === 'backup';
  const nodes = backup ? snapshot.backupNodes ?? [] : days.get(date) ?? [];
  function insert(after?: TripNode, next?: TripNode) {
    return <button className="wb-add" data-testid="insert-stop" disabled={disabled}
      onClick={() => { clear(); setSlot({ date, after, next }); }}>
      <Plus size={15} />{t('wbInsert')}
    </button>;
  }
  return <div className="wb-scroll wb-timeline" data-testid="timeline">
    {backup && lastOptimization && <div className="wb-backup-undo">
      <p>{t(lastOptimization.count === 1 ? 'wbLastMove' : 'wbLastMoves', { n: lastOptimization.count })}</p>
      <button className="action" type="button" data-testid="backup-undo" disabled={disabled}
        onClick={lastOptimization.undo}>{t('wbUndoLast')}</button>
    </div>}
    {!nodes.length && <div className="wb-empty"><p>{t(backup ? 'wbNoBackup' : 'wbEmpty')}</p>{!backup && insert()}</div>}
    <ol>{nodes.map((node, i) => {
      const next = nodes[i + 1];
      const issue = issues.find(item => item.nodeIds.includes(node.id) && item.severity !== 'tip');
      const fixed = isLocked(node);
      const finished = ['done', 'skipped'].includes(String(node.metadata.executionStatus));
      const route = next && isStop(node) && isStop(next) ? leg(node, next) : undefined;
      const interval = next ? gap(node, next) : 0;
      const tight = interval < 0 || (route?.minutes != null && interval < route.minutes);
      const located = node.latitude != null && node.longitude != null;
      const verified = node.metadata.source === 'tencent_map' || report.facts.places?.some(p => p.nodeId === node.id);
      const buffer = Number(node.metadata.bufferMinutes);
      return <li key={node.id}>
        <article className="wb-ticket" data-type={node.type} data-fixed={fixed} data-node-id={node.id}
          data-severity={backup ? undefined : issue?.severity} data-active={active === node.id}
          onPointerEnter={e => { if (e.pointerType === 'mouse') hover(node.id); }} onPointerLeave={() => hover()}>
          <button className="wb-stop" disabled={backup} onClick={() => select(node.id)}
            onFocus={() => hover(node.id)} onBlur={() => hover()}>
            <time dateTime={node.startTime}>{time(node.startTime)} – {time(node.endTime)}</time>
            <strong>{node.title}</strong>
            <span>{t('import' + node.type)}
              {fixed && buffer > 0 ? ' · ' + t('wbBuffer', { n: buffer }) : isStop(node) && <>
                {verified ? <CheckCircle2 size={13} /> : <MapPin size={13} />}
                {t(verified ? 'wbMap' : !located ? 'wbCheck' : demo ? 'wbSample' : 'wbPosition')}
              </>}
            </span>
          </button>
          {!backup && <div className="wb-stub">
            <button className="wb-lock" aria-pressed={fixed} data-testid="lock-toggle"
              aria-label={t(fixed ? 'wbUnlock' : 'wbLock') + ' · ' + node.title} disabled={disabled || finished}
              onClick={() => save(node)}>
              {fixed ? <LockKeyhole size={16} /> : <LockKeyholeOpen size={16} />}
              {t(fixed ? 'wbFixed' : 'wbFree')}
            </button>
            {issue && <span><AlertTriangle size={13} />{t('wb_' + issue.category)}</span>}
          </div>}
        </article>
        {!backup && <div className="wb-leg">
          {next && <span data-tight={tight}>
            <Clock3 size={14} />
            {route?.minutes != null && <>{!route.verified && '≈ '}{t('wbLeg', { n: route.minutes })} · </>}
            {t(interval < 0 ? 'wbOverlap' : 'wbGap', { n: Math.abs(interval) })}
          </span>}
          {insert(node, next)}
        </div>}
      </li>;
    })}</ol>
    {slot && <InsertStop slot={slot} report={report} busy={busy} error={error} close={() => { clear(); setSlot(undefined); }}
      submit={body => save(body, () => setSlot(undefined))} />}
  </div>;
}
