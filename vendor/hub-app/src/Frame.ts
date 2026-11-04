/**
 * Serving capabilities from an app's page (docs/frames.md §5). In the hub's frame, the page says
 * hello to its parent, and the hub page answers with a `MessagePort` that carries
 * {@link HubAppRpcs}. Each new port replaces the last. Outside a frame it does nothing.
 *
 * The app doesn't learn who framed it. The hub's CSP on the frame (`frame-ancestors`) and its
 * partitioned session cookie mean only the hub page can frame the app with the person signed in.
 */
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as RpcServer from "effect/rpc/RpcServer";
import { type Group, handlers } from "./Capability.ts";
import { makeServerProtocol } from "./MessagePort.ts";
import { handshakeMessage, HubAppRpcs, isHandshake } from "./Protocol.ts";

/** Serves `group` on one port until the returned effect is interrupted. */
export const serveOn = (port: MessagePort, group: Group<never>): Effect.Effect<never> =>
  RpcServer.make(HubAppRpcs).pipe(
    Effect.provide(
      Layer.merge(handlers(group), Layer.effect(RpcServer.Protocol, makeServerProtocol(port))),
    ),
  );

export interface Served {
  /** Stops serving and closes the port. */
  readonly close: () => void;
}

/** What {@link serve} reads of a `message` event. */
export interface FrameMessage {
  readonly data: unknown;
  readonly ports: ReadonlyArray<MessagePort>;
  readonly source: unknown;
}

/** What {@link serve} uses of the page; `window` by default. */
export interface FrameWindow {
  readonly parent: { postMessage(message: unknown, targetOrigin: string): void };
  addEventListener(type: "message", listener: (event: FrameMessage) => void): void;
  removeEventListener(type: "message", listener: (event: FrameMessage) => void): void;
}

/** Serves an app's page capabilities to the hub that frames it. */
export const serve = (group: Group<never>, page: FrameWindow = window): Served => {
  if ((page.parent as unknown) === page) return { close: () => undefined };
  let current: Fiber.Fiber<never> | undefined;
  const stop = () => {
    if (current !== undefined) Effect.runFork(Fiber.interrupt(current));
    current = undefined;
  };
  const onMessage = (event: FrameMessage) => {
    if (event.source !== (page.parent as unknown) || !isHandshake(event.data, "app", "connect"))
      return;
    const port = event.ports[0];
    if (port === undefined) return;
    stop();
    current = Effect.runFork(Effect.scoped(serveOn(port, group)));
  };
  page.addEventListener("message", onMessage);
  // NOTE: Only a hello goes out, to whatever frames the page: the port, and so every capability,
  // comes from the parent, which the hub's CSP pins.
  page.parent.postMessage(handshakeMessage("app", "hello"), "*");
  return {
    close: () => {
      page.removeEventListener("message", onMessage);
      stop();
    },
  };
};
