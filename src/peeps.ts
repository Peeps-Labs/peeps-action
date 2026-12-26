/**
 * The runner's client for Peeps cloud. Authenticates with the job's OIDC
 * token (audience fixed to https://peepsai.com, the same for every Peeps
 * environment): requested from GitHub Actions, or the ID token GitLab CI/CD
 * issued the job. Outside either, with PEEPS_API_KEY.
 */

import { describeError } from "./delivery";
import type { RunnerEnv } from "./env";

export const PEEPS_OIDC_AUDIENCE = "https://peepsai.com";
const TOKEN_TRIES = 5;
const TOKEN_TIMEOUT_MS = 15_000;

/** Resolves after `ms`, or at once when `signal` ends. */
function pause(ms: number, signal: AbortSignal | undefined): Promise<void> {
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
    if (signal?.aborted) done();
  });
}

/** `exp` of a JWT in ms, or "far future" for an opaque API key. */
function expiryOf(token: string): number {
  const parts = token.split(".");
  if (parts.length !== 3) return Number.MAX_SAFE_INTEGER;
  try {
    const payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf8")) as { exp?: number };
    return typeof payload.exp === "number" ? payload.exp * 1000 : Number.MAX_SAFE_INTEGER;
  } catch {
    return Number.MAX_SAFE_INTEGER;
  }
}

/**
 * Which machine ran the job, for the batch page's "Ran on" row: the runner's
 * name and whether GitHub or the team hosts it. Only what the runner set, and
 * only printable ASCII, since a header value can carry nothing else.
 */
export function runnerHeaders(env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const headers: Record<string, string> = {};
  const name = env.RUNNER_NAME?.replace(/[^\x20-\x7e]/g, "").trim().slice(0, 64);
  const hosting = env.RUNNER_ENVIRONMENT?.replace(/[^\x20-\x7e]/g, "").trim().slice(0, 32);
  if (name) headers["X-Peeps-Runner-Name"] = name;
  if (hosting) headers["X-Peeps-Runner-Environment"] = hosting;
  return headers;
}

/** A non-2xx answer from Peeps, with what it said, so a caller can tell answers apart. */
export class PeepsHttpError extends Error {
  constructor(
    readonly path: string,
    readonly status: number,
    readonly body: string,
  ) {
    super(`Peeps ${path} → ${status}: ${body.slice(0, 500)}`);
    this.name = "PeepsHttpError";
  }

  /** The `error` code of a JSON body, e.g. `batch_closed`; null otherwise. */
  get code(): string | null {
    try {
      const parsed = JSON.parse(this.body) as { error?: unknown };
      return typeof parsed.error === "string" ? parsed.error : null;
    } catch {
      return null;
    }
  }
}

export class PeepsClient {
  private tokenPromise: Promise<string> | null = null;
  private tokenExpiresAt = 0;

  constructor(private readonly env: RunnerEnv) {}

  /**
   * The bearer token Peeps accepts for this job. GitHub's OIDC tokens live
   * about ten minutes and can be re-requested for as long as the job runs, so
   * an agent session lasting longer than that re-mints transparently.
   * `signal` ends a mint, its tries too.
   */
  async token(signal?: AbortSignal): Promise<string> {
    if (this.tokenPromise && Date.now() < this.tokenExpiresAt - 60_000) return this.tokenPromise;
    this.tokenPromise = this.mintToken(signal).then((token) => {
      this.tokenExpiresAt = expiryOf(token);
      return token;
    });
    return this.tokenPromise;
  }

  private async mintToken(signal?: AbortSignal): Promise<string> {
    // OIDC first, and `PEEPS_API_KEY` only as the off-GitHub fallback. The key
    // used to be read at the top of this function, which read as though it
    // were being preferred.
    // GitLab issues the job's ID token up front, for the job's lifetime, so
    // there is nothing to request (and nothing to re-mint).
    if (this.env.idToken) return this.env.idToken;
    if (this.env.oidc) {
      const url = new URL(this.env.oidc.requestUrl);
      url.searchParams.set("audience", PEEPS_OIDC_AUDIENCE);
      // GitHub's token service answers 5xx now and then (a 503 killed one
      // agent job before it attached), and the machine's network can drop; a
      // 4xx is a real permissions problem.
      for (let attempt = 1; ; attempt++) {
        let response: Response;
        try {
          response = await fetch(url, {
            headers: {
              Authorization: `Bearer ${this.env.oidc.requestToken}`,
              Accept: "application/json",
            },
            signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(TOKEN_TIMEOUT_MS)]) : AbortSignal.timeout(TOKEN_TIMEOUT_MS),
          });
        } catch (error) {
          if (attempt >= TOKEN_TRIES || signal?.aborted) throw error;
          console.log(`[peeps] OIDC token request failed; retrying (${attempt}/${TOKEN_TRIES}): ${describeError(error)}`);
          await pause(2_000 * attempt, signal);
          signal?.throwIfAborted();
          continue;
        }
        if (response.ok) {
          const data = (await response.json()) as { value?: string };
          if (!data.value) throw new Error("GitHub returned no OIDC token value");
          return data.value;
        }
        if (response.status < 500 || attempt >= TOKEN_TRIES) {
          throw new Error(
            `Could not obtain a GitHub OIDC token (${response.status}). Does the job have \`permissions: id-token: write\`?`,
          );
        }
        console.log(`[peeps] OIDC token request returned ${response.status}; retrying (${attempt}/${TOKEN_TRIES})`);
        await pause(2_000 * attempt, signal);
        signal?.throwIfAborted();
      }
    }
    const apiKey = process.env.PEEPS_API_KEY;
    if (apiKey) return apiKey;
    throw new Error(
      this.env.platform === "gitlab"
        ? "No credentials: give the Peeps job `id_tokens: { PEEPS_ID_TOKEN: { aud: https://peepsai.com } }`, or set PEEPS_API_KEY."
        : "No credentials: run inside GitHub Actions with `id-token: write`, or set PEEPS_API_KEY.",
    );
  }

  /** Raw upload (artifacts). Retries transient failures a couple of times. */
  async postBytes(path: string, bytes: Buffer): Promise<void> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const response = await fetch(`${this.env.peepsUrl}${path}`, {
          method: "POST",
          headers: {
            Authorization: `Bearer ${await this.token()}`,
            "Content-Type": "application/octet-stream",
            "Content-Length": String(bytes.byteLength),
            "User-Agent": "peeps-action/0.1",
            ...runnerHeaders(),
          },
          body: new Uint8Array(bytes),
          signal: AbortSignal.timeout(120_000),
        });
        if (response.ok) return;
        const text = await response.text();
        if (response.status < 500 && response.status !== 408 && response.status !== 429) {
          throw new Error(`Peeps ${path} → ${response.status}: ${text.slice(0, 300)}`);
        }
        lastError = new Error(`Peeps ${path} → ${response.status}`);
      } catch (error) {
        lastError = error;
      }
      await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  /** GET that treats 204 as "nothing" (long-poll idle) instead of an error. */
  async getOrNull<T>(path: string): Promise<T | null> {
    const response = await fetch(`${this.env.peepsUrl}${path}`, {
      headers: {
        Authorization: `Bearer ${await this.token()}`,
        Accept: "application/json",
        "User-Agent": "peeps-action/0.1",
        ...runnerHeaders(),
      },
      signal: AbortSignal.timeout(40_000),
    });
    if (response.status === 204) return null;
    const text = await response.text();
    if (!response.ok) {
      throw new PeepsHttpError(path, response.status, text);
    }
    return JSON.parse(text) as T;
  }

  async get<T>(path: string, signal?: AbortSignal): Promise<T> {
    const response = await fetch(`${this.env.peepsUrl}${path}`, {
      headers: {
        Authorization: `Bearer ${await this.token()}`,
        Accept: "application/json",
        "User-Agent": "peeps-action/0.1",
        ...runnerHeaders(),
      },
      ...(signal ? { signal } : {}),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new PeepsHttpError(path, response.status, text);
    }
    return JSON.parse(text) as T;
  }

  async post<T>(path: string, body: unknown, signal?: AbortSignal): Promise<T> {
    const response = await fetch(`${this.env.peepsUrl}${path}`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${await this.token()}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        "User-Agent": "peeps-action/0.1",
        ...runnerHeaders(),
      },
      body: JSON.stringify(body),
      ...(signal ? { signal } : {}),
    });
    const text = await response.text();
    if (!response.ok) {
      throw new PeepsHttpError(path, response.status, text);
    }
    return (text ? JSON.parse(text) : {}) as T;
  }
}
