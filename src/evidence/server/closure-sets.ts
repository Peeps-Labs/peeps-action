/** Route closures as shared sets (PQA-3201 A2, S1 `closureSets`). Pure. */

/**
 * Closures factored into sets: the ids every route holds alike form one set, so a shared chunk
 * group is stored once, not once per route. Each id's set is the routes that hold it.
 */
export function closureSetsOf(closures: ReadonlyArray<readonly string[]>): { sets: string[][]; byRoute: number[][] } {
  const holders = new Map<string, number[]>();
  closures.forEach((closure, route) => {
    for (const id of new Set(closure)) {
      let list = holders.get(id);
      if (!list) holders.set(id, (list = []));
      list.push(route);
    }
  });
  const groups = new Map<string, { ids: string[]; routes: number[] }>();
  for (const [id, routes] of holders) {
    const group = routes.join(",");
    let entry = groups.get(group);
    if (!entry) groups.set(group, (entry = { ids: [], routes }));
    entry.ids.push(id);
  }
  const sets: string[][] = [];
  const byRoute: number[][] = closures.map(() => []);
  for (const { ids, routes } of groups.values()) {
    const at = sets.push(ids.sort()) - 1;
    for (const route of routes) byRoute[route]!.push(at);
  }
  return { sets, byRoute };
}

