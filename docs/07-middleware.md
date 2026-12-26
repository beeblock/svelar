# Middleware

Learn how to create and use middleware to intercept and process requests.

## What is Middleware?

Middleware is a function that runs before your route handlers. It can inspect/modify requests, validate data, check authentication, log requests, rate limit, and more.

## Creating Middleware

```bash
npx svelar make:middleware CheckAdmin
```

This creates `src/lib/middleware/CheckAdmin.ts`:

```typescript
import { Middleware, type MiddlewareContext, type NextFunction } from '@beeblock/svelar/middleware';

export class CheckAdminMiddleware extends Middleware {
  async handle(ctx: MiddlewareContext, next: NextFunction): Promise<Response | void> {
    // Check if user is admin
    if (!ctx.event.locals.user?.isAdmin) {
      return new Response(JSON.stringify({ message: 'Forbidden' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Call next middleware/handler
    return next();
  }
}
```

## Middleware Structure

Every middleware extends the `Middleware` class and implements a `handle()` method:

```typescript
import { Middleware, type MiddlewareContext, type NextFunction } from '@beeblock/svelar/middleware';

export class MyMiddleware extends Middleware {
  async handle(ctx: MiddlewareContext, next: NextFunction): Promise<Response | void> {
    // Before: Inspect/modify request
    console.log('Request:', ctx.event.request.url);

    // Call next middleware/handler
    const response = await next();

    // After: Inspect/modify response
    console.log('Response status:', response?.status);

    return response;
  }
}
```

### MiddlewareContext

The context object provides access to the request:

```typescript
ctx.event              // SvelteKit RequestEvent
ctx.event.request      // Fetch API Request
ctx.event.params       // URL parameters
ctx.event.locals       // Shared locals object
ctx.event.cookies      // Cookie functions
ctx.event.url          // URL object
ctx.event.getClientAddress() // Client IP
```

## Quick Setup with createSvelarApp

The simplest way to set up the middleware pipeline is `createSvelarApp`. It auto-wires origin validation, rate limiting, CSRF, sessions, auth, error handling, and optionally i18n — all with sensible defaults:

```typescript
// src/hooks.server.ts
import { createSvelarApp } from '@beeblock/svelar/hooks';
import { paraglideMiddleware } from '$lib/paraglide/server';
import { getTextDirection } from '$lib/paraglide/runtime';
import { auth } from './app.js';

export const { handle, handleError } = createSvelarApp({
  auth,
  i18n: { paraglideMiddleware, getTextDirection },
});
```

You can customize every default:

```typescript
export const { handle, handleError } = createSvelarApp({
  auth,
  secret: process.env.APP_KEY,
  sessionStore: new DatabaseSessionStore(),  // requires the sessions migration
  sessionLifetime: 60 * 60 * 24 * 7, // 7 days
  rateLimit: 200,
  rateLimitWindow: 120_000,           // 2 minutes
  rateLimitStore: 'cache',             // use Redis via Cache for multi-instance production apps
  rateLimitCacheStore: 'redis',
  csrfPaths: ['/api/'],
  csrfExcludePaths: ['/api/webhooks/incoming/'],
  csrfExcludeExactPaths: ['/api/internal/broadcast'],
  authThrottleAttempts: 10,
  authThrottleDecay: 5,
  authThrottleStore: 'cache',          // defaults to rateLimitStore
  authThrottleCacheStore: 'redis',
  debug: true,
  i18n: { paraglideMiddleware, getTextDirection },
});
```

## Global Middleware (Manual Setup)

For full control, use `createSvelarHooks` to compose the pipeline manually:

```typescript
import { createSvelarHooks } from '@beeblock/svelar/hooks';
import { SessionMiddleware, DatabaseSessionStore } from '@beeblock/svelar/session';
import { AuthenticateMiddleware } from '@beeblock/svelar/auth';
import { RateLimitMiddleware, LoggingMiddleware, CorsMiddleware } from '@beeblock/svelar/middleware';
import { auth } from './app.js';

const sessionStore = new DatabaseSessionStore();  // requires the sessions migration

export const handle = createSvelarHooks({
  middleware: [
    // 1. CORS (allow cross-origin requests)
    new CorsMiddleware({
      origin: process.env.CORS_ORIGIN || '*',
      allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
      allowHeaders: ['Content-Type', 'Authorization'],
    }),

    // 2. Logging (log all requests)
    new LoggingMiddleware(),

    // 3. Session (read/write session cookies)
    new SessionMiddleware({
      store: sessionStore,
      secret: process.env.APP_KEY!,
      lifetime: 60 * 60 * 24,
    }),

    // 4. Auth (resolve authenticated user)
    new AuthenticateMiddleware(auth),

    // 5. Rate limiting (100 requests per minute per IP)
    new RateLimitMiddleware({ maxRequests: 100, windowMs: 60_000 }),
  ],
  onError: (error, event) => {
    console.error('[Svelar Error]', error);
  },
});
```

Middleware runs in order before reaching your route handler.

## Built-in Middleware

### SessionMiddleware

Manages session data via signed cookies:

```typescript
new SessionMiddleware({
  store: new DatabaseSessionStore(),  // or MemorySessionStore for dev
  secret: 'your-secret-key',
  lifetime: 60 * 60 * 24,           // 24 hours
  name: 'svelar_session',           // Cookie name
})
```

After this middleware, `event.locals.session` is available to get/set session data.

### AuthenticateMiddleware

Resolves authenticated user from session, JWT, or API token:

```typescript
import { AuthenticateMiddleware } from '@beeblock/svelar/auth';
import { auth } from './app.js';

new AuthenticateMiddleware(auth)
```

Sets `event.locals.user` to the User model (or null if not authenticated).

### RateLimitMiddleware

Rate limit requests by IP address:

```typescript
new RateLimitMiddleware({
  maxRequests: 100,     // Max requests
  windowMs: 60_000,     // Time window in milliseconds (1 minute)
  store: 'cache',        // optional: 'memory' (default) or 'cache'
  cacheStore: 'redis',   // optional: Cache store name when using store: 'cache'
  trustedProxy: ['10.0.0.10'], // optional: defaults to the createSvelarApp() setting
  keyGenerator: (ctx) => ctx.event.getClientAddress(), // Custom key
  handler: (ctx, retryAfter) => {
    return new Response('Too many requests', {
      status: 429,
      headers: { 'Retry-After': String(retryAfter) },
    });
  },
})
```

The default in-memory store is suitable for local development and single-process apps. For production apps running multiple Node instances, configure the Redis cache store and use `rateLimitStore: 'cache'` in `createSvelarApp()` or `store: 'cache'` on `RateLimitMiddleware`. Cache-backed limits use `Cache.incrementWithTtl()` so Redis counters are incremented atomically and keep a stable window TTL. `X-Forwarded-For` is ignored unless `trustedProxy` is explicitly enabled.

Trusted address lists are applied to the whole forwarding chain, right to left, stopping at the first untrusted address. This prevents a client from prepending a forged leftmost address through an otherwise trusted edge. For a bounded topology use `trustedProxy: { addresses: ['10.0.0.10', '10.0.0.20'], maxHops: 2 }`. Lists accept explicit IPs, not CIDRs/hostnames; an async callback can implement a validated network policy. Malformed or oversized headers fall back to the transport peer. `trustedProxy: true` trusts every hop and is appropriate only behind an exclusively controlled edge that sanitizes headers and cannot be bypassed; prefer an explicit list. Configure adapter-node's client-address forwarding settings consistently so the transport peer itself is not client-controlled.

### ThrottleMiddleware

Throttle sensitive routes by IP address and path. Unlike the global rate limiter, throttling only increments when the downstream response is a 4xx failure:

```typescript
new ThrottleMiddleware({
  maxAttempts: 5,
  decayMinutes: 1,
  store: 'cache',       // optional: 'memory' (default) or 'cache'
  cacheStore: 'redis',
  trustedProxy: ['10.0.0.10'],
})
```

Use `authThrottleStore: 'cache'` in `createSvelarApp()` for shared named auth throttles across production app instances. Scaffolded auth pages and API auth routes also read `RATE_LIMIT_STORE=cache` and `RATE_LIMIT_CACHE_STORE=redis`, so browser form submissions and API requests share production-safe throttling. Cache-backed throttles use atomic increments for failed attempts.

Set `countAll: true` on endpoints that answer the same way whether or not they did anything, such as password recovery and OTP delivery. Without it, their 200 responses are never counted.

The default key ignores how the URL was written: `/login`, `/l%6Fgin` and a rerouted `/pt/login` share one counter.

### Comparing Paths

`event.url.pathname` keeps percent-escapes, while SvelteKit decodes them to choose a route. In custom middleware, compare `routedPathname(event)`:

```typescript
import { routedPathname } from '@beeblock/svelar/middleware';

if (routedPathname(event).startsWith('/api/partner/')) { /* ... */ }
```

### Return Values

A middleware must return `next()` or a `Response`. If it does neither, the request fails with a 500 and the route does not run. If it calls `next()` and forgets to return the result, the response is still used and the route runs once.

### LoggingMiddleware

Log all requests and responses:

```typescript
new LoggingMiddleware({
  level: 'info', // 'debug', 'info', 'warn', 'error'
  format: '[{method}] {path} -> {status}',
})
```

### CorsMiddleware

Enable Cross-Origin Resource Sharing:

```typescript
new CorsMiddleware({
  origin: '*',                                // or ['https://example.com']
  credentials: true,                         // Allow credentials
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
  exposeHeaders: ['X-Total-Count'],         // Expose custom headers
  maxAge: 600,                               // Preflight cache (seconds)
})
```

#### Production CORS Configuration

> **Production**: when `credentials: true` is used with `origin: '*'`, Svelar echoes the incoming request origin because browsers reject credentialed `*` responses. Always specify explicit allowed origins in production.

```typescript
// Production — explicit allowed origins
new CorsMiddleware({
  origin: [
    'https://myapp.com',
    'https://admin.myapp.com',
  ],
  credentials: true,
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization', 'X-CSRF-Token'],
  maxAge: 86400, // Cache preflight for 24 hours
})

// Or use environment variable
new CorsMiddleware({
  origin: process.env.CORS_ORIGIN?.split(',') || ['https://myapp.com'],
  credentials: true,
  allowMethods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowHeaders: ['Content-Type', 'Authorization'],
})
```

#### Preflight Requests

Browsers send an `OPTIONS` preflight request before any "non-simple" request (e.g., `POST` with JSON body, custom headers). CorsMiddleware handles preflight automatically — it responds to `OPTIONS` with the configured CORS headers and a `204 No Content` status. No route handler is needed.

#### CORS Options Reference

| Option | Type | Default | Description |
|--------|------|---------|-------------|
| `origin` | `string \| string[]` | `'*'` | Allowed origins |
| `credentials` | `boolean` | `false` | Allow cookies/auth headers |
| `allowMethods` | `string[]` | `['GET','POST','PUT','DELETE','OPTIONS']` | Allowed HTTP methods |
| `allowHeaders` | `string[]` | `['Content-Type','Authorization']` | Allowed request headers |
| `exposeHeaders` | `string[]` | `[]` | Headers the browser can read |
| `maxAge` | `number` | `600` | Preflight cache duration (seconds) |

### OriginMiddleware

Blocks cross-origin mutation requests (POST, PUT, PATCH, DELETE) that don't come from the same origin. This provides an extra layer of protection beyond CSRF tokens:

```typescript
import { OriginMiddleware } from '@beeblock/svelar/middleware';
```

How it works:
- **GET/HEAD/OPTIONS** requests pass through unconditionally
- **POST/PUT/PATCH/DELETE** requests must have an `Origin` or `Referer` header matching the app's host
- Only a `Bearer` credential successfully verified by `AuthenticateMiddleware` is exempt. A forged header does not exempt a cookie-authenticated request. In custom stacks, run authentication before origin/CSRF middleware; `createSvelarApp` does this automatically.
- `createSvelarApp` enables OriginMiddleware automatically — no extra configuration needed

This is different from CORS (which controls what *other* sites can access) — OriginMiddleware controls what origins can *mutate* your data.

### SignatureMiddleware

Verify HMAC-signed API requests to prevent tampering and replay attacks. See [API Request Signatures](./06-authentication.md#api-request-signatures) for full documentation.

```typescript
import { SignatureMiddleware } from '@beeblock/svelar/middleware';

new SignatureMiddleware({
  secret: process.env.API_SIGNING_SECRET!,
  tolerance: 300,                    // 5 minute window
  onlyPaths: ['/api/partner/'],      // Only enforce on specific routes
})
```

### CsrfMiddleware

Protect against CSRF attacks:

```typescript
import { CsrfMiddleware } from '@beeblock/svelar/middleware';

new CsrfMiddleware({
  tokenLength: 32, // random bytes before hex encoding (64-character token)
  headerName: 'X-CSRF-Token',
  cookieName: 'csrf_token',
  excludePaths: ['/api/webhooks/incoming/'],
  excludeExactPaths: ['/api/internal/broadcast'],
})
```

## Custom Middleware Example

CSRF prefix options match path-segment boundaries, not similarly named routes. Use `excludeExactPaths` (or `csrfExcludeExactPaths` in `createSvelarApp`) for a single independently authenticated endpoint. The default internal exception is exactly `/api/internal/broadcast`; sibling routes, lookalikes and children remain protected. Do not exempt all `/api/internal/` or `/api/webhooks/`. Excluded handlers still need their own server/provider credential verification, and Origin validation remains enabled.

`createSvelarApp` leaves `/api/webhooks/incoming/` outside Svelar credential resolution through `authExcludePaths`. These routes must authenticate raw provider requests themselves with signatures before persistence. A provider's own `Authorization: Bearer ...` header is not a Svelar token; it remains available to the signature adapter but never establishes a session user or verified Bearer identity. Configure additional independently signed paths explicitly when needed. Authentication exclusions do not disable Origin validation or authorize ordinary CRUD endpoints; configure CSRF exclusions separately and only for independently authenticated machine endpoints.

Here's a custom auth middleware from a scaffolded project:

```typescript
// src/lib/middleware/AuthMiddleware.ts
import { Middleware, type MiddlewareContext, type NextFunction } from '@beeblock/svelar/middleware';

export class AuthMiddleware extends Middleware {
  async handle(ctx: MiddlewareContext, next: NextFunction): Promise<Response | void> {
    const token = ctx.event.request.headers.get('authorization')?.replace('Bearer ', '');

    if (!token) {
      return new Response(JSON.stringify({ message: 'Unauthorized' }), {
        status: 401,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    // Verify token and load user
    // const user = await User.where('api_token', token).first();
    // if (!user) return new Response(...);
    // ctx.event.locals.user = user;

    return next();
  }
}
```

## Controller-Level Middleware

Apply middleware to specific controller methods:

```typescript
import { Controller } from '@beeblock/svelar/routing';
import { RequireAuthMiddleware } from '@beeblock/svelar/auth';

export class PostController extends Controller {
  constructor() {
    super();

    // Require auth for these methods only
    this.middleware('auth').only(['store', 'update', 'destroy']);

    // Or exclude methods
    this.middleware('auth').except(['index', 'show']);
  }

  async index(event: any) {
    // No auth required
    return this.json({ message: 'Public endpoint' });
  }

  async store(event: any) {
    // Auth required
    const user = event.locals.user;
    return this.created({ message: 'Created' });
  }
}
```

## Middleware Order

Middleware runs in the order you register them:

```typescript
export const handle = createSvelarHooks({
  middleware: [
    // 1. CORS runs first
    new CorsMiddleware(),

    // 2. Session runs second
    new SessionMiddleware({ store, secret, lifetime }),

    // 3. Auth runs third (can access session)
    new AuthenticateMiddleware(auth),

    // 4. Rate limit runs last
    new RateLimitMiddleware(),
  ],
});

// Request flow:
// CORS → Session → Auth → RateLimit → Route Handler
// Response flow:
// Route Handler → RateLimit → Auth → Session → CORS
```

## Modifying Request/Response

Middleware can modify both request and response:

```typescript
export class LoggingMiddleware extends Middleware {
  async handle(ctx: MiddlewareContext, next: NextFunction): Promise<Response | void> {
    const start = Date.now();
    const path = ctx.event.url.pathname;
    const method = ctx.event.request.method;

    // Call next middleware/handler
    const response = await next();

    const duration = Date.now() - start;
    const status = response?.status || 200;

    console.log(`[${method}] ${path} -> ${status} (${duration}ms)`);

    return response;
  }
}
```

## Error Handling Middleware

Catch errors from downstream middleware and handlers:

```typescript
export class ErrorHandlingMiddleware extends Middleware {
  async handle(ctx: MiddlewareContext, next: NextFunction): Promise<Response | void> {
    try {
      return await next();
    } catch (error: any) {
      console.error('Error:', error);

      return new Response(JSON.stringify({
        message: 'Internal Server Error',
        error: error.message,
      }), {
        status: 500,
        headers: { 'Content-Type': 'application/json' },
      });
    }
  }
}
```

## Conditional Middleware

Run middleware conditionally based on route or method:

```typescript
export class AdminOnlyMiddleware extends Middleware {
  async handle(ctx: MiddlewareContext, next: NextFunction): Promise<Response | void> {
    const isAdminRoute = ctx.event.url.pathname.startsWith('/admin');
    if (!isAdminRoute) {
      return next();
    }

    // Only check admin for /admin routes
    const user = ctx.event.locals.user;
    if (!user?.isAdmin) {
      return new Response(JSON.stringify({ message: 'Forbidden' }), {
        status: 403,
        headers: { 'Content-Type': 'application/json' },
      });
    }

    return next();
  }
}
```

## Complete Middleware Pipeline Example

Here's the complete setup from a scaffolded Svelar project using `createSvelarApp`:

```typescript
// src/hooks.server.ts
import { createSvelarApp } from '@beeblock/svelar/hooks';
import { paraglideMiddleware } from '$lib/paraglide/server';
import { getTextDirection } from '$lib/paraglide/runtime';
import { auth } from './app.js';

export const { handle, handleError } = createSvelarApp({
  auth,
  secret: process.env.APP_KEY!,
  i18n: { paraglideMiddleware, getTextDirection },
});
```

This single call sets up: origin validation, rate limiting (100 req/min), CSRF protection on `/api/*`, sessions (24h lifetime), auth resolution, auth throttling (5 attempts/min on login), error handling, and i18n locale detection from URLs.

## Best Practices

1. **Keep middleware focused** - Each middleware should do one thing
2. **Order matters** - Dependencies go first (e.g., session before auth)
3. **Use controller middleware for authorization** - Apply auth checks at controller level
4. **Handle errors gracefully** - Return appropriate HTTP status codes
5. **Avoid middleware for everything** - Use services/actions for business logic
6. **Document your middleware** - Explain what each does and why it's there
7. **Test middleware** - Unit test middleware independently

## Next Steps

- Learn [Authentication](./06-authentication.md) to protect routes
- Explore [Services & Actions](./08-services-actions-repositories.md) for business logic
- Check [Controllers & Routing](./04-controllers-routing.md) to handle requests

---

**Svelar Middleware Guide** © 2026
