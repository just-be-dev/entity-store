/**
 * The one protocol between the hub and every app it frames (docs/frames.md §5): list an app's
 * capabilities, invoke one by name. It is fixed, so the hub never needs an app's own types; each
 * capability carries JSON Schemas for its input and output instead.
 *
 * The same group is served over a `MessagePort` (capabilities that run in the app's page) and over
 * HTTP (ones that run in the app's Worker).
 */
import * as Schema from "effect/Schema";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";

/**
 * Who may list and invoke a capability. `sidebar` is a section of the app in the hub's rail: a
 * navigation the hub invokes with `{}` when the person picks it.
 */
export const Surface = Schema.Literals(["agent", "palette", "sidebar"]);
export type Surface = typeof Surface.Type;

/** A capability's name, local to its app: `draft`, `listOpen`. */
export const CapabilityName = Schema.String.check(
  Schema.isPattern(/^[a-z][a-zA-Z0-9]{0,63}$/u, {
    message: "a capability name is camelCase: a lowercase letter, then letters and digits",
  }),
);

/**
 * A capability's icon: an SVG document, at most 8 KB. The hub draws it as a mask in its own text
 * color, so only its shape counts (a 24×24 stroke icon, like Lucide's, fits the rail).
 */
export const CapabilityIcon = Schema.String.check(
  Schema.isPattern(/^\s*<svg[\s>]/u, { message: "an icon is an SVG document" }),
  Schema.isMaxLength(8192),
);

/** A path on the app's origin, from its root: `/`, `/plan`. */
export const AppPath = Schema.String.check(
  Schema.isPattern(/^\/(?!\/)/u, { message: "a path starts with one /" }),
  Schema.isMaxLength(2048),
);

/** A JSON Schema 2020-12 document, as `Schema.toJsonSchemaDocument` makes them. */
export const JsonSchemaObject = Schema.Record(Schema.String, Schema.Json);
export type JsonSchemaObject = typeof JsonSchemaObject.Type;

export class CapabilityDescriptor extends Schema.Class<CapabilityDescriptor>(
  "@just-be/hub-app/CapabilityDescriptor",
)({
  name: CapabilityName,
  title: Schema.String,
  description: Schema.String,
  surfaces: Schema.Array(Surface),
  /**
   * True when calling it changes nothing that's kept: it reads, or only changes what's on screen.
   * An agent may call it without asking the person first. Absent means false.
   */
  readOnly: Schema.optionalKey(Schema.Boolean),
  /** How the hub draws it. Required for `sidebar`. */
  icon: Schema.optionalKey(CapabilityIcon),
  /**
   * For a navigation, the page it shows: the hub's rail marks it current while the frame is at
   * this path or below it.
   */
  path: Schema.optionalKey(AppPath),
  input: JsonSchemaObject,
  output: JsonSchemaObject,
}) {}

export class CapabilityNotFound extends Schema.TaggedError<CapabilityNotFound>()(
  "CapabilityNotFound",
  { name: Schema.String },
) {}

export class InvalidCapabilityInput extends Schema.TaggedError<InvalidCapabilityInput>()(
  "InvalidCapabilityInput",
  { name: Schema.String, message: Schema.String },
) {}

export class CapabilityFailed extends Schema.TaggedError<CapabilityFailed>()("CapabilityFailed", {
  name: Schema.String,
  message: Schema.String,
}) {}

export const CapabilityError = Schema.Union([
  CapabilityNotFound,
  InvalidCapabilityInput,
  CapabilityFailed,
]);
export type CapabilityError = typeof CapabilityError.Type;

export class HubAppRpcs extends RpcGroup.make(
  Rpc.make("ListCapabilities", { success: Schema.Array(CapabilityDescriptor) }),
  Rpc.make("InvokeCapability", {
    payload: { name: Schema.String, input: Schema.Json },
    success: Schema.Json,
    error: CapabilityError,
  }),
) {}

export {
  type Channel,
  type HandshakeMessage,
  handshake,
  handshakeMessage,
  isHandshake,
  protocolVersion,
} from "./Handshake.ts";

/** The path a Worker serves {@link HubAppRpcs} on, over HTTP. */
export const httpPath = "/.well-known/hub/capabilities";
