/**
 * The hub's side of {@link HubAppRpcs}: a client over the port it handed a framed page, and over
 * HTTP to an app's Worker. Apps don't need this module.
 */
import * as Effect from "effect/Effect";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientRequest from "effect/http/HttpClientRequest";
import * as Layer from "effect/Layer";
import * as RpcClient from "effect/rpc/RpcClient";
import * as RpcSerialization from "effect/rpc/RpcSerialization";
import { makeClientProtocol } from "./MessagePort.ts";
import { HubAppRpcs } from "./Protocol.ts";

/** A client for the page on the other end of `port`; the port closes with the scope. */
export const portClient = (port: MessagePort) =>
  RpcClient.make(HubAppRpcs).pipe(
    Effect.provideServiceEffect(RpcClient.Protocol, makeClientProtocol(port)),
  );

/**
 * A client for an app Worker's endpoint at `url`, with the `HttpClient` in context. It posts to
 * `url` exactly (Effect's HTTP protocol would otherwise add a trailing slash).
 */
export const httpClient = (url: string) =>
  RpcClient.make(HubAppRpcs).pipe(
    Effect.provide(
      RpcClient.layerProtocolHttp({
        url,
        transformClient: HttpClient.mapRequest(HttpClientRequest.setUrl(url)),
      }).pipe(Layer.provide(RpcSerialization.layerJson)),
    ),
  );

export type Client = Effect.Success<ReturnType<typeof portClient>>;
