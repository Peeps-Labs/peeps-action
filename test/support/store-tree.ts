/**
 * An in-memory app tree for the store reach and the state guards (PQA-3201 A9, A10): the
 * bench's store modules as they are at peeps-bench ae60542, trimmed to the code that matters.
 */
import { Resolver } from "../../src/reach/text-graph";
import type { SourceTree } from "../../src/evidence/server/store-reach";

export function sourceTree(files: Record<string, string>): SourceTree {
  const all = { "tsconfig.json": JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "@/*": ["./*"] } } }), ...files };
  const resolver = new Resolver(new Set(Object.keys(all)), (file) => all[file as keyof typeof all] ?? "");
  return {
    read: (file) => (file in all ? all[file as keyof typeof all]! : null),
    files: () => Object.keys(all),
    resolve: (from, spec) => resolver.resolve(from, spec),
  };
}

export const BENCH: Record<string, string> = {
  "lib/process-state.ts": `
const PREFIX = "peeps-bench.";

const slots = globalThis as unknown as Record<symbol, unknown>;

/** The named store, created from its seed on first use after a reset. */
export function processState<T>(name: string, create: () => T): T {
  return (slots[Symbol.for(PREFIX + name)] ??= create()) as T;
}

/** Drop every store. Returns the names of those that existed, sorted. */
export function resetProcessState(): string[] {
  const cleared: string[] = [];
  for (const key of Object.getOwnPropertySymbols(slots)) {
    const name = Symbol.keyFor(key);
    if (!name?.startsWith(PREFIX)) continue;
    delete slots[key];
    cleared.push(name.slice(PREFIX.length));
  }
  return cleared.sort();
}
`,
  "lib/variant-state.ts": `
import { processState } from "./process-state";

export interface VariantChange {
  at: string;
  variant: string;
}

export type OverrideStore = { variant: string | null; timeline: VariantChange[] };

export function overrideStore(): OverrideStore {
  return processState<OverrideStore>("variant-override", () => ({
    variant: null,
    timeline: [],
  }));
}

export function getOverride(): string | null {
  return overrideStore().variant;
}

export function setOverride(s: OverrideStore, variant: string | null): void {
  s.variant = variant;
  s.timeline.push({ at: new Date().toISOString(), variant: variant ?? "baseline" });
}

export function getTimeline(): VariantChange[] {
  return overrideStore().timeline;
}

export function machineId(): string {
  return process.env.FLY_MACHINE_ID ?? "local";
}
`,
  "lib/variant.ts": `
import { headers } from "next/headers";
import { getOverride } from "./variant-state";

export const BASELINE = "baseline";
export const VARIANT_HEADER = "x-bench-variant";

export async function resolveVariant(
  searchParams: Record<string, string | string[] | undefined>,
  allowed: readonly string[],
): Promise<string> {
  const h = await headers();
  const fromHeader = h.get(VARIANT_HEADER) ?? undefined;
  if (fromHeader && allowed.includes(fromHeader)) return fromHeader;

  const fromOverride = getOverride();
  if (fromOverride && allowed.includes(fromOverride)) return fromOverride;

  const fromQuery = first(searchParams.v);
  if (fromQuery && allowed.includes(fromQuery)) return fromQuery;

  return BASELINE;
}

export function first(v: string | string[] | undefined): string | undefined {
  return Array.isArray(v) ? v[0] : v;
}

export function numParam(
  searchParams: Record<string, string | string[] | undefined>,
  key: string,
  fallback: number,
): number {
  const raw = first(searchParams[key]);
  if (raw === undefined) return fallback;
  const n = Number(raw);
  return Number.isFinite(n) ? n : fallback;
}
`,
  "lib/request-counter.ts": `
import { processState } from "./process-state";

export type Counters = Record<string, number>;

export function counters(): Counters {
  return processState<Counters>("request-counters", () => ({}));
}

export function nextTick(s: Counters, name: string): number {
  const current = s[name] ?? 0;
  s[name] = current + 1;
  return current;
}

export function peekTick(s: Counters, name: string): number {
  return s[name] ?? 0;
}
`,
  "lib/draft-store.ts": `
import { processState } from "./process-state";

export const CANONICAL_DRAFT = "The fog rolled across the harbor before dawn.";

export type Draft = { text: string };

export function draftStore(): Draft {
  return processState<Draft>("draft", () => ({ text: CANONICAL_DRAFT }));
}

export function getDraft(draft: Draft): string {
  return draft.text;
}

export function setDraft(draft: Draft, text: string): void {
  draft.text = text;
}
`,
  "lib/seeded.ts": `
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    return (a >>> 0) / 4294967296;
  };
}

export function seededHit(seed: number, p: number, n = 0): boolean {
  const next = rng(seed);
  let draw = 0;
  for (let i = 0; i <= n; i++) draw = next();
  return draw < p;
}
`,
  "lib/chrome.tsx": `
export function Shell({ title, children }: { title: string; children: React.ReactNode }) {
  return <main><h1>{title}</h1>{children}</main>;
}
`,
  "app/c/timing/fleet-status/page.tsx": `
import { Shell } from "@/lib/chrome";
import { numParam } from "@/lib/variant";
import { seededHit } from "@/lib/seeded";

export const dynamic = "force-dynamic";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const ms = numParam(sp, "ms", 5000);
  const p = numParam(sp, "p", 0.3);
  const seed = numParam(sp, "seed", 42);
  const n = numParam(sp, "n", 0);

  const slow = seededHit(seed, p, n);
  if (slow && ms > 0) await new Promise((r) => setTimeout(r, ms));

  return (
    <Shell title="Fleet status">
      <p>Telemetry loaded</p>
    </Shell>
  );
}
`,
  "app/c/timing/dispatch-board/page.tsx": `
import { Shell } from "@/lib/chrome";
import { numParam, first } from "@/lib/variant";
import { counters, nextTick, peekTick } from "@/lib/request-counter";

export const dynamic = "force-dynamic";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // Taken before the first await, so a tick never lands in the next test's
  // store after a reset (lib/process-state.ts).
  const ticks = counters();
  const sp = await searchParams;
  const p = Math.min(Math.max(numParam(sp, "p", 0.3), 0), 1);
  const mode = first(sp.mode);

  const counter = "timing/dispatch-board";
  const tick = first(sp.reset) ? 0 : nextTick(ticks, counter);
  const failing = mode === "random" ? Math.random() < p : tick % 10 < Math.round(p * 10);

  return (
    <Shell title="Dispatch board">
      <p>{failing ? "Failed" : "Loaded"} {peekTick(ticks, counter)}</p>
    </Shell>
  );
}
`,
  "app/c/cleanup/shared-draft/save/route.ts": `
import { NextResponse } from "next/server";
import { draftStore, setDraft } from "@/lib/draft-store";

export const dynamic = "force-dynamic";

export async function POST(req: Request) {
  const draft = draftStore();
  const body = (await req.json().catch(() => ({}))) as { text?: unknown };
  if (typeof body.text !== "string")
    return NextResponse.json({ error: "text is required" }, { status: 400 });
  setDraft(draft, body.text);
  return NextResponse.json({ saved: true });
}
`,
  "app/api/bench/test-reset/route.ts": `
import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { resetProcessState } from "@/lib/process-state";

export async function POST(req: Request) {
  if (process.env.BENCH_TEST_RESET !== "1" || !hasAdminToken(req)) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }
  return NextResponse.json({ cleared: resetProcessState() }, { headers: { "cache-control": "no-store" } });
}

function hasAdminToken(req: Request): boolean {
  const expected = process.env.BENCH_ADMIN_TOKEN;
  if (!expected) return true;
  const a = Buffer.from(req.headers.get("x-bench-admin-token") ?? "");
  const b = Buffer.from(expected);
  return a.length === b.length && timingSafeEqual(a, b);
}
`,
  "app/api/bench/variant/route.ts": `
import { NextResponse } from "next/server";
import { BASELINE } from "@/lib/variant";
import { getOverride, machineId, overrideStore, setOverride } from "@/lib/variant-state";

export function GET() {
  return NextResponse.json({ variant: getOverride() ?? BASELINE, machine: machineId() });
}

export async function POST(req: Request) {
  const store = overrideStore();
  const body = await req.json().catch(() => ({}));
  const variant = String(body?.variant ?? "");
  setOverride(store, variant === BASELINE ? null : variant);
  return NextResponse.json({ variant: variant || BASELINE });
}
`,
  "app/api/bench/variant-log/route.ts": `
import { NextResponse } from "next/server";
import { getTimeline } from "@/lib/variant-state";

export function GET() {
  return NextResponse.json({ timeline: getTimeline() });
}
`,
};

/** A route of the tree: its entry files, as A2's closure names them. */
export const route = (id: string, entry: string, prerendered = false) => ({ route: id, entries: [entry], prerendered });
