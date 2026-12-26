/** A Peeps whose network goes away: while it is down, every connection is cut before a byte of answer. */
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";

export interface SentEvent { type: string; timestamp: number; status?: string; testName?: string }

export interface OutagePeeps {
  url: string;
  /** Every events request that arrived, in order. */
  posts: Array<{ runId: string; authorization: string; events: SentEvent[] }>;
  completed: Array<{ batchId: string; body: unknown; endedRuns: string[] }>;
  /** Connections cut while down, by path. */
  cut: string[];
  /** Runs whose `run_end` arrived. */
  endedRuns: () => string[];
  down: () => void;
  up: () => void;
  close: () => void;
}

/** `outageMs`: go down at the first events request, for that long. `answer`: what other requests get. */
export async function outagePeeps(options: { outageMs?: number; answer?: (pathname: string, body: string) => unknown } = {}): Promise<OutagePeeps> {
  let isDown = false;
  let hadOutage = options.outageMs === undefined;
  const posts: OutagePeeps["posts"] = [];
  const completed: OutagePeeps["completed"] = [];
  const cut: string[] = [];
  const endedRuns = () => posts.filter((p) => p.events.some((e) => e.type === "run_end")).map((p) => p.runId);
  const read = async (req: IncomingMessage) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
    return Buffer.concat(chunks).toString("utf8");
  };
  const server = createServer((req, res) => {
    const { pathname } = new URL(req.url ?? "/", "http://x");
    const run = pathname.match(/^\/api\/v1\/runs\/([^/]+)\/events$/);
    if (run && !hadOutage) {
      hadOutage = true;
      isDown = true;
      setTimeout(() => (isDown = false), options.outageMs);
    }
    if (isDown) {
      cut.push(pathname);
      req.socket.destroy();
      return;
    }
    void read(req).then((text) => {
      if (run) posts.push({ runId: run[1]!, authorization: req.headers.authorization ?? "", events: (JSON.parse(text) as { events: SentEvent[] }).events });
      const complete = pathname.match(/^\/api\/v1\/ci\/batches\/([^/]+)\/complete$/);
      if (complete) completed.push({ batchId: complete[1]!, body: JSON.parse(text), endedRuns: endedRuns() });
      res.writeHead(200, { "Content-Type": "application/json", Connection: "close" });
      res.end(JSON.stringify(options.answer?.(pathname, text) ?? {}));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    posts,
    completed,
    cut,
    endedRuns,
    down: () => void (isDown = true),
    up: () => void (isDown = false),
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
