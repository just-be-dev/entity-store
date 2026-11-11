import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { apiRoutes } from "../../api.ts";
import { Identity } from "../../auth/identity.ts";
import { AutomationsDirectory } from "../../consumers/directory.ts";
import { ChangeDelivery, singleFlight } from "../../entity/changes.ts";
import { EntityStore, VersionCache } from "../../entity/store.ts";
import type { RpcResult } from "../../rpc/entityStoreRpc.ts";
import { RPC_PRINCIPAL, RPC_WRITES, entityStoreRpc } from "../../rpc/entityStoreRpc.ts";
import { AppInfo } from "../../service.ts";
import { AccessApp, DEV_IDENTITY, isDev, teamDomain } from "./access.ts";
import { bindAutomations } from "./automations.ts";
import { d1SqlDatabase } from "./d1.ts";
import { EntityDatabase } from "./database.ts";
import { ChangesQueue, changeQueue } from "./queue.ts";
import { hubAudience, hubKey, hubToken } from "./hub-frame.ts";
import { hubIdentityHeader as HUB_IDENTITY_HEADER } from "./hub-identity.ts";
import type { AccessVerifier, HubTrust } from "./identity.ts";
import { ACCESS_JWT_HEADER, hubTrustFrom, remoteVerifier, requestPrincipal } from "./identity.ts";

/** Backfill steps per building index per minute (500 entities each). */
const CRON_BUILD_STEPS = 20;

/** Change batches (100 each) sent after a write, and per minute by the cron. */
const WRITE_FLUSH_BATCHES = 5;
const CRON_FLUSH_BATCHES = 50;

type RpcCall = Effect.Effect<RpcResult<unknown>, never, EntityStore | Identity>;

/** Expose RPC methods on the Worker, running each call through `wrap`. */
const serveRpc = <M extends Record<string, (...args: Array<unknown>) => RpcCall>>(
  methods: M,
  wrap: (
    name: string,
    call: RpcCall,
  ) => Effect.Effect<RpcResult<unknown>, never, Alchemy.RuntimeContext>,
) => {
  // Arguments are untrusted; each method decodes its own.
  type Served = (
    ...args: Array<unknown>
  ) => Effect.Effect<RpcResult<unknown>, never, Alchemy.RuntimeContext>;
  return Object.fromEntries(
    Object.entries(methods).map(([name, method]): [string, Served] => [
      name,
      (...args) => wrap(name, method(...args)),
    ]),
  ) as Record<keyof M, Served>;
};

const props = {
  main: import.meta.url,
  compatibility: { date: "2026-10-04" },
  observability: {
    enabled: true,
    logs: { enabled: true, invocationLogs: true, headSamplingRate: 1, persist: true },
  },
};

export default class Api extends Cloudflare.Worker<Api>()(
  "Api",
  isDev
    ? // Local dev has no Access, so every request acts as a simulated dev user.
      Effect.succeed({ ...props, dev: { access: { aud: "dev", identity: DEV_IDENTITY } } })
    : // Deployed: behind Cloudflare Access (workers.dev and previews), and the
      // API verifies Access tokens itself for requests from the Website.
      Effect.gen(function* () {
        // NOTE: Worker props are evaluated at cold start too. `access` and
        // `env` are deploy-time metadata, and resolving the Access application
        // at runtime would read deploy settings the Worker doesn't have.
        if (globalThis.__ALCHEMY_RUNTIME__) {
          return props;
        }
        const access = yield* AccessApp;
        // Recognizing the hub that frames the app (hub-frame.ts): its service token's client id,
        // its identity key's public key, and the audience its tokens name for this stage.
        const stage = yield* Alchemy.Stage;
        return {
          ...props,
          access,
          env: {
            ACCESS_AUD: access.aud,
            ACCESS_TEAM_DOMAIN: yield* teamDomain,
            HUB_CLIENT_ID: (yield* hubToken()).clientId,
            HUB_PUBLIC_KEY: (yield* hubKey()).publicKey,
            HUB_AUDIENCE: hubAudience(stage),
          },
        };
      }),
  Effect.gen(function* () {
    const database = yield* EntityDatabase;
    const d1 = yield* Cloudflare.D1.QueryDatabase(database);
    const queue = yield* Cloudflare.Queues.WriteQueue(ChangesQueue);
    const execution = yield* Cloudflare.WorkerExecutionContext;
    // Compiled schema versions are immutable, so one cache serves the whole isolate.
    const cache = VersionCache.make();
    const handler = yield* HttpRouter.toHttpEffect(apiRoutes);
    const store = EntityStore.layer.pipe(
      Layer.provide(Layer.mergeAll(d1SqlDatabase(d1.raw), Layer.succeed(VersionCache, cache))),
    );
    // Delivers recorded changes to the queue. Writes commit their change rows
    // whether or not this runs: a failed or skipped flush is caught up by the
    // next one, at the latest on the minutely cron.
    const flushChanges = (maxBatches: number) =>
      Effect.gen(function* () {
        const delivery = yield* ChangeDelivery;
        yield* delivery.flush({ maxBatches });
      }).pipe(
        Effect.catch(() => Effect.logWarning("Change delivery failed; the next flush retries")),
        Effect.withSpan("Api.flushChanges"),
        Effect.provide(
          ChangeDelivery.layer.pipe(
            Layer.provide(Layer.mergeAll(d1SqlDatabase(d1.raw), changeQueue(queue))),
          ),
        ),
      );
    // One write-triggered flush at a time per isolate; writes during it make
    // it run once more instead of each resending the same unsent changes.
    const writeFlush = singleFlight(flushChanges(WRITE_FLUSH_BATCHES));
    const afterWrite = execution.waitUntil(writeFlush);
    // Automations' Api on prod only; elsewhere the directory says it isn't connected.
    const automations = yield* bindAutomations;
    const env = yield* Cloudflare.Workers.WorkerEnvironment;
    // The env is only populated at runtime; build the verifier (and its key
    // cache) on first use and keep it for the isolate.
    let verifier: Option.Option<AccessVerifier> | undefined;
    const accessVerifier = () => {
      if (verifier === undefined) {
        const teamDomain: unknown = env["ACCESS_TEAM_DOMAIN"];
        const audience: unknown = env["ACCESS_AUD"];
        verifier =
          typeof teamDomain === "string" && typeof audience === "string"
            ? remoteVerifier(teamDomain, audience)
            : Option.none();
      }
      return verifier;
    };
    let hub: Option.Option<HubTrust> | undefined;
    const hubTrust = () => {
      if (hub === undefined) {
        hub = hubTrustFrom(env);
      }
      return hub;
    };
    // Requests straight through Access carry `ctx.access`. Requests from the
    // Website don't (see identity.ts), so verify the Access token it forwards.
    // The hub's service token stands for the person it vouches for, or no one.
    const identity = Layer.effect(
      Identity,
      Effect.gen(function* () {
        const access = yield* Cloudflare.Access.Context;
        const verified =
          access === undefined
            ? Option.none()
            : Option.some({
                email: (yield* access.getIdentity().pipe(Effect.orElseSucceed(() => undefined)))
                  ?.email,
              });
        const request = yield* HttpServerRequest.HttpServerRequest;
        const principal = yield* requestPrincipal(
          {
            access: verified,
            jwt: request.headers[ACCESS_JWT_HEADER],
            hubIdentity: request.headers[HUB_IDENTITY_HEADER],
          },
          accessVerifier(),
          hubTrust(),
          yield* Clock.currentTimeMillis,
        );
        return Identity.of({ principal });
      }),
    );
    const requestServices = Layer.mergeAll(
      AppInfo.layer("Entity store"),
      store,
      identity,
      Layer.sync(AutomationsDirectory, automations),
    );
    // Finish backfilling large indexes, then deliver any changes a write's
    // flush didn't. Each backfill step and each flush is idempotent and
    // commits its own progress, so overlapping or retried runs are safe.
    yield* Cloudflare.Workers.cron("* * * * *", () =>
      Effect.gen(function* () {
        const entities = yield* EntityStore;
        yield* entities.buildPendingIndexes({ steps: CRON_BUILD_STEPS, maxIndexes: 4 });
      }).pipe(
        Effect.withSpan("Api.buildIndexes"),
        Effect.provide(store),
        Effect.exit,
        Effect.andThen(flushChanges(CRON_FLUSH_BATCHES)),
      ),
    );
    // RPC for other Workers over a service binding. These methods aren't
    // reachable over HTTP, so holding a binding is the authorization.
    const rpcServices = Layer.mergeAll(store, Identity.as(RPC_PRINCIPAL));
    const rpc = serveRpc(entityStoreRpc, (name, call) =>
      call.pipe(
        Effect.tap((result) => (result.ok && RPC_WRITES.has(name) ? afterWrite : Effect.void)),
        Effect.provide(rpcServices),
      ),
    );
    return {
      fetch: handler.pipe(
        // Deliver the change a successful write recorded, after responding.
        Effect.tap((response) =>
          Effect.gen(function* () {
            const request = yield* HttpServerRequest.HttpServerRequest;
            if (request.method !== "GET" && request.method !== "HEAD" && response.status < 300) {
              yield* afterWrite;
            }
          }),
        ),
        Effect.withSpan("Api.request"),
        Effect.provide(requestServices),
      ),
      ...rpc,
    };
  }).pipe(
    Effect.provide(
      Layer.mergeAll(
        Cloudflare.D1.QueryDatabaseBinding,
        Cloudflare.Queues.WriteQueueBinding,
        Cloudflare.Workers.CronEventSourceLive,
        Cloudflare.Telemetry({ headSamplingRate: 1, persist: true }),
      ),
    ),
  ),
) {}
