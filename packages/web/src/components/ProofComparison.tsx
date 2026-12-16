import { useState, type Ref } from 'react';
import type { OptimizationChange, OptimizeOp, RouteFact, TripNode, TripSnapshot } from '@huaixu/shared';
import { Armchair, Clock3, LockKeyhole, TriangleAlert } from 'lucide-react';
import { useLocale } from '../i18n';
import { isFixed } from '../lib/offline';
import { RouteOverlaySvg } from './RouteOverlaySvg';

type Side = 'before' | 'after';
export type Pane = Side | 'changes';
type Row = { before?: TripNode; after?: TripNode };

function ordered(nodes: TripNode[]) {
  return [...nodes].sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime) || a.sortOrder - b.sortOrder);
}

// Pad only at shared fixed anchors. Reordering the other rows would obscure
// the actual travel sequence, especially when stops move to the backup list.
function alignedRows(left: TripNode[], right: TripNode[]) {
  const rows: Row[] = [];
  const positions = new Map(right.map((node, i) => [node.id, i]));
  let a = 0, b = 0;
  const pairUntil = (endA: number, endB: number) => {
    while (a < endA || b < endB) rows.push({
      before: a < endA ? left[a++] : undefined,
      after: b < endB ? right[b++] : undefined,
    });
  };
  left.forEach((node, i) => {
    const j = positions.get(node.id);
    if (isFixed(node) && j !== undefined && j >= b) {
      pairUntil(i, j);
      rows.push({ before: left[a++], after: right[b++] });
    }
  });
  pairUntil(left.length, right.length);
  return rows;
}

function useTimes(snapshot: TripSnapshot) {
  const { locale, t } = useLocale();
  const timeZone = snapshot.timeZone;
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone });
  const time = new Intl.DateTimeFormat(locale, { timeZone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
  const clock = (iso: string) => time.format(Date.parse(iso));
  function label(iso: string) {
    const n = 1 + (Date.parse(day.format(Date.parse(iso))) - Date.parse(snapshot.startDate)) / 86400000;
    return t('day', { n });
  }
  return { clock, label };
}

const span = (start: string, end: string) => Math.round((Date.parse(end) - Date.parse(start)) / 60000);

function overlaps(nodes: TripNode[]) {
  const issues = new Map<string, number>();
  let previous: TripNode | undefined;
  for (const node of nodes) {
    if (previous && Date.parse(previous.endTime) > Date.parse(node.startTime)) {
      const minutes = Math.min(span(node.startTime, previous.endTime), span(node.startTime, node.endTime));
      issues.set(previous.id, Math.max(issues.get(previous.id) ?? 0, minutes));
      issues.set(node.id, minutes);
    }
    if (!previous || Date.parse(previous.endTime) < Date.parse(node.endTime)) previous = node;
  }
  return issues;
}

function ComparisonTimelines({ before, after, active, highlight }: {
  before: TripSnapshot; after: TripSnapshot; active?: string; highlight: (id?: string) => void;
}) {
  const { t } = useLocale();
  const { clock, label } = useTimes(before);
  const left = ordered(before.nodes), right = ordered(after.nodes);
  const rows = alignedRows(left, right);
  const issues = overlaps(left);
  const beforeById = new Map(left.map(node => [node.id, node]));
  const afterById = new Map(right.map(node => [node.id, node]));
  return <div className="comparison-timelines">
    {(['before', 'after'] as const).map(side => <section key={side} className={'timeline-side ' + side}
      style={{ gridRow: 'span ' + (rows.length + 1) }}>
      <h2>{t(side + 'Title')}</h2>
      {rows.map((row, index) => {
        const node = row[side];
        if (!node) return <div key={index} className="empty-slot" aria-hidden />;
        const original = beforeById.get(node.id);
        const fixed = isFixed(node);
        const rest = node.type === 'FREE_TIME' || node.metadata.kind === 'rest' || node.metadata.kind === 'buffer';
        const overlap = side === 'before' && issues.get(node.id);
        const shift = side === 'after' && original ? span(original.startTime, node.startTime) : 0;
        const change = !afterById.has(node.id) ? 'op_to_backup' : !original ? 'op_insert' : undefined;
        const tone = fixed ? 'fixed' : overlap ? 'risk' : rest ? 'rest' : shift || change ? 'changed' : 'plain';
        return <article key={node.id} data-tone={tone} data-active={node.id === active}
          tabIndex={0} onFocus={() => highlight(node.id)} onBlur={() => highlight()}
          onMouseEnter={() => highlight(node.id)} onMouseLeave={() => highlight()}>
          <time dateTime={node.startTime}>{label(node.startTime)} · {clock(node.startTime)}–{clock(node.endTime)}</time>
          <strong>{node.title}</strong>
          <span>{fixed ? <><LockKeyhole size={14} />{t('fixed')}</>
            : overlap ? <><TriangleAlert size={14} />{t('overlap', { n: overlap })}</>
            : rest ? <><Armchair size={14} />{t('restSlot')}</>
            : change ? t(change)
            : shift && original ? <><Clock3 size={14} />{t('previousStart', { time: clock(original.startTime) })}</>
            : <>{span(node.startTime, node.endTime)} {t('minute')}</>}</span>
        </article>;
      })}
    </section>)}
  </div>;
}

interface Changes {
  firstBackup: { id?: string; ref: Ref<HTMLInputElement> };
  changes: OptimizationChange[];
  selected: string[];
  toggle?: (id: string) => void;
  busy: boolean;
}

function ChangeList({ changes, selected, busy, toggle, highlight, firstBackup }: Changes & { highlight: (id?: string) => void }) {
  const { t } = useLocale();
  return <ol className="change-list">
    {changes.map(({ id, type, nodeId, description }) => {
      const label = type === 'reorder' ? 'op_move' : type === 'insert_rest' ? 'restSlot' : 'op_' + type;
      const content = <span><b data-op={type}>{t(label)}</b> {description}</span>;
      return <li key={id} onMouseEnter={() => highlight(nodeId)} onMouseLeave={() => highlight()}>
        {toggle ? <label>
          <input type="checkbox" value={id} checked={selected.includes(id)} disabled={busy}
            ref={id === firstBackup.id ? firstBackup.ref : undefined}
            onFocus={() => highlight(nodeId)} onBlur={() => highlight()} onChange={() => toggle(id)} />
          {content}
        </label> : content}
      </li>;
    })}
  </ol>;
}

// Bundled recordings predate per-stop change IDs. Their replay log is read-only.
function RecordedChanges({ before, after, ops, highlight }: {
  before: TripSnapshot; after: TripSnapshot; ops: OptimizeOp[]; highlight: (id?: string) => void;
}) {
  const { t } = useLocale();
  const { clock, label } = useTimes(before);
  const originals = new Map(before.nodes.map(node => [node.id, node]));
  const names = new Map([...before.nodes, ...after.nodes].map(node => [node.id, node.title]));
  const place = (id?: string) => (id && names.get(id)) || t('stop');
  function sameWindow(op: OptimizeOp) {
    if (op.type !== 'retime') return false;
    const old = originals.get(op.nodeId);
    return old && Date.parse(old.startTime) === Date.parse(op.startTime) && Date.parse(old.endTime) === Date.parse(op.endTime);
  }
  function describe(op: OptimizeOp) {
    if (op.type === 'set_pace') return t('pace_' + op.pace);
    if (op.type === 'move') return op.beforeNodeId
      ? t('moveBefore', { place: place(op.beforeNodeId) }) : t('moveAfter', { place: place(op.afterNodeId) });
    const old = op.type !== 'insert' && originals.get(op.nodeId);
    if (op.type === 'to_backup') return old && label(old.startTime) + ' · ' + clock(old.startTime);
    if (op.type === 'replace') return '→ ' + op.node.title;
    const next = op.type === 'retime' ? op : op.node;
    return label(next.startTime) + ' · ' + (old && !sameWindow(op) ? clock(old.startTime) + '–' + clock(old.endTime) + ' → ' : '')
      + clock(next.startTime) + '–' + clock(next.endTime);
  }
  return <ol className="change-list">
    {ops.map((op, index) => {
      const id = op.type === 'insert' ? op.node.id : op.type !== 'set_pace' ? op.nodeId : undefined;
      const title = op.type === 'insert' ? op.node.title : id && place(id);
      return <li key={index} onMouseEnter={() => highlight(id)} onMouseLeave={() => highlight()}>
        <span><b data-op={op.type}>{t(sameWindow(op) ? 'keepSlot' : 'op_' + op.type)}</b> {title}<small>{describe(op)}</small></span>
      </li>;
    })}
  </ol>;
}

export function ProofComparison({ before, after, ops, routes, pane, setPane, ...selection }: Changes & {
  pane: Pane; setPane: (pane: Pane) => void;
  before: TripSnapshot; after: TripSnapshot; ops: OptimizeOp[]; routes?: RouteFact[];
}) {
  const { t } = useLocale();
  const [active, highlight] = useState<string>();
  return <div className="proof-grid" data-pane={pane}>
    <div role="group" aria-label={t('proof')} className="segments pane-switch">
      {(['before', 'after', 'changes'] as const).map(key => <button key={key} aria-pressed={pane === key}
        onClick={event => {
          setPane(key);
          event.currentTarget.parentElement?.scrollIntoView?.({ block: 'start' });
        }}>{t(key)}</button>)}
    </div>
    <ComparisonTimelines before={before} after={after} active={active} highlight={highlight} />
    <aside className="surface changes-panel">
      <h2>{t('overlayAndChanges')}<small>{t('proofCount', { n: selection.changes.length || ops.length })}</small></h2>
      <figure>
        <figcaption><span>{t('before')}</span><span>{t('after')}</span></figcaption>
        <RouteOverlaySvg before={before.nodes} after={after.nodes} timeZone={before.timeZone}
          routes={routes} activeId={active} onActive={highlight} />
      </figure>
      {selection.changes.length ? <ChangeList highlight={highlight} {...selection} />
        : <RecordedChanges before={before} after={after} ops={ops} highlight={highlight} />}
    </aside>
  </div>;
}
