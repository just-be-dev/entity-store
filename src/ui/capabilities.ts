/**
 * What Entities offers the hub from its page (hub.just-be.dev's docs/frames.md §5), served over the
 * hub's frame with `Frame.serve` (entry.ts), which does nothing outside a frame. They're the app's
 * main sections for the hub's rail (`sidebar`), which the assistant can also open (`agent`). Each
 * navigates with the app's own router, so the page changes the way one of its links would.
 */
import * as Capability from "@just-be/hub-app/Capability";
import * as Array from "effect/Array";
import * as Schema from "effect/Schema";
import { pushUrl } from "foldkit/navigation";
import { type IconNode, Shapes } from "lucide";
import { AppRoute, href, typeListRouter } from "./route.ts";

const escapeAttribute = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");

/**
 * A lucide icon as the SVG document the hub's rail draws. The rail masks it in its own text color,
 * so the stroke's color doesn't matter, only its shape.
 */
export const svgOf = (node: IconNode): string => {
  const children = Array.map(node, ([tag, attributes]) => {
    const attributeText = Array.flatMap(Object.entries(attributes), ([name, value]) =>
      value === undefined ? [] : [` ${name}="${escapeAttribute(`${value}`)}"`],
    ).join("");
    return `<${tag}${attributeText}/>`;
  }).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#000" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${children}</svg>`;
};

/** The type list, the app's root. The same icon as the hub nav's "All types" (hub-nav.ts). */
export const showTypes = Capability.make("showTypes", {
  title: "Types",
  description: "Shows the list of entity types, each linking to its schema, versions and entities.",
  surfaces: ["sidebar", "agent"],
  // Only what's on screen changes.
  readOnly: true,
  icon: svgOf(Shapes),
  path: typeListRouter(),
  input: Schema.Struct({}),
  output: Schema.Void,
  run: () => pushUrl(href(AppRoute.TypeList())),
});

export const pageCapabilities = Capability.group(showTypes);
