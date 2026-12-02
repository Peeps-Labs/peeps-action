/** Route closures as shared sets (PQA-3201 A2, S1 `closureSets`). Pure. */

/**
 * Closures factored into sets: the ids every route holds alike form one set, so a shared chunk
 * group is stored once, not once per route. Each id's set is the routes that hold it.
 */
export function closureSetsOf(closures: ReadonlyArray<readonly string[]>): { sets: string[][]; byRoute: number[][] } {
  // Partition refinement, route by route: no key per id's holder list, so memory stays linear in
  // the ids however many routes share them (review opus #11).
  const groups: Array<{ ids: Set<string>; routes: number[] }> = [];
  const groupOf = new Map<string, number>();
  closures.forEach((closure, route) => {
    const touched = new Map<number, string[]>();
    const fresh: string[] = [];
    for (const id of new Set(closure)) {
      const g = groupOf.get(id);
      if (g === undefined) fresh.push(id);
      else {
        let list = touched.get(g);
        if (!list) touched.set(g, (list = []));
        list.push(id);
      }
    }
    for (const [g, ids] of touched) {
      const group = groups[g]!;
      if (ids.length === group.ids.size) group.routes.push(route);
      else {
        // Split: the ids this route holds become a group of their own, held by one more route.
        const at = groups.push({ ids: new Set(ids), routes: [...group.routes, route] }) - 1;
        for (const id of ids) {
          group.ids.delete(id);
          groupOf.set(id, at);
        }
      }
    }
    if (fresh.length > 0) {
      const at = groups.push({ ids: new Set(fresh), routes: [route] }) - 1;
      for (const id of fresh) groupOf.set(id, at);
    }
  });
  const sets: string[][] = [];
  const byRoute: number[][] = closures.map(() => []);
  for (const { ids, routes } of groups) {
    if (ids.size === 0) continue;
    const at = sets.push([...ids].sort()) - 1;
    for (const route of routes) byRoute[route]!.push(at);
  }
  return { sets, byRoute };
}
