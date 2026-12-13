// A slot stays within its own block of movable visits. Anchors occupy singleton
// blocks, so route costs on both sides of a fixed booking enter the objective.
export interface TimeWindowRoute {
  blocks: number[][];
  start: number;
  visit: (slot: number, from: number | undefined, to: number, end: number) =>
    { end: number; cost: number } | undefined;
}

interface Path {
  order: number[];
  end: number;
  cost: number;
}

function cheaper(a: Path, b: Path) {
  return a.cost - b.cost || a.end - b.end;
}

/** Held–Karp with time windows. At the same (subset, last) a cheaper path
 * can finish later and miss the next window, so retain all Pareto labels. */
function exact(route: TimeWindowRoute): Path | undefined {
  let paths: Path[] = [{ order: [], cost: 0, end: route.start }];
  for (const block of route.blocks) {
    let states = new Map([[0, paths]]);
    for (let step = 0; step < block.length; step++) {
      const next = new Map<number, Path[]>();
      for (const [key, labels] of states) {
        const mask = Math.floor(key / block.length);
        for (let i = 0; i < block.length; i++) {
          if (mask & (1 << i)) continue;
          const nextKey = (mask | (1 << i)) * block.length + i;
          for (const path of labels) {
            const { order, end } = path;
            const visit = route.visit(order.length, order[order.length - 1], block[i], end);
            if (!visit) continue;
            const cost = path.cost + visit.cost;
            const rivals = next.get(nextKey) ?? [];
            if (rivals.some(other => other.cost <= cost && other.end <= visit.end)) continue;
            const keep = rivals.filter(other => other.cost < cost || other.end < visit.end);
            keep.push({ order: [...order, block[i]], cost, end: visit.end });
            next.set(nextKey, keep);
          }
        }
      }
      states = next;
    }
    paths = [...states.values()].flat();
  }
  return paths.sort(cheaper)[0];
}

function evaluate(route: TimeWindowRoute, order: number[]): Path | undefined {
  let cost = 0, end = route.start;
  for (let i = 0; i < order.length; i++) {
    const visit = route.visit(i, order[i - 1], order[i], end);
    if (!visit) return;
    cost += visit.cost;
    end = visit.end;
  }
  return { order, cost, end };
}

function localSearch(route: TimeWindowRoute): Path | undefined {
  let order = route.blocks.flat();
  let best = evaluate(route, order);
  // Seed with a second order. An infeasible original day can require several
  // moves before any single 2-opt or relocation neighbour is feasible.
  const nearest: number[] = [];
  let end = route.start;
  for (const block of route.blocks) {
    const remaining = new Set(block);
    while (remaining.size) {
      let chosen: { id: number; end: number; cost: number } | undefined;
      for (const id of remaining) {
        const leg = route.visit(nearest.length, nearest[nearest.length - 1], id, end);
        if (leg && (!chosen || leg.cost < chosen.cost || (leg.cost === chosen.cost && leg.end < chosen.end))) {
          chosen = { id, ...leg };
        }
      }
      if (!chosen) break;
      nearest.push(chosen.id);
      remaining.delete(chosen.id);
      end = chosen.end;
    }
    if (remaining.size) break;
  }
  if (nearest.length === order.length) {
    const seed = evaluate(route, nearest);
    if (seed && (!best || cheaper(seed, best) < 0)) {
      order = nearest;
      best = seed;
    }
  }
  // Re-evaluate the directed legs and time windows, including the interior
  // of each reversal. A symmetric two-edge cost delta is invalid here.
  const visit = (trial: number[]) => {
    const candidate = evaluate(route, trial);
    if (candidate && (!best || cheaper(candidate, best) < 0)) best = candidate;
  };
  for (let pass = 0; pass < order.length; pass++) {
    for (const block of route.blocks) {
      const left = block[0], right = left + block.length;
      for (let i = left; i < right; i++) {
        for (let j = i + 1; j < right; j++) {
          // 2-opt, then Or-opt in each direction.
          visit([...order.slice(0, i), ...order.slice(i, j + 1).reverse(), ...order.slice(j + 1)]);
          if (j === i + 1) continue;
          const later = [...order], earlier = [...order];
          later.splice(j, 0, ...later.splice(i, 1));
          earlier.splice(i, 0, ...earlier.splice(j, 1));
          visit(later);
          visit(earlier);
        }
      }
    }
    if (!best || best.order === order) break;
    order = best.order;
  }
  return best;
}

export function solveOrder(route: TimeWindowRoute, unlocked: number) {
  const path = unlocked <= 8 ? exact(route) : localSearch(route);
  return path?.order;
}
