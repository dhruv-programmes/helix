import { endpoints, FILE_ROUTES } from "@helix/contracts";
import { z } from "zod";
import { codeBlock } from "./markdown.mjs";
import { escapeHtml, slug } from "./text.mjs";

/** The list of endpoints, made from the same definitions that the server validates requests with. */
const NAMES = { auth: "Sign-in", "error-groups": "Errors", "pull-requests": "Pull requests", system: "System" };
const nameOf = (tag) => NAMES[tag] ?? tag[0].toUpperCase() + tag.slice(1).replaceAll("-", " ");
const NEEDS = { public: "Nothing", session: "Any member" };

const schemaOf = (type, io) => z.toJSONSchema(type, { io, unrepresentable: "any", cycles: "ref", reused: "inline" });
function typeName(schema, depth = 0) {
  if (!schema || Object.keys(schema).length === 0) return "any";
  if (schema.const !== undefined) return JSON.stringify(schema.const);
  if (schema.enum) return schema.enum.map((value) => JSON.stringify(value)).join(" | ");
  const options = schema.anyOf ?? schema.oneOf;
  if (options) return [...new Set(options.map((option) => typeName(option, depth)))].join(" | ");
  if (schema.allOf) return schema.allOf.map((part) => typeName(part, depth)).join(" & ");
  if (Array.isArray(schema.type)) return schema.type.join(" | ");
  if (schema.type === "array") {
    const inner = typeName(schema.items, depth);
    return inner.includes(" ") && !inner.startsWith("{") ? `(${inner})[]` : `${inner}[]`;
  }
  if (schema.type === "object" && schema.properties) {
    if (depth > 0) return "object";
    const required = new Set(schema.required ?? []);
    return `{\n${Object.entries(schema.properties)
      .map(([key, value]) => `  ${key}${required.has(key) ? "" : "?"}: ${typeName(value, depth + 1)};`)
      .join("\n")}\n}`;
  }
  return schema.type ?? "any";
}
function limits(schema) {
  const parts = [];
  if (schema.default !== undefined) parts.push(`Default <code>${escapeHtml(JSON.stringify(schema.default))}</code>`);
  if (schema.maxLength) parts.push(`At most ${schema.maxLength.toLocaleString("en")} characters`);
  if (schema.maxItems) parts.push(`At most ${schema.maxItems.toLocaleString("en")}`);
  if (schema.minimum !== undefined && schema.minimum > Number.MIN_SAFE_INTEGER) parts.push(`From ${schema.minimum}`);
  if (schema.maximum !== undefined && schema.maximum < Number.MAX_SAFE_INTEGER) parts.push(`Up to ${schema.maximum}`);
  return parts.join(". ");
}
function fields(title, type) {
  const schema = schemaOf(type, "input");
  const entries = Object.entries(schema.properties ?? {});
  if (entries.length === 0) return "";
  const required = new Set(schema.required ?? []);
  return `<h4>${title}</h4><dl class="fields">${entries
    .map(
      ([name, value]) =>
        `<div><dt><code>${escapeHtml(name)}</code>${required.has(name) ? "<em>required</em>" : ""}</dt><dd><code>${escapeHtml(typeName(value, 1))}</code>${limits(value) ? ` ${limits(value)}` : ""}</dd></div>`,
    )
    .join("")}</dl>`;
}

const groups = new Map();
for (const [name, endpoint] of Object.entries(endpoints)) {
  if (!groups.has(endpoint.tag)) groups.set(endpoint.tag, []);
  groups.get(endpoint.tag).push([name, endpoint]);
}

function reference() {
  const headings = [];
  const sections = [];
  let html = `<div class="filter"><label for="endpoint-filter">Find an endpoint</label><input id="endpoint-filter" type="search" placeholder="issues, POST, error" autocomplete="off" data-endpoints><output for="endpoint-filter"></output></div>\n`;
  for (const [tag, list] of groups) {
    const id = `endpoints-${tag}`;
    headings.push({ id, depth: 3, name: nameOf(tag) });
    html += `<section class="endpoints"><h3 id="${id}"><a class="anchor" href="#${id}">${nameOf(tag)}</a></h3>\n`;
    for (const [name, endpoint] of list) {
      const own = `endpoint-${slug(name.replaceAll(".", "-"))}`;
      const needs = NEEDS[endpoint.auth] ?? endpoint.auth;
      sections.push({
        id: own,
        title: endpoint.summary,
        text: `${endpoint.method} /api/v1${endpoint.path}`,
        keywords: [`${endpoint.method} ${endpoint.path}`, name],
      });
      const response = typeName(schemaOf(endpoint.response, "output"));
      html += `<details class="endpoint" id="${own}"><summary><span class="method ${endpoint.method.toLowerCase()}">${endpoint.method}</span><code>${escapeHtml(endpoint.path)}</code><span class="what">${escapeHtml(endpoint.summary)}</span></summary><div><p>Needs: ${NEEDS[endpoint.auth] ? needs.toLowerCase() : `<code>${escapeHtml(needs)}</code>`}</p>${fields("In the address", endpoint.params)}${fields("Query", endpoint.query)}${fields("Body", endpoint.body)}<h4>Answer</h4>${codeBlock(response, "ts")}</div></details>\n`;
    }
    html += "</section>\n";
  }
  return { html, headings, sections };
}

/** The same list for the Markdown copy of the page. */
export const endpointsMarkdown = () =>
  [...groups]
    .map(
      ([tag, list]) =>
        `### ${nameOf(tag)}\n\n| Endpoint | Needs | What it does |\n| --- | --- | --- |\n${list
          .map(([, e]) => `| \`${e.method} ${e.path}\` | ${NEEDS[e.auth] ?? `\`${e.auth}\``} | ${e.summary} |`)
          .join("\n")}`,
    )
    .join("\n\n");
export { FILE_ROUTES, reference };
export const endpointCount = Object.keys(endpoints).length;
