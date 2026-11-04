/**
 * Effect RPC over a `MessagePort`: one client at each end of a `MessageChannel`. The protocol's
 * encoded messages are JSON already, so they're posted as they are (structured clone carries them),
 * like Effect's own worker protocols.
 */
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as RpcClient from "effect/rpc/RpcClient";
import type { FromClientEncoded, FromServerEncoded } from "effect/rpc/RpcMessage";
import type * as RpcSerialization from "effect/rpc/RpcSerialization";
import * as RpcServer from "effect/rpc/RpcServer";

/** The only client id a port has. */
const portClient = 0;

const listen = Effect.fnUntraced(function* (
  port: MessagePort,
  onMessage: (data: unknown) => Effect.Effect<void>,
) {
  const services = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(services);
  const listener = (event: MessageEvent) => {
    runFork(onMessage(event.data));
  };
  port.addEventListener("message", listener);
  port.start();
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      port.removeEventListener("message", listener);
      port.close();
    }),
  );
});

/** The server end: requests come in on `port`, responses go back on it. Closes it with the scope. */
export const makeServerProtocol = (port: MessagePort) =>
  RpcServer.Protocol.make(
    Effect.fnUntraced(function* (writeRequest) {
      const disconnects = yield* Queue.make<number>();
      yield* listen(port, (data) => writeRequest(portClient, data as FromClientEncoded));
      return {
        disconnects,
        send: (_clientId: number, response: FromServerEncoded) =>
          Effect.sync(() => port.postMessage(response)),
        end: () => Effect.void,
        clientIds: Effect.succeed(new Set([portClient])),
        initialMessage: Effect.succeedNone,
        supportsAck: false,
        supportsTransferables: false,
        supportsSpanPropagation: false,
        supportsNotifications: false,
        codecFor: Schema.toCodecJson as RpcSerialization.CodecFor,
      };
    }),
  );

/** The client end: requests go out on `port`, responses come back on it. Closes it with the scope. */
export const makeClientProtocol = (port: MessagePort) =>
  RpcClient.Protocol.make(
    Effect.fnUntraced(function* (writeResponse, clientIds) {
      // Responses name their request; anything else goes to every client of this protocol.
      const requestClients = new Map<string | number, number>();
      yield* listen(port, (data) => {
        const response = data as FromServerEncoded;
        if ("requestId" in response) {
          const clientId = requestClients.get(response.requestId);
          if (clientId !== undefined) {
            if (response._tag === "Exit") requestClients.delete(response.requestId);
            return writeResponse(clientId, response);
          }
        }
        return Effect.forEach(clientIds, (clientId) => writeResponse(clientId, response), {
          discard: true,
        });
      });
      return {
        send: (clientId: number, request: FromClientEncoded) =>
          Effect.sync(() => {
            if (request._tag === "Request") requestClients.set(request.id, clientId);
            port.postMessage(request);
          }),
        supportsAck: false,
        supportsTransferables: false,
        codecFor: Schema.toCodecJson as RpcSerialization.CodecFor,
      };
    }),
  );
