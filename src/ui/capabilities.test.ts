import { describe, expect, it } from "@effect/vitest";
import * as Capability from "@just-be/hub-app/Capability";
import * as Frame from "@just-be/hub-app/Frame";
import * as Host from "@just-be/hub-app/Host";
import { CapabilityDescriptor, CapabilityIcon, handshakeMessage } from "@just-be/hub-app/Protocol";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { type IconNode, Shapes } from "lucide";
import { pageCapabilities, showTypes, svgOf } from "./capabilities.ts";

/**
 * Runs `run` in a page at `pathname` under `<base href={baseHref}>`, recording the URLs pushed onto
 * its history and the events dispatched on its window, for the node environment, which has neither.
 */
const inPage = <A, E>(baseHref: string, run: Effect.Effect<A, E>) => {
  const base = new URL(baseHref);
  const pushed: Array<string> = [];
  const dispatched: Array<string> = [];
  const define = (name: "document" | "window", value: unknown) =>
    Object.defineProperty(globalThis, name, { configurable: true, value });
  return Effect.acquireUseRelease(
    Effect.sync(() => {
      const previous = { document: globalThis.document, window: globalThis.window };
      define("document", {
        querySelector: (selector: string) => (selector === "base" ? { href: base.href } : null),
      });
      define("window", {
        location: { origin: base.origin },
        history: { pushState: (_state: unknown, _title: string, url: string) => pushed.push(url) },
        dispatchEvent: (event: Event) => dispatched.push(event.type),
      });
      return previous;
    }),
    () => Effect.map(run, (value) => ({ value, pushed, dispatched })),
    (previous) =>
      Effect.sync(() => {
        define("document", previous.document);
        define("window", previous.window);
      }),
  );
};

describe("pageCapabilities", () => {
  it("offers the type list as the app's one section in the hub's rail", () => {
    expect(
      Capability.list(pageCapabilities).map(({ name, title, surfaces, readOnly, path }) => ({
        name,
        title,
        surfaces,
        readOnly,
        path,
      })),
    ).toEqual([
      {
        name: "showTypes",
        title: "Types",
        surfaces: ["sidebar", "agent"],
        readOnly: true,
        path: "/",
      },
    ]);
  });

  it("describes each as the protocol carries it", () => {
    for (const descriptor of Capability.list(pageCapabilities)) {
      expect(Schema.is(CapabilityDescriptor)(descriptor)).toBe(true);
      expect(
        Schema.decodeUnknownSync(CapabilityDescriptor)(JSON.parse(JSON.stringify(descriptor))),
      ).toEqual(descriptor);
    }
  });

  it("is accepted by Capability.make, which refuses a sidebar section without an icon or {}", () => {
    const options = {
      title: showTypes.title,
      description: showTypes.description,
      surfaces: showTypes.surfaces,
      readOnly: showTypes.readOnly,
      icon: svgOf(Shapes),
      path: "/",
      input: Schema.Struct({}),
      output: Schema.Void,
      run: () => Effect.void,
    };
    expect(() => Capability.make("showTypes", options)).not.toThrow();
    const { icon: _icon, ...withoutIcon } = options;
    expect(() => Capability.make("showTypes", withoutIcon)).toThrow(/no icon/u);
    expect(() =>
      Capability.make("showTypes", {
        ...options,
        input: Schema.Struct({ name: Schema.String }),
      }),
    ).toThrow(/doesn't accept \{\}/u);
  });
});

describe("svgOf", () => {
  it("draws the lucide icon the hub nav uses for the type list as a 24×24 stroke SVG", () => {
    const icon = showTypes.icon ?? "";
    expect(Schema.is(CapabilityIcon)(icon)).toBe(true);
    expect(icon).toBe(svgOf(Shapes));
    expect(icon).toMatch(
      /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" [^>]*viewBox="0 0 24 24"/u,
    );
    expect(icon).toContain('<circle cx="17.5" cy="17.5" r="3.5"/>');
    expect(icon.endsWith("</svg>")).toBe(true);
  });

  it("escapes attribute values and skips missing ones", () => {
    const node: IconNode = [["path", { d: 'M0 0"/><script>', stroke: undefined }]];
    expect(svgOf(node)).toContain('<path d="M0 0&quot;/&gt;&lt;script&gt;"/>');
  });
});

describe("showTypes", () => {
  it.effect("navigates to the type list with the app's router", () =>
    Effect.gen(function* () {
      const { value, pushed, dispatched } = yield* inPage(
        "http://localhost:5173/",
        Capability.invoke(pageCapabilities, "showTypes", {}),
      );
      expect(value).toBeNull();
      expect(pushed).toEqual(["/"]);
      expect(dispatched).toEqual(["foldkit:urlchange"]);
    }),
  );

  it.effect("keeps the base path the page is served under", () =>
    Effect.gen(function* () {
      const { pushed } = yield* inPage(
        "https://hub.just-be.dev/entities@preview/",
        Capability.invoke(pageCapabilities, "showTypes", {}),
      );
      expect(pushed).toEqual(["/entities@preview/"]);
    }),
  );
});

describe("Frame.serve", () => {
  it.live("serves the sections to the hub on the port it hands the page", () =>
    Effect.gen(function* () {
      const listeners = new Set<(event: Frame.FrameMessage) => void>();
      const sent: Array<unknown> = [];
      const parent = { postMessage: (message: unknown) => void sent.push(message) };
      const served = Frame.serve(pageCapabilities, {
        parent,
        addEventListener: (_type, listener) => void listeners.add(listener),
        removeEventListener: (_type, listener) => void listeners.delete(listener),
      });
      yield* Effect.addFinalizer(() => Effect.sync(served.close));
      expect(sent).toEqual([handshakeMessage("app", "hello")]);

      const channel = new MessageChannel();
      for (const listener of listeners)
        listener({
          data: handshakeMessage("app", "connect"),
          ports: [channel.port2],
          source: parent,
        });
      const client = yield* Host.portClient(channel.port1);
      const listed = yield* client.ListCapabilities();
      expect(listed.map(({ name, path }) => ({ name, path }))).toEqual([
        { name: "showTypes", path: "/" },
      ]);
    }),
  );
});
