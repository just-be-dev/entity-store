/**
 * Serving capabilities from an app's Worker (docs/frames.md §5): {@link HubAppRpcs} over Effect
 * RPC's HTTP protocol with JSON serialization, at `POST /.well-known/hub/capabilities`. Route it
 * behind the app's own authentication, like its other API routes; only the hub calls it.
 *
 * The server is built per request, so each capability runs in that request's context: the person
 * it names and the storage it reaches.
 */
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";
import { type Group, handlers } from "./Capability.ts";
import { HubAppRpcs } from "./Protocol.ts";

export { httpPath } from "./Protocol.ts";

/** The HTTP handler for a group: one RPC request in, its response out. */
export const handler = <R>(group: Group<R>) =>
  Effect.scoped(
    Effect.flatten(
      RpcServer.toHttpEffect(HubAppRpcs).pipe(
        Effect.provide(Layer.merge(handlers(group), RpcSerialization.layerJson)),
      ),
    ),
  );
