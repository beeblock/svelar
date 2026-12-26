# Broadcasting

Real-time event broadcasting with public, private, and presence channels. Soketi (a self-hosted Pusher-compatible WebSocket server) is the default driver and ships in the Docker Compose setup out of the box.

### Quick Start

```bash
# 1. Scaffold everything: routes, config, client initialization
npx svelar make:broadcasting

# 2. Start Soketi (included in docker-compose)
docker compose up -d soketi
```

The `make:broadcasting` command creates:

- `src/routes/api/broadcasting/auth/+server.ts` — Pusher/Soketi channel auth endpoint
- `src/routes/api/broadcasting/[channel]/+server.ts` — SSE streaming endpoint (fallback driver)
- `src/lib/broadcasting.ts` — Client-side initialization (import in your layout)
- `config/broadcasting.ts` — Server-side config (Soketi enabled by default)

Flags: `--sse` (SSE routes only), `--pusher` (Pusher/Soketi routes only), `--force` (overwrite).

### Server-Side Configuration

The generated `config/broadcasting.ts` uses Soketi by default:

```typescript
import { env } from '@beeblock/svelar/config';

export default {
  default: env('BROADCAST_DRIVER', 'pusher'),
  drivers: {
    pusher: {
      driver: 'pusher',
      key: env('PUSHER_KEY', 'svelar-key'),
      secret: env('PUSHER_SECRET', 'svelar-secret'),
      appId: env('PUSHER_APP_ID', 'svelar-app'),
      host: env('PUSHER_HOST', 'localhost'),   // 'soketi' in Docker
      port: env<number>('PUSHER_PORT', 6001),
      useTLS: false,
    },
    sse: { driver: 'sse' },
    log: { driver: 'log' },
  },
};
```

Load it in `src/app.ts`:

```typescript
import { Broadcast } from '@beeblock/svelar/broadcasting';
import broadcastingConfig from '../config/broadcasting.js';

Broadcast.configure(broadcastingConfig);
```

The configured `default` driver must exist in `drivers`. Pusher/Soketi drivers must include `key`, `secret`, and `appId`; missing driver config fails during `Broadcast.configure()` instead of falling back to SSE.

In Docker Compose the app gets `PUSHER_HOST=soketi` automatically, so Soketi works without any `.env` changes.

### Distributed SSE

Streams use stable event IDs, heartbeat comments and bounded buffers. `Broadcast.subscribe(channel, userId, userInfo, { lastEventId, signal })` accepts the request's `Last-Event-ID` and abort signal; generated endpoints forward both. Reconnection replay preserves target-user filtering and never uses synthetic presence/connected events to replace the resume cursor.

Redis backplanes atomically append to a per-channel Redis Stream before pub/sub publication. Retention defaults to 1,000 events and one hour; configure `historyLimit` (up to 10,000) and `historyTtlSeconds` (up to one day). Replays larger than the connection buffer, expired cursors and unknown cursors emit `reset`: refetch authoritative state. This bounded history is not an event store or a guarantee against Redis data loss. Local memory replay is process-local and is lost on restart/pruning. The Redis implementation uses the official [XADD](https://redis.io/docs/latest/commands/xadd/) and [XRANGE](https://redis.io/docs/latest/commands/xrange/) contracts.

Streams default to a 15-second heartbeat and a five-minute reconnect to reauthorize. Configure `heartbeatSeconds`, `maxDurationSeconds`, `maxBufferedEvents` and `retryMilliseconds` per subscription. Slow clients are disconnected rather than growing an unbounded queue; event frames reject newline injection and payloads above 1 MiB. Authorize private/presence subscriptions on every connection, including resume. Replays and a cached client permission snapshot are not authorization credentials.

Call `await Broadcast.ready()` before declaring a replica ready and `await Broadcast.drain()` before termination. Drain closes SSE clients and refuses new subscriptions with 503/Retry-After until reconfiguration. `Broadcast.metrics()` reports process subscriber/channel counts, replay/reset/backpressure counts and drain state. Presence membership is local to each web process, not a distributed online-user directory.

The SSE driver is zero-dependency by default and delivers events to subscribers in the current web process. For multi-process deployments where workers, schedulers, or another web replica must publish to connected SSE clients, configure a backplane:

```typescript
Broadcast.configure({
  default: 'sse',
  drivers: {
    sse: {
      driver: 'sse',
      backplane: {
        driver: 'redis',
        url: process.env.REDIS_URL,
        channel: 'my-app:broadcasting:sse',
      },
    },
  },
});
```

Redis is optional; install/configure `ioredis` only when using the Redis backplane. Tests can inject an in-memory or fake backplane:

```typescript
import { Broadcast, MemoryBroadcastBackplane } from '@beeblock/svelar/broadcasting';

Broadcast.useBackplane(new MemoryBroadcastBackplane());
```

If you use Soketi/Pusher as the default driver, events already go through the external WebSocket server and do not need the SSE backplane.

### Durable Background Operations

Use `BackgroundOperation` from `@beeblock/svelar/operations` for a long-running workflow with persisted progress and a result visible to its originating user. Run the `background_operations` migration and register identical handlers in web, worker and scheduler bootstrap. New scaffolds register `BackgroundOperationSweep`; existing apps must add it to their scheduler.

```typescript
import { BackgroundOperation } from '@beeblock/svelar/operations';

BackgroundOperation.register('reports.export', {
  maxAttempts: 3,
  handle: async ({ payload, signal, report, isCancelled }) => {
    const input = exportContract.parse(payload);
    for (const [index, batch] of input.batches.entries()) {
      if (await isCancelled()) return null;
      await exportAction.run(batch, { signal });
      await report(index + 1);
    }
    return { downloadUrl: authorizedDownloadPath };
  },
  notify: async (operation) => ({
    recipient: await userQuery.findNotifiable(operation.actorId),
    notification: new ExportSettledNotification(operation),
  }),
});

// Inside an authorized action, with trusted tenant/actor context:
const operation = await BackgroundOperation.dispatch('reports.export', dto, {
  label: 'Export report', total: dto.batches.length, returnUrl: '/reports', queue: 'exports',
});
const page = await BackgroundOperation.list({ limit: 20 });
await BackgroundOperation.cancel(operation.id);
```

Public `find`, `list` and `cancel` are scoped by both tenant and actor context. They never expose the stored input payload or context, and cursor pagination includes timestamp plus ID so tied creation times are not skipped. A global operation has a null tenant namespace, not access to every tenant. Resource policies and functional capability guards still belong on the controller/FormRequest that dispatches or inspects work. `process`/`sweep` are infrastructure APIs, never unguarded browser endpoints.

Queue dispatch is a post-commit wake-up; a broker outage cannot lose the durable operation or hold its creation response. A sync queue leaves execution to the scheduler sweep. Workers claim renewable leases, recover interrupted attempts and restore the original tenant/actor/correlation context. Progress cannot decrease or exceed a fixed total. Retries are bounded; errors are redacted. Handlers are at-least-once and must make external side effects idempotent.

Cancellation is cooperative, not forced process termination. Check `signal` or `isCancelled()` inside bounded work units. A cancelled operation cannot settle as success. Completion notifications use Svelar `Notifier` with a durable pending flag; a delivery failure is retried without rerunning the completed handler. Notification delivery is also at-least-once. Retain only safe results, use authorized application download routes and apply a retention policy to the operation table.

Changes broadcast `operation.changed` to `BackgroundOperation.channel(operation)`. Register an authorization callback for the resulting private channel using authenticated ownership and trusted tenant context. A channel hash is not authorization. Realtime is a signal to update/refetch persisted state, not the only copy of progress/result. `returnUrl` must be a safe local path; external URLs and encoded protocol-relative redirects are rejected.

New apps include a personal operations tray in the root layout and thin `OperationsController` routes: `GET /api/operations`, `GET /api/operations/[id]`, and `POST /api/operations/[id]/cancel`. Responses use `{ data, meta }` with `private, no-store` caching. Reads and cancellation require an authenticated human and consistent actor/tenant context; another user's operation returns 404. Cancellation also validates Origin and CSRF, even if a browser submits a Bearer header. These endpoints cannot dispatch jobs or execute sweeps.

The list metadata includes `BackgroundOperation.currentChannel()`, the private channel for the current actor and tenant. Authorize that exact channel against trusted context in your application. The generated tray uses SSE as a refetch signal, with bounded polling as fallback. Its polling sends `X-Svelar-Session-Activity: false`, so an idle tab does not extend authentication. Return links lead to the application's originating screen; the tray does not expose stored inputs or replace that screen's policies.

### Client-Side Setup

The generated `src/lib/broadcasting.ts` initializes the Pusher connection:

```typescript
import { usePusher } from '@beeblock/svelar/broadcasting/client';

export const echo = usePusher({
  key: import.meta.env.VITE_PUSHER_KEY ?? 'svelar-key',
  wsHost: import.meta.env.VITE_PUSHER_HOST ?? 'localhost',
  wsPort: Number(import.meta.env.VITE_PUSHER_PORT ?? 6001),
  forceTLS: false,
  authEndpoint: '/api/broadcasting/auth',
});

export { useChannel, usePresenceChannel, leaveChannel } from '@beeblock/svelar/broadcasting/client';
```

Import it in your root layout:

```svelte
<!-- src/routes/+layout.svelte -->
<script>
  import '$lib/broadcasting';
</script>
```

### Subscribing to Channels (Client-Side)

Svelar provides reactive helpers that wrap pusher-js with a clean, chainable API:

```svelte
<script>
  import { useChannel, usePresenceChannel } from '$lib/broadcasting';

  // Private channel
  const orders = useChannel('private-orders.123');
  orders.listen('OrderShipped', (data) => {
    console.log('Shipped:', data);
  });

  // Presence channel with member tracking
  let members = $state([]);

  const chat = usePresenceChannel('presence-chat.5');
  chat
    .here((m) => { members = m; })
    .joining((m) => { members = [...members, m]; })
    .leaving((m) => { members = members.filter(x => x.id !== m.id); })
    .listen('new-message', (data) => {
      console.log(data.text);
    });

  // Whisper (client events) — e.g. typing indicators
  function onTyping() {
    chat.whisper('typing', { name: 'Alice' });
  }
</script>

<p>Online: {members.length}</p>
```

Clean up when the component unmounts:

```svelte
<script>
  import { onDestroy } from 'svelte';
  import { useChannel, leaveChannel } from '$lib/broadcasting';

  const channel = useChannel('private-orders.123');
  channel.listen('OrderShipped', handleShipped);

  onDestroy(() => leaveChannel('private-orders.123'));
</script>
```

### SSE Client

For the SSE driver, use `useSSE` instead — no Soketi or Pusher server required:

```svelte
<script>
  import { useSSE } from '@beeblock/svelar/broadcasting/client';

  const channel = useSSE('private-orders.123');
  channel.listen('OrderShipped', (data) => {
    console.log('Shipped!', data);
  });

  onDestroy(() => channel.close());
</script>
```

### Channel Types

Svelar supports three channel types, determined by the channel name prefix:

**Public channels** — anyone can subscribe, no authorization needed:

```typescript
Broadcast.to('updates').send('new-post', { title: 'Hello World' });
```

**Private channels** — prefixed with `private-`, require user authorization:

```typescript
Broadcast.to('private-orders.123').send('OrderShipped', { trackingId: 'XYZ' });
```

**Presence channels** — prefixed with `presence-`, require authorization + track who's online:

```typescript
Broadcast.to('presence-chat.5').send('new-message', { text: 'Hello!' });
```

### Channel Authorization

Generate a channel authorization file:

```bash
npx svelar make:channel Order
npx svelar make:channel Chat --presence
```

This creates files in `src/lib/shared/channels/` for DDD apps or `src/lib/channels/` for flat apps. Generated channel callbacks deny access by default; add your model, team, or permission lookup before returning `true` or presence member data. Register them in `src/app.ts`:

```typescript
import { Broadcast } from '@beeblock/svelar/broadcasting';

// Private channel — return true/false
Broadcast.channel('private-orders.{orderId}', async (user, { orderId }) => {
  const order = await Order.findOrFail(orderId);
  return order.user_id === user.id;
});

// Presence channel — return false to deny, or user info object
Broadcast.channel('presence-chat.{roomId}', async (user, { roomId }) => {
  const room = await ChatRoom.findOrFail(roomId);
  if (!room.hasMember(user.id)) return false;
  return { id: user.id, name: user.name, avatar: user.avatar };
});
```

The scaffolded auth route at `src/routes/api/broadcasting/auth/+server.ts` binds `BroadcastingController.authenticate`, which validates the bounded form-encoded request, checks your registered channel callbacks and returns the exact top-level Pusher signature protocol. Unlike normal resources, this protocol cannot be wrapped in `{ data, meta }`. The default `usePusher()` client reads the latest CSRF cookie through a per-request headers provider for same-origin authorization, including after cookie rotation. Configure `csrfCookieName` and `csrfHeaderName` when using custom browser protection names; browser credentials are never automatically forwarded to an external auth endpoint.

New SSE and internal bridge routes also bind `BroadcastingController`. Streaming preserves `Last-Event-ID` and the request's abort signal. The internal bridge requires the server-only `INTERNAL_SECRET`, uses constant-time credential comparison, validates JSON before dispatch, caps request bodies at 256 KiB and returns safe `{ data, meta }` errors. Never expose that internal credential in client code. Missing configuration and broker failures return a safe unavailable response, not an exception message or stack trace.

### Broadcasting Events (Server-Side)

Two ways to broadcast from your server code:

```typescript
import { Broadcast } from '@beeblock/svelar/broadcasting';

// Shorthand — send to a channel directly
await Broadcast.to('private-orders.123').send('OrderShipped', { orderId: 123 });

// Fluent builder — for multiple channels
await Broadcast.event('OrderShipped', { orderId: 123 })
  .on('private-orders.123')
  .on('notifications')
  .send();

// SSE driver only: send to a specific user within a channel
await Broadcast.to('notifications', userId).send('new-message', { text: 'Hello!' });
```

Pusher and Soketi deliver to every subscriber of a channel, so a target user throws an error with those drivers. Use one private channel per user, which works with every driver:

```typescript
Broadcast.channel('private-users.{id}', (user, { id }) => String(user.id) === id);
await Broadcast.to(`private-users.${userId}`).send('new-message', { text: 'Hello!' });
```

A channel callback grants access only by returning `true` or, for presence channels, a member object. Any other value, including a forgotten `return`, denies it.

### Presence Channel Members

With the SSE driver, you can query who's online server-side:

```typescript
const members = Broadcast.members('presence-chat.5');
// → [{ id: 1, name: 'Alice' }, { id: 2, name: 'Bob' }]
```

### Soketi in Docker

Soketi is included in the default Docker Compose generated by `make:docker`. The app service automatically gets `PUSHER_HOST=soketi` and `PUSHER_PORT=6001`, and the Soketi service uses the same credentials from your `.env`. Set them before starting Docker:

```bash
PUSHER_KEY=your-production-key
PUSHER_SECRET=your-production-secret
PUSHER_APP_ID=your-app-id
```

And expose the same key to the client via Vite env vars:

```bash
VITE_PUSHER_KEY=your-production-key
VITE_PUSHER_HOST=your-soketi-host.com
VITE_PUSHER_PORT=6001
```
