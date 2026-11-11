import * as Alchemy from "alchemy";
import * as Cloudflare from "@alchemy.run/cloudflare";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { AccessApp, AgentToken, isDev, teamDomain } from "./access.ts";
import Api from "./api.ts";
import { hubBindings } from "./hub-bindings.ts";
import { hubFramePrefix, hubToken } from "./hub-frame.ts";
import { hubPaths } from "./hub.ts";
import { ChangesQueue } from "./queue.ts";

/** An optional variable; blank counts as unset. */
const optional = (name: string) =>
  Config.option(Config.String(name)).pipe(
    Config.map(Option.map((value) => value.trim())),
    Config.map(Option.filter((value) => value.length > 0)),
  );

/**
 * Optional deploy settings, read at plan time. With none set, there are no
 * custom routes. With STAGE=prod, PROJECT_HOST and PROJECT_ZONE set, the app
 * is routed at the root of `<host>` on the zone.
 *
 * The projects runner also sets PROJECT_NAME and BASE_PATH. The stack ignores
 * them: each project has its own host, and the stack name keys Alchemy state,
 * so it stays fixed.
 */
export const DeployConfig = Config.all({
  stage: optional("STAGE"),
  host: optional("PROJECT_HOST"),
  zone: optional("PROJECT_ZONE"),
}).pipe(
  Config.map(({ stage, host, zone }) => ({
    prodRoute: Option.all({ host, zone }).pipe(
      Option.filter(() => Option.contains(stage, "prod")),
      Option.map(({ host, zone }) => ({
        routes: [{ pattern: `${host}/*`, zoneName: zone }],
        url: `https://${host}/`,
      })),
    ),
  })),
);

const { prodRoute } = Effect.runSync(DeployConfig);

/**
 * The paths the App's edge sees before the built assets. Deployed stages run it for every path but
 * the hashed build files, so it can send page loads to the hub (hub-redirect.ts) and serve the rest
 * from `ASSETS`. `alchemy dev` redirects nothing, so Vite serves pages there as before.
 */
export const runWorkerFirst = (dev: boolean): Array<string> =>
  dev ? ["/api/*", ...hubPaths] : ["/*", "!/assets/*"];

export const App = Cloudflare.Website.Foldkit(
  "App",
  Effect.gen(function* () {
    // Behind Cloudflare Access when deployed (see access.ts); open in local dev. The edge
    // verifies Access's JWT itself before forwarding a person to the hub shell (hub.ts).
    // Blank in local dev, where nothing is verified (and no shell is bound).
    const access = isDev ? undefined : yield* AccessApp;
    const team = access === undefined ? "" : yield* teamDomain;
    // Deployed stages send page loads on their own hostname to the hub (hub-redirect.ts); blank
    // in local dev, where nothing redirects.
    const hubClientId = isDev ? "" : (yield* hubToken()).clientId;
    const hubPrefix = isDev ? "" : hubFramePrefix(yield* Alchemy.Stage);
    return {
      main: "src/platform/cloudflare/edge.ts",
      env: {
        API: Api,
        ...hubBindings(isDev),
        ACCESS_AUD: access === undefined ? "" : access.aud,
        ACCESS_TEAM_DOMAIN: team,
        HUB_CLIENT_ID: hubClientId,
        HUB_FRAME_PREFIX: hubPrefix,
      },
      ...(access === undefined ? {} : { access }),
      assets: { runWorkerFirst: runWorkerFirst(isDev) },
      ...Option.match(prodRoute, { onNone: () => ({}), onSome: ({ routes }) => ({ routes }) }),
      compatibility: { date: "2026-10-04" },
      observability: {
        enabled: true,
        logs: { enabled: true, invocationLogs: true, headSamplingRate: 1, persist: true },
        traces: { enabled: true, headSamplingRate: 1, persist: true },
      },
    };
  }),
);

export type AppEnv = Cloudflare.InferEnv<typeof App>;

const state = Layer.unwrap(
  Effect.gen(function* () {
    const dev = yield* Alchemy.ALCHEMY_DEV.pipe(Effect.orDie);
    return dev ? Alchemy.localState() : Cloudflare.state();
  }),
);

// The stack name keys Alchemy state and prefixes resource names.
export default Alchemy.Stack(
  "entity-store",
  { providers: Cloudflare.providers(), state },
  Effect.gen(function* () {
    // Declared at the root so other stacks can reference it as "Changes"
    // (see docs/api.md). The Api binds it as a producer.
    const changes = yield* ChangesQueue;
    const api = yield* Api;
    const app = yield* App;
    const url = Option.match(prodRoute, { onNone: () => app.url, onSome: ({ url }) => url });
    // What a consumer stack needs: the Worker to bind for RPC and the queue to consume.
    const consumer = { apiWorkerName: api.workerName, changesQueueName: changes.queueName };
    if (isDev) {
      return { url, ...consumer };
    }
    // The secret stays in state; read it with `alchemy state read`.
    const token = yield* AgentToken;
    return { url, ...consumer, agentTokenClientId: token.clientId };
  }),
);
