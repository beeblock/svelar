/**
 * Svelar Middleware
 *
 * Laravel-inspired middleware system that integrates with SvelteKit hooks.
 *
 * @example
 * ```ts
 * class AuthMiddleware extends Middleware {
 *   async handle(ctx: MiddlewareContext, next: NextFunction): Promise<Response | void> {
 *     const token = ctx.event.request.headers.get('authorization');
 *     if (!token) return new Response('Unauthorized', { status: 401 });
 *     ctx.event.locals.user = await verifyToken(token);
 *     return next();
 *   }
 * }
 * ```
 */

import { createHmac } from 'node:crypto';
import { isIP } from 'node:net';
import { Cache } from '../cache/index.js';
import { singleton } from '../support/singleton.js';

// ── Types ──────────────────────────────────────────────────

export interface MiddlewareContext {
  /** The SvelteKit RequestEvent */
  event: any;
  /** Route parameters */
  params: Record<string, any>;
  /** App.Locals */
  locals: Record<string, any>;
}

export type NextFunction = () => Promise<Response | void>;

export type MiddlewareHandler = (ctx: MiddlewareContext, next: NextFunction) => Promise<Response | void>;

export type TrustedProxy =
  | boolean
  | string[]
  | { addresses: readonly string[]; maxHops?: number }
  | ((address: string, ctx: MiddlewareContext) => boolean | Promise<boolean>);

const proxyDefaults = singleton('svelar.trusted-proxy', () => ({ value: false as TrustedProxy }));

/** Proxies trusted by every limiter that does not set its own `trustedProxy`. Set by `createSvelarApp()`. */
export function setDefaultTrustedProxy(trustedProxy: TrustedProxy): void {
  proxyDefaults.value = trustedProxy;
}

/**
 * The path SvelteKit routes on. `url.pathname` keeps percent-escapes, so `/api/p%61rtner` reaches the
 * `/api/partner` route while a raw comparison misses it. Never compare `url.pathname` for security.
 */
export function routedPathname(event: any): string {
  const pathname: string = event.url.pathname;
  try { return pathname.split('%25').map(decodeURI).join('%25'); }
  catch { return pathname; } // SvelteKit does not route malformed escapes.
}

export async function resolveClientIp(ctx: MiddlewareContext, trustedProxy: TrustedProxy = proxyDefaults.value): Promise<string> {
  const remoteAddress = ctx.event.getClientAddress?.() ?? 'unknown';
  const maximum = typeof trustedProxy === 'object' && !Array.isArray(trustedProxy) ? trustedProxy.maxHops ?? 32 : 32;
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 32) throw new RangeError('Trusted proxy maxHops must be 1 to 32.');
  if (!await shouldTrustProxy(remoteAddress, ctx, trustedProxy)) return remoteAddress;
  const forwarded = ctx.event.request.headers.get('x-forwarded-for');
  if (!forwarded || forwarded.length > 4096) return remoteAddress;
  const chain = forwarded.split(',').map((address: string) => address.trim());
  if (chain.length > 32 || chain.some((address: string) => !isIP(address))) return remoteAddress;
  let address = remoteAddress;
  for (let index = chain.length - 1, hops = 0; index >= 0 && hops < maximum; index--, hops++) {
    if (!await shouldTrustProxy(address, ctx, trustedProxy)) break;
    address = chain[index];
  }
  return address;
}

async function shouldTrustProxy(
  remoteAddress: string,
  ctx: MiddlewareContext,
  trustedProxy: TrustedProxy,
): Promise<boolean> {
  if (typeof trustedProxy === 'boolean') return trustedProxy;
  if (Array.isArray(trustedProxy)) return trustedProxy.includes(remoteAddress);
  if (typeof trustedProxy === 'object') {
    if (!trustedProxy || !Array.isArray(trustedProxy.addresses) || trustedProxy.addresses.some((address) => !isIP(address))) throw new TypeError('Trusted proxy addresses must be explicit IP addresses.');
    return trustedProxy.addresses.includes(remoteAddress);
  }
  return trustedProxy(remoteAddress, ctx);
}

// ── Base Middleware Class ───────────────────────────────────

export abstract class Middleware {
  /**
   * Handle the incoming request.
   * Call next() to pass the request to the next middleware.
   * Return a Response to short-circuit the pipeline.
   */
  abstract handle(ctx: MiddlewareContext, next: NextFunction): Promise<Response | void>;
}

// ── Middleware Stack ────────────────────────────────────────

export class MiddlewareStack {
  private middleware: Array<Middleware | MiddlewareHandler> = [];
  private namedMiddleware = new Map<string, Middleware | MiddlewareHandler>();

  /**
   * Add middleware to the stack
   */
  use(middleware: Middleware | MiddlewareHandler | (new () => Middleware)): this {
    if (typeof middleware === 'function' && 'prototype' in middleware && typeof middleware.prototype?.handle === 'function') {
      // It's a class constructor — instantiate it
      this.middleware.push(new (middleware as new () => Middleware)());
    } else {
      this.middleware.push(middleware as Middleware | MiddlewareHandler);
    }
    return this;
  }

  /**
   * Register named middleware (for per-route usage)
   */
  register(name: string, middleware: Middleware | MiddlewareHandler | (new () => Middleware)): this {
    if (typeof middleware === 'function' && 'prototype' in middleware && typeof middleware.prototype?.handle === 'function') {
      this.namedMiddleware.set(name, new (middleware as new () => Middleware)());
    } else {
      this.namedMiddleware.set(name, middleware as Middleware | MiddlewareHandler);
    }
    return this;
  }

  /**
   * Get a named middleware
   */
  get(name: string): Middleware | MiddlewareHandler | undefined {
    return this.namedMiddleware.get(name);
  }

  /**
   * Execute the middleware stack
   */
  async execute(
    ctx: MiddlewareContext,
    finalHandler: () => Promise<Response | void>,
    additionalMiddleware?: string[]
  ): Promise<Response | void> {
    // Combine global middleware + named middleware for this route
    const stack: Array<Middleware | MiddlewareHandler> = [...this.middleware];

    if (additionalMiddleware) {
      for (const name of additionalMiddleware) {
        const mw = this.namedMiddleware.get(name);
        if (mw) stack.push(mw);
      }
    }

    // Build the chain from right to left
    let next: () => Promise<Response | void> = finalHandler;

    for (let i = stack.length - 1; i >= 0; i--) {
      const mw = stack[i];
      const currentNext = next;

      // Duck-type check: if it has a .handle() method, treat as Middleware instance
      // (instanceof fails across tsup bundle boundaries due to duplicate class copies)
      if (typeof (mw as Middleware).handle === 'function') {
        next = () => (mw as Middleware).handle(ctx, currentNext);
      } else {
        next = () => (mw as MiddlewareHandler)(ctx, currentNext);
      }
    }

    return next();
  }

  /**
   * Get the count of global middleware
   */
  count(): number {
    return this.middleware.length;
  }
}

// ── Built-in Middleware ─────────────────────────────────────

/** CORS Middleware */
export interface CorsOptions {
  origin?: string | string[];
  methods?: string[];
  headers?: string[];
  /** Alias for methods, matching the public docs. */
  allowMethods?: string[];
  /** Alias for headers, matching the public docs. */
  allowHeaders?: string[];
  exposeHeaders?: string[];
  credentials?: boolean;
  maxAge?: number;
}

export class CorsMiddleware extends Middleware {
  constructor(private options: CorsOptions = {}) {
    super();
  }

  async handle(ctx: MiddlewareContext, next: NextFunction): Promise<Response | void> {
    if (ctx.event.request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: this.buildHeaders(ctx),
      });
    }

    const response = await next();

    // If there's no response to modify, bail
    if (!response) return;

    const headers = this.buildHeaders(ctx);
    headers.forEach((value, key) => {
      response.headers.set(key, value);
    });

    return response;
  }

  private buildHeaders(ctx: MiddlewareContext): Headers {
    const headers = new Headers();
    const origin = this.resolveOrigin(ctx);

    if (origin) {
      headers.set('Access-Control-Allow-Origin', origin);
      if (origin !== '*') {
        headers.set('Vary', 'Origin');
      }
    }

    headers.set(
      'Access-Control-Allow-Methods',
      (this.options.methods ?? this.options.allowMethods ?? ['GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'OPTIONS']).join(', ')
    );
    headers.set(
      'Access-Control-Allow-Headers',
      (this.options.headers ?? this.options.allowHeaders ?? ['Content-Type', 'Authorization']).join(', ')
    );

    if (this.options.exposeHeaders?.length) {
      headers.set('Access-Control-Expose-Headers', this.options.exposeHeaders.join(', '));
    }

    if (this.options.credentials) {
      headers.set('Access-Control-Allow-Credentials', 'true');
    }

    if (this.options.maxAge) {
      headers.set('Access-Control-Max-Age', String(this.options.maxAge));
    }

    return headers;
  }

  private resolveOrigin(ctx: MiddlewareContext): string | null {
    const requestOrigin = ctx.event.request.headers.get('origin');
    const configured = this.options.origin;

    if (configured === undefined || configured === '*') {
      return this.options.credentials && requestOrigin ? requestOrigin : '*';
    }

    if (Array.isArray(configured)) {
      if (configured.includes('*')) {
        return this.options.credentials && requestOrigin ? requestOrigin : '*';
      }
      if (requestOrigin && configured.includes(requestOrigin)) {
        return requestOrigin;
      }
      return null;
    }

    return configured;
  }
}

/** Rate Limiting Middleware */
export interface RateLimitOptions {
  maxRequests?: number;
  windowMs?: number;
  /** Override the identity used for limiting. Defaults to client IP. */
  keyGenerator?: (ctx: MiddlewareContext) => string | Promise<string>;
  /** Override the 429 response. */
  handler?: (ctx: MiddlewareContext, retryAfter: number) => Response | Promise<Response>;
  /** Use Svelar cache for shared limits across app instances. Defaults to in-memory. */
  store?: 'memory' | 'cache';
  /** Cache store name when store is "cache". Defaults to the configured default cache store. */
  cacheStore?: string;
  /** Prefix for rate-limit keys. */
  prefix?: string;
  /** Whether to trust X-Forwarded-For from a known proxy. Defaults to the createSvelarApp() setting, or false. */
  trustedProxy?: TrustedProxy;
}

export class RateLimitMiddleware extends Middleware {
  private requests = new Map<string, { count: number; resetAt: number }>();
  private maxRequests: number;
  private windowMs: number;
  private keyGenerator: (ctx: MiddlewareContext) => string | Promise<string>;
  private handler?: (ctx: MiddlewareContext, retryAfter: number) => Response | Promise<Response>;
  private store: 'memory' | 'cache';
  private cacheStore?: string;
  private prefix: string;
  private trustedProxy?: TrustedProxy;

  constructor(options: RateLimitOptions = {}) {
    super();
    this.maxRequests = options.maxRequests ?? 60;
    this.windowMs = options.windowMs ?? 60_000;
    this.keyGenerator = options.keyGenerator ?? ((ctx) => this.defaultKey(ctx));
    this.handler = options.handler;
    this.store = options.store ?? 'memory';
    this.cacheStore = options.cacheStore;
    this.prefix = options.prefix ?? 'rate-limit';
    this.trustedProxy = options.trustedProxy;
  }

  async handle(ctx: MiddlewareContext, next: NextFunction): Promise<Response | void> {
    const key = await this.keyGenerator(ctx);
    const { count, resetAt } = this.store === 'cache'
      ? await this.hitCacheStore(key)
      : this.hitMemoryStore(key);

    const retryAfter = Math.max(1, Math.ceil((resetAt - Date.now()) / 1000));
    const headers = this.headers(count, resetAt, retryAfter);

    if (count > this.maxRequests) {
      if (this.handler) {
        const response = await this.handler(ctx, retryAfter);
        this.applyHeaders(response, headers);
        return response;
      }

      return new Response(
        JSON.stringify({ error: 'Too many requests' }),
        {
          status: 429,
          headers: {
            'Content-Type': 'application/json',
            ...headers,
          },
        }
      );
    }

    const response = await next();
    this.applyHeaders(response, headers);
    return response;
  }

  private async defaultKey(ctx: MiddlewareContext): Promise<string> {
    return resolveClientIp(ctx, this.trustedProxy);
  }

  private hitMemoryStore(key: string): { count: number; resetAt: number } {
    const now = Date.now();
    const entry = this.requests.get(key);

    if (entry && now < entry.resetAt) {
      entry.count++;
      return entry;
    }

    const fresh = { count: 1, resetAt: now + this.windowMs };
    this.requests.set(key, fresh);
    return fresh;
  }

  private async hitCacheStore(key: string): Promise<{ count: number; resetAt: number }> {
    const store = Cache.store(this.cacheStore);
    const cacheKey = `${this.prefix}:${key}`;
    const ttl = Math.max(1, Math.ceil(this.windowMs / 1000));
    const result = await store.incrementWithTtl(cacheKey, ttl, 1);
    return {
      count: result.value,
      resetAt: result.expiresAt ?? Date.now() + this.windowMs,
    };
  }

  private headers(count: number, resetAt: number, retryAfter: number): Record<string, string> {
    return {
      'X-RateLimit-Limit': String(this.maxRequests),
      'X-RateLimit-Remaining': String(Math.max(0, this.maxRequests - count)),
      'X-RateLimit-Reset': String(Math.ceil(resetAt / 1000)),
      'Retry-After': count > this.maxRequests ? String(retryAfter) : '0',
    };
  }

  private applyHeaders(response: Response | void, headers: Record<string, string>): void {
    if (!(response instanceof Response)) return;
    for (const [name, value] of Object.entries(headers)) {
      if (name === 'Retry-After' && value === '0') continue;
      response.headers.set(name, value);
    }
  }
}

/** Logging Middleware */
export interface LoggingOptions {
  level?: 'debug' | 'info' | 'warn' | 'error';
  format?: string;
}

export class LoggingMiddleware extends Middleware {
  private level: 'debug' | 'info' | 'warn' | 'error';
  private format: string;

  constructor(options: LoggingOptions = {}) {
    super();
    this.level = options.level ?? 'info';
    this.format = options.format ?? '[{timestamp}] {method} {path} → {status} ({duration}ms)';
  }

  async handle(ctx: MiddlewareContext, next: NextFunction): Promise<Response | void> {
    const start = Date.now();
    const method = ctx.event.request.method;
    const path = ctx.event.url.pathname;

    const response = await next();

    const duration = Date.now() - start;
    const status = response instanceof Response ? response.status : 200;
    const message = this.format
      .replaceAll('{timestamp}', new Date().toISOString())
      .replaceAll('{method}', method)
      .replaceAll('{path}', path)
      .replaceAll('{status}', String(status))
      .replaceAll('{duration}', String(duration));

    console[this.level](message);

    return response;
  }
}

// ── Security Middleware ──────────────────────────────────────

/**
 * CSRF Protection Middleware (Double-submit cookie pattern)
 *
 * Generates a random CSRF token, sets it as a cookie, and validates
 * that mutation requests (POST, PUT, PATCH, DELETE) include the token
 * in either the `X-CSRF-Token` header or a `_csrf` body field.
 *
 * Safe methods (GET, HEAD, OPTIONS) and API requests with verified Bearer tokens
 * are exempt since they are not vulnerable to CSRF.
 */
export interface CsrfOptions {
  cookieName?: string;
  headerName?: string;
  fieldName?: string;
  /** Random token byte length before hex encoding (default: 32 bytes = 64 hex chars). */
  tokenLength?: number;
  excludePaths?: string[];
  /** Exact mutation paths whose own handler authenticates a server/provider credential. */
  excludeExactPaths?: string[];
  /** If set, CSRF validation only applies to requests matching these path prefixes */
  onlyPaths?: string[];
}

export class CsrfMiddleware extends Middleware {
  private cookieName: string;
  private headerName: string;
  private fieldName: string;
  private tokenLength: number;
  private excludePaths: string[];
  private excludeExactPaths: Set<string>;
  private onlyPaths: string[] | null;

  constructor(options: CsrfOptions = {}) {
    super();
    this.cookieName = options.cookieName ?? 'XSRF-TOKEN';
    this.headerName = options.headerName ?? 'X-CSRF-Token';
    this.fieldName = options.fieldName ?? '_csrf';
    this.tokenLength = options.tokenLength ?? 32;
    const paths = (value: string[], label: string): string[] => {
      if (!Array.isArray(value) || value.some((path) => typeof path !== 'string' || !path.startsWith('/')
        || path.startsWith('//') || /[?#\\\x00-\x20\x7f]/.test(path))) throw new TypeError(`Invalid CSRF ${label}.`);
      return [...value];
    };
    this.excludePaths = paths(options.excludePaths ?? [], 'excludePaths');
    this.excludeExactPaths = new Set(paths(options.excludeExactPaths ?? [], 'excludeExactPaths'));
    this.onlyPaths = options.onlyPaths === undefined ? null : paths(options.onlyPaths, 'onlyPaths');
  }

  async handle(ctx: MiddlewareContext, next: NextFunction): Promise<Response | void> {
    const { event } = ctx;
    const method = event.request.method.toUpperCase();

    // Safe methods don't need CSRF validation
    if (['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      return this.setTokenAndContinue(ctx, next);
    }

    // AuthenticateMiddleware must run first; a caller-supplied header is not proof of token auth.
    const authHeader = event.request.headers.get('authorization') ?? '';
    if (/^Bearer\s+\S+$/i.test(authHeader) && event.locals.authenticatedVia === 'bearer') {
      return next();
    }

    // Only enforce CSRF on specific paths (if configured)
    const pathname = routedPathname(event);
    const matches = (prefix: string) => pathname === prefix
      || pathname.startsWith(prefix.endsWith('/') ? prefix : prefix + '/');
    if (this.onlyPaths && !this.onlyPaths.some(matches)) {
      return this.setTokenAndContinue(ctx, next);
    }

    // Excluded paths (e.g. webhooks)
    if (this.excludeExactPaths.has(pathname) || this.excludePaths.some(matches)) {
      return next();
    }

    // Validate CSRF token
    const cookieToken = this.getCookieToken(event);
    const submittedToken =
      event.request.headers.get(this.headerName) ??
      (await this.getBodyToken(event));

    if (!cookieToken || !submittedToken || !this.timingSafeEqual(cookieToken, submittedToken)) {
      return new Response(
        JSON.stringify({ message: 'CSRF token mismatch' }),
        {
          status: 419,
          headers: { 'Content-Type': 'application/json' },
        }
      );
    }

    return next();
  }

  private async setTokenAndContinue(
    ctx: MiddlewareContext,
    next: NextFunction
  ): Promise<Response | void> {
    const response = await next();
    if (!(response instanceof Response)) return response;

    // Always (re-)set the cookie without HttpOnly so client JS can read it.
    // This also repairs cookies previously set with the invalid `HttpOnly=false` attribute.
    const existing = this.getCookieToken(ctx.event);
    const token = existing || this.generateToken();
    response.headers.append(
      'Set-Cookie',
      `${this.cookieName}=${token}; Path=/; SameSite=Lax`
    );
    return response;
  }

  private getCookieToken(event: any): string | null {
    const cookies = event.request.headers.get('cookie') ?? '';
    const escaped = this.cookieName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const match = cookies.match(new RegExp(`(?:^|;\\s*)${escaped}=([^;]+)`));
    return match ? match[1] : null;
  }

  private async getBodyToken(event: any): Promise<string | null> {
    try {
      const ct = event.request.headers.get('content-type') ?? '';
      if (ct.includes('application/x-www-form-urlencoded') || ct.includes('multipart/form-data')) {
        const clone = event.request.clone();
        const formData = await clone.formData();
        return formData.get(this.fieldName) as string | null;
      }
      if (ct.includes('application/json')) {
        const clone = event.request.clone();
        const body = await clone.json();
        return body[this.fieldName] ?? null;
      }
    } catch {
      // Ignore parse errors
    }
    return null;
  }

  private generateToken(): string {
    const bytes = new Uint8Array(this.tokenLength);
    crypto.getRandomValues(bytes);
    return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  }

  private timingSafeEqual(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    const encoder = new TextEncoder();
    const bufA = encoder.encode(a);
    const bufB = encoder.encode(b);
    let result = 0;
    for (let i = 0; i < bufA.length; i++) {
      result |= bufA[i] ^ bufB[i];
    }
    return result === 0;
  }
}

/**
 * Origin Validation Middleware
 *
 * Blocks mutation requests (POST, PUT, PATCH, DELETE) where the Origin header
 * doesn't match the application's own origin. Prevents cross-origin API abuse.
 *
 * SvelteKit's own CSRF check validates Origin on form submissions, but this
 * extends the protection to fetch/XHR API calls as well.
 */
export class OriginMiddleware extends Middleware {
  private allowedOrigins: Set<string>;

  constructor(
    options: {
      /** Extra allowed origins beyond the app's own (e.g. for mobile apps or partner APIs) */
      allowedOrigins?: string[];
    } = {}
  ) {
    super();
    this.allowedOrigins = new Set(options.allowedOrigins ?? []);
  }

  async handle(ctx: MiddlewareContext, next: NextFunction): Promise<Response | void> {
    const { event } = ctx;
    const method = event.request.method.toUpperCase();

    // Safe methods are fine
    if (['GET', 'HEAD', 'OPTIONS'].includes(method)) {
      return next();
    }

    // Only verified credential auth, never session auth with an arbitrary Bearer header.
    const authHeader = event.request.headers.get('authorization') ?? '';
    if (/^Bearer\s+\S+$/i.test(authHeader) && event.locals.authenticatedVia === 'bearer') {
      return next();
    }

    const origin = event.request.headers.get('origin');

    // No Origin header — could be same-origin (some browsers omit it) or a server-to-server call
    // Fall through and let other middleware (CSRF) handle it
    if (!origin) {
      return next();
    }

    // Check against the app's own origin
    const appOrigin = event.url.origin;
    if (origin === appOrigin || this.allowedOrigins.has(origin)) {
      return next();
    }

    return new Response(
      JSON.stringify({ message: 'Cross-origin request blocked' }),
      {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      }
    );
  }
}

/**
 * API Signature Verification Middleware
 *
 * Verifies that incoming API requests are signed with an HMAC signature.
 * This provides an extra layer of security beyond Bearer tokens — even if
 * a token is stolen, requests can't be forged without the signing secret.
 *
 * Clients sign requests by computing:
 *   HMAC-SHA256(secret, timestamp + method + path + body)
 *
 * And sending the signature + timestamp in headers:
 *   X-Signature: <hex digest>
 *   X-Timestamp: <unix seconds>
 *
 * The middleware rejects requests with:
 * - Missing signature or timestamp headers
 * - Timestamp older than the tolerance window (prevents replay attacks)
 * - Invalid HMAC signature
 *
 * @example
 * ```ts
 * new SignatureMiddleware({
 *   secret: process.env.API_SIGNING_SECRET,
 *   tolerance: 300,  // 5 minutes
 * })
 * ```
 */
export class SignatureMiddleware extends Middleware {
  private secret: string;
  private tolerance: number;
  private signatureHeader: string;
  private timestampHeader: string;
  private onlyPaths: string[] | null;

  constructor(
    options: {
      /** The shared signing secret */
      secret: string;
      /** Max age of a request in seconds (default: 300 = 5 minutes) */
      tolerance?: number;
      /** Header name for the signature (default: 'X-Signature') */
      signatureHeader?: string;
      /** Header name for the timestamp (default: 'X-Timestamp') */
      timestampHeader?: string;
      /** If set, only enforce signature on these path prefixes */
      onlyPaths?: string[];
    }
  ) {
    super();
    this.secret = options.secret;
    this.tolerance = options.tolerance ?? 300;
    this.signatureHeader = options.signatureHeader ?? 'X-Signature';
    this.timestampHeader = options.timestampHeader ?? 'X-Timestamp';
    this.onlyPaths = options.onlyPaths ?? null;
  }

  async handle(ctx: MiddlewareContext, next: NextFunction): Promise<Response | void> {
    const { event } = ctx;

    // Only enforce on matching paths (if configured)
    if (this.onlyPaths) {
      const pathname = routedPathname(event);
      if (!this.onlyPaths.some((p: string) => pathname.startsWith(p))) {
        return next();
      }
    }

    const signature = event.request.headers.get(this.signatureHeader);
    const timestamp = event.request.headers.get(this.timestampHeader);

    if (!signature || !timestamp) {
      return new Response(
        JSON.stringify({ message: 'Missing request signature' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Check timestamp to prevent replay attacks
    const requestTime = parseInt(timestamp, 10);
    const now = Math.floor(Date.now() / 1000);
    if (isNaN(requestTime) || Math.abs(now - requestTime) > this.tolerance) {
      return new Response(
        JSON.stringify({ message: 'Request signature expired' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    }

    // Read body (clone request so downstream can still read it)
    const clone = event.request.clone();
    const body = await clone.text();

    // Compute expected signature: HMAC-SHA256(secret, timestamp.method.path.body)
    const { createHmac } = await import('node:crypto');
    const method = event.request.method.toUpperCase();
    const path = event.url.pathname + event.url.search;
    const payload = `${timestamp}.${method}.${path}.${body}`;
    const expected = createHmac('sha256', this.secret).update(payload).digest('hex');

    // Timing-safe comparison
    if (signature.length !== expected.length || !this.timingSafeCompare(signature, expected)) {
      return new Response(
        JSON.stringify({ message: 'Invalid request signature' }),
        { status: 401, headers: { 'Content-Type': 'application/json' } }
      );
    }

    return next();
  }

  private timingSafeCompare(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    const encoder = new TextEncoder();
    const bufA = encoder.encode(a);
    const bufB = encoder.encode(b);
    let result = 0;
    for (let i = 0; i < bufA.length; i++) {
      result |= bufA[i] ^ bufB[i];
    }
    return result === 0;
  }

  /**
   * Helper to generate a signature on the client side.
   * Can be used in Node.js clients or exported for documentation.
   */
  static sign(
    secret: string,
    method: string,
    path: string,
    body: string,
    timestamp?: number
  ): { signature: string; timestamp: number } {
    const ts = timestamp ?? Math.floor(Date.now() / 1000);
    const payload = `${ts}.${method.toUpperCase()}.${path}.${body}`;
    const signature = createHmac('sha256', secret).update(payload).digest('hex');
    return { signature, timestamp: ts };
  }
}

/**
 * Throttle Middleware — stricter per-route rate limiting
 *
 * Unlike the global RateLimitMiddleware, this is designed for specific
 * sensitive routes (login, register, password reset) with lower thresholds.
 */
export interface ThrottleOptions {
  /** Max attempts before blocking (default: 5) */
  maxAttempts?: number;
  /** Decay period in minutes (default: 1) */
  decayMinutes?: number;
  /** Override the identity used for throttling. Defaults to client IP + path. */
  keyGenerator?: (ctx: MiddlewareContext) => string | Promise<string>;
  /** Use Svelar cache for shared throttles across app instances. Defaults to in-memory. */
  store?: 'memory' | 'cache';
  /** Cache store name when store is "cache". Defaults to the configured default cache store. */
  cacheStore?: string;
  /** Prefix for throttle keys. */
  prefix?: string;
  /** Count every request, not only 4xx responses. Use it when success must stay indistinguishable (password reset, OTP). */
  countAll?: boolean;
  /** Whether to trust X-Forwarded-For from a known proxy. Defaults to the createSvelarApp() setting, or false. */
  trustedProxy?: TrustedProxy;
}

export class ThrottleMiddleware extends Middleware {
  private attempts = new Map<string, { count: number; blockedUntil: number; resetAt: number }>();
  private countAll: boolean;
  private maxAttempts: number;
  private decayMinutes: number;
  private keyGenerator: (ctx: MiddlewareContext) => string | Promise<string>;
  private store: 'memory' | 'cache';
  private cacheStore?: string;
  private prefix: string;
  private trustedProxy?: TrustedProxy;

  constructor(options: ThrottleOptions = {}) {
    super();
    this.maxAttempts = options.maxAttempts ?? 5;
    this.countAll = options.countAll ?? false;
    this.decayMinutes = options.decayMinutes ?? 1;
    this.keyGenerator = options.keyGenerator ?? ((ctx) => this.defaultKey(ctx));
    this.store = options.store ?? 'memory';
    this.cacheStore = options.cacheStore;
    this.prefix = options.prefix ?? 'throttle';
    this.trustedProxy = options.trustedProxy;
  }

  async handle(ctx: MiddlewareContext, next: NextFunction): Promise<Response | void> {
    const block = await this.check(ctx);
    if (block.blocked) {
      return this.blockedResponse(block.retryAfter);
    }

    const response = await next();

    if (this.countAll || this.isFailure(response)) {
      await this.hit(ctx);
    }

    return response;
  }

  async check(ctx: MiddlewareContext): Promise<{ blocked: boolean; retryAfter: number }> {
    if (this.store === 'cache') {
      return this.checkCacheStore(await this.keyGenerator(ctx));
    }

    const now = Date.now();
    const key = await this.keyGenerator(ctx);
    const entry = await this.getEntry(key);

    if (entry) {
      if (now < entry.blockedUntil) {
        return { blocked: true, retryAfter: Math.ceil((entry.blockedUntil - now) / 1000) };
      }

      if (entry.count >= this.maxAttempts) {
        entry.blockedUntil = now + this.decayMinutes * 60_000;
        entry.count = 0;
        await this.putEntry(key, entry);
        return { blocked: true, retryAfter: this.decayMinutes * 60 };
      }
    }

    return { blocked: false, retryAfter: 0 };
  }

  async hit(ctx: MiddlewareContext): Promise<void> {
    if (this.store === 'cache') {
      await this.hitCacheStore(await this.keyGenerator(ctx));
      return;
    }

    const now = Date.now();
    const key = await this.keyGenerator(ctx);
    const current = (await this.getEntry(key)) ?? { count: 0, blockedUntil: 0, resetAt: now + this.decayMinutes * 60_000 };
    current.count++;
    current.resetAt = current.resetAt || now + this.decayMinutes * 60_000;
    await this.putEntry(key, current);

    // Clean up old entries periodically
    if (this.store === 'memory' && this.attempts.size > 10000) {
      for (const [k, v] of this.attempts) {
        if (now > v.blockedUntil + this.decayMinutes * 60_000 * 2) {
          this.attempts.delete(k);
        }
      }
    }
  }

  async clear(ctx: MiddlewareContext): Promise<void> {
    const key = await this.keyGenerator(ctx);
    if (this.store === 'cache') {
      const store = Cache.store(this.cacheStore);
      await Promise.all([
        store.forget(this.cacheKey(key, 'attempts')),
        store.forget(this.cacheKey(key, 'blocked')),
      ]);
      return;
    }

    await this.forgetEntry(key);
  }

  private blockedResponse(retryAfter: number): Response {
    return new Response(
      JSON.stringify({
        message: 'Too many attempts. Please try again later.',
        retry_after: retryAfter,
      }),
      {
        status: 429,
        headers: {
          'Content-Type': 'application/json',
          'Retry-After': String(retryAfter),
        },
      }
    );
  }

  private isFailure(response: any): boolean {
    const status = response instanceof Response ? response.status : response?.status;
    return typeof status === 'number' && status >= 400 && status < 500;
  }

  private async defaultKey(ctx: MiddlewareContext): Promise<string> {
    const ip = await resolveClientIp(ctx, this.trustedProxy);
    // Every spelling of one route shares a counter: static route IDs also cover rerouted locales.
    const routeId = ctx.event.route?.id;
    const path = typeof routeId === 'string' && !routeId.includes('[') ? routeId : routedPathname(ctx.event).replace(/(.)\/+$/, '$1');
    return `${ip}:${path}`;
  }

  private cacheKey(key: string, part = 'entry'): string {
    return `${this.prefix}:${part}:${key}`;
  }

  private async checkCacheStore(key: string): Promise<{ blocked: boolean; retryAfter: number }> {
    const now = Date.now();
    const store = Cache.store(this.cacheStore);
    const blockedUntil = await store.get<number>(this.cacheKey(key, 'blocked'));

    if (blockedUntil && now < blockedUntil) {
      return { blocked: true, retryAfter: Math.ceil((blockedUntil - now) / 1000) };
    }

    if (blockedUntil) {
      await store.forget(this.cacheKey(key, 'blocked'));
    }

    const count = await store.get<number>(this.cacheKey(key, 'attempts'));
    if ((count ?? 0) >= this.maxAttempts) {
      const blockedUntil = now + this.decayMinutes * 60_000;
      await Promise.all([
        store.put(this.cacheKey(key, 'blocked'), blockedUntil, this.decayMinutes * 60),
        store.forget(this.cacheKey(key, 'attempts')),
      ]);
      return { blocked: true, retryAfter: this.decayMinutes * 60 };
    }

    return { blocked: false, retryAfter: 0 };
  }

  private async hitCacheStore(key: string): Promise<void> {
    const now = Date.now();
    const store = Cache.store(this.cacheStore);
    const ttl = this.decayMinutes * 60;
    const result = await store.incrementWithTtl(this.cacheKey(key, 'attempts'), ttl, 1);

    if (result.value >= this.maxAttempts) {
      await Promise.all([
        store.put(this.cacheKey(key, 'blocked'), now + this.decayMinutes * 60_000, ttl),
        store.forget(this.cacheKey(key, 'attempts')),
      ]);
    }
  }

  private async getEntry(key: string): Promise<{ count: number; blockedUntil: number; resetAt: number } | undefined> {
    const now = Date.now();
    let entry: { count: number; blockedUntil: number; resetAt: number } | undefined;

    if (this.store === 'cache') {
      entry = (await Cache.store(this.cacheStore).get<{ count: number; blockedUntil: number; resetAt: number }>(this.cacheKey(key))) ?? undefined;
    } else {
      entry = this.attempts.get(key);
    }

    if (entry && now >= entry.resetAt && now >= entry.blockedUntil) {
      await this.forgetEntry(key);
      return undefined;
    }

    return entry;
  }

  private async putEntry(key: string, entry: { count: number; blockedUntil: number; resetAt: number }): Promise<void> {
    if (this.store === 'cache') {
      const ttl = Math.max(
        1,
        Math.ceil((Math.max(entry.blockedUntil, entry.resetAt) - Date.now()) / 1000),
      );
      await Cache.store(this.cacheStore).put(this.cacheKey(key), entry, ttl);
      return;
    }

    this.attempts.set(key, entry);
  }

  private async forgetEntry(key: string): Promise<void> {
    if (this.store === 'cache') {
      await Cache.store(this.cacheStore).forget(this.cacheKey(key));
      return;
    }

    this.attempts.delete(key);
  }
}
