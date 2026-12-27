// A forward proxy on this machine between a test's browser and the app. It
// records what went through, and can break one thing: refuse or lose a write,
// hide a text in the answers, let a refused person in, or never answer a read. The app and the test
// both run unchanged. A host that is not allowed is answered here, and so is a
// request no test may send to an app that other people use too.
//
// An https app is read as well: the proxy answers for it with a certificate of
// its own, which the browser takes only with `ignoreHTTPSErrors`. The app's
// real certificate is checked here instead. It connects straight to the app
// unless it is given an outbound proxy, which https then goes through. Web
// sockets pass unread, so what a page sends over one is neither recorded,
// broken nor held to the rules of an app that other people use.
import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { type Duplex, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import * as tls from "node:tls";
import { promisify } from "node:util";
import {
  actsWhenOpened,
  isReadMethod,
  requestRefusal,
  sharedAppRefusal,
  type SharedApp,
} from "./request-rules";
import {
  answerFor,
  cookiesOf,
  hasCookies,
  hideText,
  isScript,
  isWrite,
  requestKeys,
  type Exchange,
} from "./exchange";
import type { EdgeBreak, Occurrence } from "./edge-break";
import { goesDirect } from "./no-proxy";

/** Built files a page loads: their names say what they hold, not what they do. */
const ASSET = /\.(m?js|css|map|svg|png|jpe?g|gif|webp|ico|woff2?)$/i;

/** Answers read part by part, for as long as they go on. */
const GOES_ON = /event-stream|ndjson|jsonl/;
const TRPC = /^(.*\/trpc)\//;

/** How long an answer may take, unless the caller says otherwise. */
export const ANSWER_WITHIN_MS = 5_000;

/** One request the app was sent; times in epoch milliseconds. */
export interface Wait {
  what: string;
  from: number;
  /** When it was answered or given up, or the moment this was read. */
  to: number;
  over: boolean;
}

export interface BreakingProxy {
  /** For Playwright's `use.proxy.server`. */
  url: string;
  /** Requests to the app so far, in the order they arrived. */
  exchanges: Exchange[];
  /** How many requests or answers the break changed. */
  broken(): number;
  /** Why the break could not be made as planned, or null. */
  spoiled(): string | null;
  /** Why a read could not be answered as someone let in, or null. */
  heldBack(): string | null;
  /** Every host that was asked for and is not allowed. */
  refusedHosts(): string[];
  /**
   * What the test sent that no test may send to a shared app, in words for its
   * author, or null. The run then counts for nothing, however it ended.
   */
  refusedRequests(): string | null;
  /** Every request the app was sent, and how long it was waited for. */
  waits(): Wait[];
  close(): Promise<void>;
}

const TEXT =
  /^(text\/(?!event-stream)|application\/(json|javascript|xml|.*\+json|jsonl))/;
/** About one connection, not the message; a new one is made on each side. */
const HOP_BY_HOP = new Set([
  "connection",
  "proxy-connection",
  "keep-alive",
  "transfer-encoding",
  "content-length",
]);

type Headers = Record<string, string | string[]>;
const without = (headers: http.IncomingHttpHeaders, names: Set<string>) =>
  Object.fromEntries(
    Object.entries(headers).filter(
      ([k, v]) => !names.has(k) && v !== undefined,
    ),
  ) as Headers;

const readAll = async (stream: Readable) => {
  const parts: Buffer[] = [];
  for await (const part of stream) parts.push(part as Buffer);
  return Buffer.concat(parts);
};

/** As a person writes it: without the port its scheme implies. */
const shortHost = (host: string) => host.replace(/:(80|443)$/, "");

/** Typed here: Bun's own types leave what it returns unresolved. */
export const connectTls: (
  to: tls.ConnectionOptions,
  opened?: () => void,
) => net.Socket = tls.connect;

const portOf = (url: URL) =>
  Number(url.port || (url.protocol === "https:" ? 443 : 80));

/** How long the outbound proxy may take to open a tunnel. */
const TUNNEL_MS = 30_000;

/** Opens a tunnel to a host by way of the proxy this machine goes out through. */
function tunnel(proxy: string, host: string, port: number) {
  const { hostname, port: at, username, password } = new URL(proxy);
  const who = `${decodeURIComponent(username)}:${decodeURIComponent(password)}`;
  return new Promise<net.Socket>((ok, no) => {
    const asked = http.request({
      host: hostname,
      port: at || 80,
      method: "CONNECT",
      path: `${host}:${port}`,
      headers: {
        host: `${host}:${port}`,
        ...(username && {
          "proxy-authorization": `Basic ${Buffer.from(who).toString("base64")}`,
        }),
      },
      agent: false,
    });
    asked.on("connect", (answer, socket: net.Socket) => {
      if (answer.statusCode === 200) return ok(socket);
      socket.destroy();
      no(new Error(`The outbound proxy answered ${answer.statusCode}`));
    });
    asked.on("error", no);
    asked.setTimeout(TUNNEL_MS, () =>
      asked.destroy(new Error("The outbound proxy did not answer")),
    );
    asked.end();
  });
}

/** The app's own https on an open connection, its certificate checked. */
const secured = (socket: net.Socket, host: string, opened?: () => void) =>
  // An address can't be a server name, and without either the certificate would
  // be held against the outbound proxy's own name.
  connectTls(
    { socket, host, ...(!net.isIP(host) && { servername: host }) },
    opened,
  );

const dial = (host: string, port: number) =>
  new Promise<net.Socket>((ok, no) => {
    const socket = net.connect(port, host, () => ok(socket));
    socket.once("error", no);
  });

/** An agent whose connections each go through a tunnel of their own. */
export class TunnelAgent extends https.Agent {
  constructor(
    private readonly proxy: string,
    keepAlive = true,
  ) {
    super({ keepAlive });
  }
  createConnection(
    to: https.RequestOptions,
    done: (error: Error | null, socket?: Duplex) => void,
  ) {
    const host = to.host!;
    tunnel(this.proxy, host, Number(to.port ?? 443)).then(
      (socket) => done(null, secured(socket, host)),
      done,
    );
    return undefined;
  }
}

/** A key and a certificate for this one proxy; nothing stays on the disk. */
export async function makeCertificate(host: string) {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "breaking-proxy-"));
  const [key, cert] = [path.join(dir, "key.pem"), path.join(dir, "cert.pem")];
  try {
    await promisify(execFile)("openssl", [
      ..."req -x509 -nodes -days 2 -subj /CN=breaking-proxy".split(" "),
      ..."-newkey ec -pkeyopt ec_paramgen_curve:prime256v1".split(" "),
      ...["-addext", `subjectAltName=${net.isIP(host) ? "IP" : "DNS"}:${host}`],
      ...["-keyout", key, "-out", cert],
    ]);
    return { key: await fs.readFile(key), cert: await fs.readFile(cert) };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}

const SIGN_OUT = /(sign|log)[-_]?out|revoke[-_]?(other[-_]?)?sessions?/i;

/** What sending this as someone the app lets in would really do, or null. */
export function harmAsAllowed(
  { method, url, requestHeaders, requestBody }: Exchange,
  shared: SharedApp | null | undefined,
  notWrites: readonly RegExp[] = [],
): string | null {
  const { origin, pathname } = new URL(url);
  // It would end their session for every run after this.
  if (SIGN_OUT.test(pathname)) return "it would end a sign-in";
  const request = { method, url, headers: requestHeaders, body: requestBody };
  const refusal = requestRefusal(
    {
      hosts: [{ origin, production: false }],
      productionAllowance: null,
      allowWrites: true,
      // A tRPC query only reads, whatever its name says.
      trpcPath: TRPC.exec(pathname)?.[1] ?? null,
    },
    request,
    new Date(),
  );
  // Data that is put back before every run may be deleted.
  if (refusal && (shared || refusal.rule !== "delete")) return refusal.why;
  // The red runner sends its own request straight to the app, past the proxy.
  return shared ? sharedAppRefusal(shared, request, notWrites) : null;
}

const nameOf = (cookie: string) => cookie.split("=")[0]!;

/** The cookies the app gets instead, or null when this request is not the refused person's. */
function swapSignIn(
  sent: string,
  { refused, allowed }: Extract<EdgeBreak, { kind: "let_in" }>,
): string | null {
  const have = cookiesOf(sent);
  const theirs = cookiesOf(allowed).map(nameOf);
  const isRefused = refused
    ? hasCookies(sent, refused)
    : !have.some((c) => theirs.includes(nameOf(c)));
  if (!isRefused) return null;
  const dropped = [...theirs, ...cookiesOf(refused ?? "").map(nameOf)];
  return [
    ...have.filter((c) => !dropped.includes(nameOf(c))),
    ...cookiesOf(allowed),
  ].join("; ");
}

export async function startBreakingProxy({
  appOrigin,
  edge,
  allowedHosts,
  shared,
  notWrites = [],
  outboundProxy = null,
  noProxy,
  answerWithinMs = ANSWER_WITHIN_MS,
}: {
  appOrigin: string;
  edge: EdgeBreak | null;
  /** Besides the app's own, as `host[:port]`. */
  allowedHosts: readonly string[];
  /**
   * Set for an app other people use too, which guards it from the test. Without
   * it the app's data is put back before every run, so a delete may go through.
   */
  shared?: SharedApp | null;
  /** Paths of this app that take a POST and change nothing. */
  notWrites?: readonly RegExp[];
  /** The proxy this machine reaches https through, as in `HTTPS_PROXY`. */
  outboundProxy?: string | null;
  /** The hosts it reaches without that proxy, as in `NO_PROXY`. */
  noProxy?: string | null;
  /** How long an answer may take; a read through that proxy is then asked for
   *  again. */
  answerWithinMs?: number;
}): Promise<BreakingProxy> {
  const exchanges: Exchange[] = [];
  const app = new URL(appOrigin);
  const secure = app.protocol === "https:";
  const wayTo = (host: string, port: number) =>
    goesDirect(host, port, noProxy) ? null : outboundProxy;
  const wayToApp = wayTo(app.hostname, portOf(app));
  const agents = {
    "http:": new http.Agent({ keepAlive: true }),
    "https:": wayToApp
      ? new TunnelAgent(wayToApp)
      : new https.Agent({ keepAlive: true }),
  };
  /** A new connection each time, for what must not meet one that has died. */
  const fresh = wayToApp ? new TunnelAgent(wayToApp, false) : null;
  const sockets = new Set<Duplex>();
  const counts = new Map<string, number>();
  const waits: Omit<Wait, "over">[] = [];
  let hiding = false;
  let broken = 0;
  let spoiled: string | null = null;
  let heldBack: string | null = null;
  const refusedHosts = new Set<string>();
  const refusedRequests = new Set<string>();
  const isApp = (url: URL) =>
    url.hostname === app.hostname && portOf(url) === portOf(app);
  const allowed = new Set(allowedHosts.map(shortHost));
  // Its other port would lead past this proxy's eyes.
  allowed.delete(shortHost(app.host));
  const isAllowed = (url: URL) => {
    if (isApp(url)) return true;
    const name = shortHost(url.host);
    if (allowed.has(name)) return true;
    refusedHosts.add(
      name === shortHost(app.host) ? `${name}:${portOf(url)}` : name,
    );
    return false;
  };
  /** Whether one of `named` is met by this request, given how often it came before. */
  const isMet = (keys: string[], named: Occurrence[]) =>
    named.some(
      (o) => keys.includes(o.key) && (counts.get(o.key) ?? 0) >= o.after,
    );

  const handle = async (
    req: http.IncomingMessage,
    res: http.ServerResponse,
  ): Promise<void> => {
    const url = new URL(req.url!, appOrigin);
    if (!isAllowed(url)) {
      res.writeHead(403).end(`${url.host} is not an allowed host.`);
      return;
    }
    const toApp = isApp(url);
    const body = await readAll(req);
    const exchange: Exchange = {
      at: Date.now(),
      method: req.method!,
      url: url.href,
      requestHeaders: without(req.headers, HOP_BY_HOP) as Record<
        string,
        string
      >,
      requestBody: body.length > 0 ? body.toString() : null,
      status: 0,
      responseHeaders: {},
      responseBody: null,
    };
    if (toApp) exchanges.push(exchange);
    const keys = requestKeys(exchange);
    const answer = (status: number, headers: Headers, text: string) => {
      Object.assign(exchange, {
        status,
        responseHeaders: headers,
        responseBody: text,
      });
      res.writeHead(status, headers).end(text);
    };
    const forbidden =
      shared && toApp
        ? sharedAppRefusal(
            shared,
            {
              method: req.method!,
              url: url.href,
              headers: exchange.requestHeaders,
              body: exchange.requestBody,
            },
            notWrites,
          )
        : null;
    if (forbidden) {
      refusedRequests.add(forbidden);
      return answer(
        403,
        { "content-type": "text/plain" },
        `Not sent to the app, which other people use too. ${forbidden}.`,
      );
    }

    if (
      toApp &&
      edge?.kind === "let_in" &&
      keys.some((k) => edge.hold?.includes(k)) &&
      hasCookies(req.headers.cookie ?? "", edge.refused ?? "")
    ) {
      broken++;
      return;
    }
    const lost =
      toApp && edge && "requests" in edge && isMet(keys, edge.requests);
    if (toApp && edge?.kind === "hide_text" && edge.from)
      hiding ||= isMet(keys, [edge.from]);
    // The plan counted only what the app was sent.
    if (toApp)
      for (const key of keys) counts.set(key, (counts.get(key) ?? 0) + 1);

    if (lost && !("recorded" in edge)) {
      broken++;
      return answer(
        500,
        { "content-type": "application/json" },
        '{"error":{"message":"Internal Server Error"}}',
      );
    }
    if (lost && "recorded" in edge) {
      const same = edge.recorded.find(
        (r) => requestKeys(r).join() === keys.join(),
      );
      const text = !same
        ? null
        : edge.kind === "stale_read"
          ? same.responseBody
          : answerFor(same, exchange.requestBody);
      if (!same || text === null) {
        spoiled = `${keys.join(", ")} was sent another way this time and no recorded answer fits it, so it was refused instead.`;
        return answer(502, {}, spoiled);
      }
      broken++;
      return answer(
        same.status,
        // The recorded run's session is not this one's.
        without(
          same.responseHeaders as http.IncomingHttpHeaders,
          new Set([...HOP_BY_HOP, "set-cookie"]),
        ),
        text,
      );
    }

    const headers = without(
      req.headers,
      new Set([...HOP_BY_HOP, "if-none-match", "if-modified-since"]),
    );
    headers["accept-encoding"] = "identity";
    headers.host = url.host;
    if (body.length > 0) headers["content-length"] = String(body.length);
    // A sign-out or a revoked session would end the other person's session for
    // every run after this.
    let swapped =
      toApp && edge?.kind === "let_in" && !SIGN_OUT.test(url.pathname)
        ? swapSignIn(req.headers.cookie ?? "", edge)
        : null;
    const read = isReadMethod(req.method!);
    // As someone allowed, the app would really do it; some do it by GET.
    const harm =
      swapped !== null &&
      (read ? !ASSET.test(url.pathname) : isWrite(exchange, notWrites))
        ? harmAsAllowed(exchange, shared, notWrites)
        : null;
    const why =
      harm ??
      // Its name is a hash, so nothing says what it would do.
      (swapped !== null && shared && req.headers["next-action"]
        ? "it is a server action, which could do anything"
        : null);
    if (why) {
      const cannot = `${keys.join(", ")} can't be tried as someone who is let in: ${why}.`;
      // A page reads much that no check is about, like its notifications.
      if (read) heldBack = cannot;
      else spoiled = cannot;
      swapped = null;
    }
    if (swapped !== null) {
      headers.cookie = swapped;
      broken++;
    }

    const wait = {
      what: `${req.method} ${url.pathname}`,
      from: Date.now(),
      to: Infinity,
    };
    if (toApp) waits.push(wait);
    const answered = () => (wait.to = Math.min(wait.to, Date.now()));
    res.on("close", answered);
    const ask = (agent: http.Agent, drop?: AbortSignal) =>
      new Promise<http.IncomingMessage>((ok, no) => {
        const { request } = url.protocol === "https:" ? https : http;
        const out = request(url, { method: req.method, headers, agent }, ok);
        drop?.addEventListener("abort", () => out.destroy());
        out.on("error", no);
        res.on("close", () => out.destroy());
        out.end(body);
      });
    /** The answer once all of it is there, unless it is one that goes on. */
    const whole = async (agent: http.Agent, drop: AbortSignal) => {
      const upstream = await ask(agent, drop);
      if (GOES_ON.test(upstream.headers["content-type"] ?? ""))
        return { upstream, body: upstream };
      const dropped = new Promise<never>((_, no) =>
        drop.addEventListener("abort", () => no(new Error("not needed"))),
      );
      const bytes = await Promise.race([readAll(upstream), dropped]);
      return { upstream, body: Readable.from([bytes]) };
    };
    /**
     * The first whole answer to a read. In time: that is it. Late: it is asked
     * for again on a new tunnel, and whichever is whole first wins. Lost: the
     * new one is all there is. The loser is dropped, and when both are lost the
     * last error stands.
     */
    const readTwice = async () => {
      const drops: AbortController[] = [];
      const attempt = async (agent: http.Agent) => {
        const drop = new AbortController();
        drops.push(drop);
        const got = await whole(agent, drop.signal);
        for (const other of drops) if (other !== drop) other.abort();
        return got;
      };
      const first = attempt(pooled);
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<null>((ok) => {
        timer = setTimeout(() => ok(null), answerWithinMs);
      });
      const early = await Promise.race([first.catch(() => null), late]);
      clearTimeout(timer);
      if (early || res.destroyed) return early ?? first;
      return Promise.any([first, attempt(fresh!)]).catch((error) => {
        throw (error as AggregateError).errors.at(-1);
      });
    };
    const asked = async (agent: http.Agent) => {
      const upstream = await ask(agent);
      return { upstream, body: upstream };
    };
    // On the way out an answer can get lost, or its second half. A read is
    // asked for once more; a write must not be sent twice, and neither must a
    // link that does something when opened.
    const isTunneled = fresh && url.protocol === "https:";
    const pooled = agents[url.protocol === "https:" ? "https:" : "http:"];
    const { upstream, body: arriving } = !isTunneled
      ? await asked(pooled)
      : !read || actsWhenOpened(url.pathname)
        ? await asked(fresh)
        : await readTwice();
    if (GOES_ON.test(upstream.headers["content-type"] ?? "")) answered();
    exchange.status = upstream.statusCode!;
    exchange.responseHeaders = without(upstream.headers, HOP_BY_HOP);
    if (swapped !== null) delete exchange.responseHeaders["set-cookie"];

    const isText =
      TEXT.test(String(upstream.headers["content-type"] ?? "")) &&
      !upstream.headers["content-encoding"];
    const script = isScript(exchange);
    if (toApp && isText && edge?.kind === "hide_text" && (hiding || script)) {
      const bytes = await readAll(arriving);
      const text = bytes.toString();
      const hidden = hideText(text, edge.texts, script);
      exchange.responseBody = text;
      if (hidden !== text) broken++;
      res
        .writeHead(exchange.status, exchange.responseHeaders)
        .end(hidden === text ? bytes : hidden);
      return;
    }
    res.writeHead(exchange.status, exchange.responseHeaders);
    await pipeline(
      arriving,
      async function* (parts: AsyncIterable<Buffer>) {
        const kept: Buffer[] = [];
        for await (const part of parts) {
          if (isText) kept.push(part);
          yield part;
        }
        if (isText) exchange.responseBody = Buffer.concat(kept).toString();
      },
      res,
    );
  };

  const onRequest: http.RequestListener = (req, res) => {
    handle(req, res).catch((error: unknown) => {
      // Half an answer must not look like a whole one.
      if (res.headersSent) res.destroy();
      else res.writeHead(502).end(`The app did not answer: ${String(error)}`);
    });
  };
  const server = http.createServer(onRequest);
  /** Reads what is sent to the app: over https, with the proxy's certificate. */
  const reader = secure
    ? https.createServer(await makeCertificate(app.hostname), onRequest)
    : server;
  const track = (...pair: Duplex[]) => {
    for (const s of pair) {
      sockets.add(s);
      s.on("error", () => pair.forEach((x) => x.destroy()));
      s.on("close", () => sockets.delete(s));
    }
  };
  const reach = (host: string, port: number) => {
    const by = wayTo(host, port);
    return by ? tunnel(by, host, port) : dial(host, port);
  };
  /** Ties a client to a connection still being opened for it. */
  const join = (
    client: Duplex,
    opening: Promise<net.Socket>,
    opened: (out: net.Socket) => void,
  ) => {
    track(client);
    opening.then(
      (out) => {
        track(client, out);
        if (client.destroyed) out.destroy();
        else opened(out);
      },
      () => client.destroy(),
    );
  };
  // A tunnel is asked for everything over https, and by Playwright's own
  // `request` calls even for plain http. The app's leads back into this proxy,
  // which reads it like any other request;
  // anything else that is allowed is carried through unread.
  server.on("connect", (req, client: net.Socket, head: Buffer) => {
    const target = new URL(`http://${req.url}`);
    if (!isAllowed(target)) {
      track(client);
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const own = reader.address() as AddressInfo;
    const opening = isApp(target)
      ? dial(own.address, own.port)
      : reach(target.hostname, portOf(target));
    join(client, opening, (out) => {
      client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      out.write(head);
      out.pipe(client).pipe(out);
    });
  });
  // A web socket is carried through unread and unbroken, one to the app too: it
  // goes straight there, not by way of the reader as a tunnel does.
  const onUpgrade = (
    req: http.IncomingMessage,
    client: Duplex,
    head: Buffer,
  ) => {
    const url = new URL(req.url!, appOrigin);
    if (!isAllowed(url)) {
      track(client);
      client.end("HTTP/1.1 403 Forbidden\r\n\r\n");
      return;
    }
    const opened = (out: net.Socket) => {
      const lines = [`${req.method} ${url.pathname}${url.search} HTTP/1.1`];
      for (let i = 0; i < req.rawHeaders.length; i += 2)
        lines.push(`${req.rawHeaders[i]}: ${req.rawHeaders[i + 1]}`);
      out.write(lines.join("\r\n") + "\r\n\r\n");
      out.write(head);
      out.pipe(client).pipe(out);
    };
    const [host, port] = [url.hostname, portOf(url)];
    // Like any other request, one without https goes straight there.
    const opening = url.protocol === "https:" ? reach : dial;
    join(client, opening(host, port), (socket) => {
      if (url.protocol !== "https:") return opened(socket);
      const out = secured(socket, host, () => opened(out));
      track(client, out);
    });
  };
  const servers = new Set([server, reader]);
  for (const s of servers) {
    s.on("upgrade", onUpgrade);
    await new Promise<void>((ok, no) => {
      s.once("error", no);
      s.listen(0, "127.0.0.1", ok);
    });
  }

  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    exchanges,
    broken: () => broken,
    spoiled: () => spoiled,
    heldBack: () => heldBack,
    refusedHosts: () => [...refusedHosts],
    refusedRequests: () =>
      refusedRequests.size > 0
        ? `Other people use this app, so a run that sends this does not count, and it was not sent on: ${[...refusedRequests].join("; ")}. Test what can be seen without it.`
        : null,
    waits: () =>
      waits.map(({ to, ...wait }) => ({
        ...wait,
        to: Math.min(to, Date.now()),
        over: to < Infinity,
      })),
    async close() {
      for (const a of Object.values(agents)) a.destroy();
      fresh?.destroy();
      for (const s of sockets) s.destroy();
      await Promise.all(
        [...servers].map((s) => {
          s.closeAllConnections();
          return new Promise((done) => s.close(done));
        }),
      );
    },
  };
}
