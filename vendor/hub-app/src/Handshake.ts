/**
 * The handshake that hands a framed page its ports (docs/frames.md §4, §5), with no dependencies,
 * so the hub's frame script can use it without Effect.
 */

/** The protocol's version, carried by the handshake. */
export const protocolVersion = 1;

/**
 * The handshake over `window.postMessage`. The framed page says hello to its parent; the hub page
 * answers with a `MessagePort` in `event.ports`. `hub-app` carries the capability RPCs (Protocol.ts); `hub-frame`
 * carries the hub's own frame messages (docs/frames.md §4).
 */
export const handshake = {
  app: { hello: "hub-app:hello", connect: "hub-app:connect" },
  frame: { hello: "hub-frame:hello", connect: "hub-frame:connect" },
} as const;

export type Channel = keyof typeof handshake;

export interface HandshakeMessage {
  readonly type: string;
  readonly protocol: number;
}

export const handshakeMessage = (
  channel: Channel,
  step: "hello" | "connect",
): HandshakeMessage => ({ type: handshake[channel][step], protocol: protocolVersion });

/** Whether `data` is a step of the handshake on `channel`, for this protocol version. */
export const isHandshake = (data: unknown, channel: Channel, step: "hello" | "connect"): boolean =>
  typeof data === "object" &&
  data !== null &&
  "type" in data &&
  data.type === handshake[channel][step] &&
  "protocol" in data &&
  data.protocol === protocolVersion;
