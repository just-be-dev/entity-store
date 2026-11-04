/**
 * Declaring capabilities: named, schema-typed operations an app offers the hub's assistant, its
 * Cmd-K palette and, later, background agents (docs/frames.md §5). An app groups them and serves the
 * group in its page (`Frame.serve`) or its Worker (`Http.handler`); both speak {@link HubAppRpcs}.
 */
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import {
  AppPath,
  CapabilityDescriptor,
  CapabilityIcon,
  CapabilityFailed,
  CapabilityNotFound,
  HubAppRpcs,
  InvalidCapabilityInput,
  type JsonSchemaObject,
  type Surface,
} from "./Protocol.ts";

/** A schema whose JSON codec needs no services, as every capability's input and output must be. */
type Plain = Schema.Top & {
  readonly DecodingServices: never;
  readonly EncodingServices: never;
};

/** One capability. `R` is what it needs: nothing in a page, the request's services in a Worker. */
export interface Capability<R = never> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly surfaces: ReadonlyArray<Surface>;
  /** Whether it changes nothing that's kept, so an agent may call it without asking. */
  readonly readOnly: boolean;
  readonly icon: string | undefined;
  readonly path: string | undefined;
  readonly input: Schema.Top;
  readonly output: Schema.Top;
  /** Decodes JSON input, runs it, and encodes its output as JSON. */
  readonly invoke: (
    input: Schema.Json,
  ) => Effect.Effect<Schema.Json, InvalidCapabilityInput | CapabilityFailed, R>;
}

export interface Options<I extends Plain, O extends Plain, E, R> {
  readonly title: string;
  readonly description: string;
  /**
   * Defaults to `["agent", "palette"]`. Say `["agent"]` when the input is more than a flat object
   * of scalars. Add `"sidebar"` for a section of the app in the hub's rail: a page capability that
   * navigates, takes `{}` and has an `icon`.
   */
  readonly surfaces?: ReadonlyArray<Surface>;
  /**
   * True when it changes nothing that's kept (it reads, or only changes what's on screen), so an
   * agent may call it without asking the person. Defaults to false: the person approves each call.
   */
  readonly readOnly?: boolean;
  /** An SVG document, drawn in the hub's text color. Required for `sidebar`. */
  readonly icon?: string;
  /** For a navigation, the path it shows: the hub's rail marks it current while the frame is there. */
  readonly path?: string;
  readonly input: I;
  readonly output: O;
  readonly run: (input: I["Type"]) => Effect.Effect<O["Type"], E, R>;
}

const namePattern = /^[a-z][a-zA-Z0-9]{0,63}$/u;

const messageOf = (error: unknown): string => {
  if (typeof error === "object" && error !== null && "message" in error)
    return String(error.message);
  return typeof error === "string" ? error : "Failed";
};

/**
 * Declares a capability. Its input and output cross the wire as their schemas' canonical JSON
 * (`Schema.toCodecJson`). A failure of `run` becomes `CapabilityFailed` with its message; a defect
 * is logged and becomes `CapabilityFailed` without its details.
 */
export const make = <I extends Plain, O extends Plain, E, R>(
  name: string,
  options: Options<I, O, E, R>,
): Capability<R> => {
  if (!namePattern.test(name))
    throw new Error(`Capability name ${JSON.stringify(name)} isn't camelCase`);
  const surfaces = options.surfaces ?? ["agent", "palette"];
  if (options.icon !== undefined && !Schema.is(CapabilityIcon)(options.icon))
    throw new Error(`Capability ${name}'s icon isn't an SVG document of at most 8 KB`);
  if (options.path !== undefined && !Schema.is(AppPath)(options.path))
    throw new Error(`Capability ${name}'s path doesn't start with one /`);
  if (surfaces.includes("sidebar")) {
    if (options.icon === undefined) throw new Error(`Sidebar capability ${name} has no icon`);
    if (Option.isNone(Schema.decodeUnknownOption(Schema.toCodecJson(options.input))({})))
      throw new Error(`Sidebar capability ${name}'s input doesn't accept {}`);
  }
  const decode = Schema.decodeUnknownEffect(Schema.toCodecJson(options.input));
  const encode = Schema.encodeUnknownEffect(Schema.toCodecJson(options.output));
  const failed = (message: string) => new CapabilityFailed({ name, message });
  const invoke = Effect.fn(`Capability.${name}`)(function* (input: Schema.Json) {
    const decoded = yield* decode(input).pipe(
      Effect.mapError((error) => new InvalidCapabilityInput({ name, message: error.message })),
    );
    const output = yield* options.run(decoded).pipe(
      Effect.catchCause((cause) => {
        const failure = Cause.findErrorOption(cause);
        if (failure._tag === "Some") return Effect.fail(failed(messageOf(failure.value)));
        return Effect.logError(`Capability ${name} died`, cause).pipe(
          Effect.andThen(Effect.fail(failed("Internal error"))),
        );
      }),
    );
    return yield* encode(output).pipe(
      Effect.mapError((error) => failed(`Invalid output: ${error.message}`)),
    );
  });
  return {
    name,
    title: options.title,
    description: options.description,
    surfaces,
    readOnly: options.readOnly ?? false,
    icon: options.icon,
    path: options.path,
    input: options.input,
    output: options.output,
    invoke,
  };
};

/** An app's capabilities, by name. */
export interface Group<R = never> {
  readonly capabilities: ReadonlyMap<string, Capability<R>>;
}

export const group = <const Caps extends ReadonlyArray<Capability<any>>>(
  ...capabilities: Caps
): Group<Caps[number] extends Capability<infer R> ? R : never> => {
  const byName = new Map<string, Capability<any>>();
  for (const capability of capabilities) {
    if (byName.has(capability.name))
      throw new Error(`Two capabilities are named ${capability.name}`);
    byName.set(capability.name, capability);
  }
  return { capabilities: byName };
};

/** A JSON Schema document as one object: the root schema with its definitions under `$defs`. */
export const jsonSchema = (schema: Schema.Top): JsonSchemaObject => {
  const document = Schema.toJsonSchemaDocument(schema);
  const defs =
    Object.keys(document.definitions).length === 0 ? {} : { $defs: document.definitions };
  return { ...document.schema, ...defs } as JsonSchemaObject;
};

export const describe = <R>(capability: Capability<R>): CapabilityDescriptor =>
  new CapabilityDescriptor({
    name: capability.name,
    title: capability.title,
    description: capability.description,
    surfaces: capability.surfaces,
    readOnly: capability.readOnly,
    ...(capability.icon === undefined ? {} : { icon: capability.icon }),
    ...(capability.path === undefined ? {} : { path: capability.path }),
    input: jsonSchema(capability.input),
    output: jsonSchema(capability.output),
  });

export const list = <R>(group: Group<R>): ReadonlyArray<CapabilityDescriptor> =>
  Array.from(group.capabilities.values(), describe);

/** Invokes a capability of `group` by name with JSON input. */
export const invoke = <R>(
  group: Group<R>,
  name: string,
  input: Schema.Json,
): Effect.Effect<
  Schema.Json,
  CapabilityNotFound | InvalidCapabilityInput | CapabilityFailed,
  R
> => {
  const capability = group.capabilities.get(name);
  return capability === undefined
    ? Effect.fail(new CapabilityNotFound({ name }))
    : capability.invoke(input);
};

/** The {@link HubAppRpcs} handlers for a group. */
export const handlers = <R>(group: Group<R>) =>
  HubAppRpcs.toLayer({
    ListCapabilities: () => Effect.succeed(list(group)),
    InvokeCapability: ({ name, input }) => invoke(group, name, input),
  });
