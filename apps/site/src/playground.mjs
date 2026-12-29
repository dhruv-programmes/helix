import { icon } from "./icons.mjs";
import { escapeHtml } from "./text.mjs";

/** The working parts of two pages. Without a script they say what they would do, and the text below them stands on its own. */
const EXAMPLES = [
  "status:open priority:urgent,high -label:wontfix",
  "my urgent bugs",
  "crash created:>7d",
  "overdue features",
  'label:"needs design" is:unassigned',
];
export const query = `<div class="play needs-script" data-play="query">
<label for="play-query">Type a filter, or plain words</label>
<div class="colored"><div aria-hidden="true"></div><input id="play-query" type="text" value="${escapeHtml(EXAMPLES[0])}" autocomplete="off" autocapitalize="off" spellcheck="false"></div>
<div class="chips">${EXAMPLES.map((text) => `<button type="button">${escapeHtml(text)}</button>`).join("")}</div>
<output for="play-query"></output>
</div>\n`;

const field = (id, label, control, hint = "") =>
  `<div class="row"><label for="env-${id}">${label}</label>${control}${hint ? `<p>${hint}</p>` : ""}</div>`;
const input = (id, value = "", placeholder = "") =>
  `<input id="env-${id}" name="${id}" type="text" value="${value}" placeholder="${placeholder}" autocomplete="off" autocapitalize="off" spellcheck="false">`;
export const env = `<div class="play needs-script" data-play="env">
<form>
<fieldset class="choice"><legend>How do you run it?</legend><label><input type="radio" name="how" value="docker" checked>Docker</label><label><input type="radio" name="how" value="node">Node.js</label></fieldset>
${field("url", "Address people will use", input("url", "", "https://helix.example.com"), "Leave it empty to try HELIX on this computer.")}
<div class="row" data-when="node"><label for="env-database">Postgres address</label>${input("database", "", "postgres://helix:password@localhost:5432/helix")}<p>Leave it empty to try HELIX with its embedded database.</p></div>
<fieldset class="choice"><legend>Where do files go?</legend><label><input type="radio" name="files" value="disk" checked>A folder</label><label><input type="radio" name="files" value="aws">Amazon S3</label><label><input type="radio" name="files" value="other">Another S3 store</label></fieldset>
<div class="row" data-when="aws other"><label for="env-bucket">Bucket</label>${input("bucket", "", "helix-files")}</div>
<div class="row" data-when="aws"><label for="env-region">Region</label>${input("region", "", "eu-central-1")}</div>
<div class="row" data-when="other"><label for="env-endpoint">Endpoint</label>${input("endpoint", "", "https://storage.example.com")}</div>
<label class="tick"><input type="checkbox" name="private">Webhooks, AI models or GitHub Enterprise are on a private network</label>
</form>
<div class="made"></div>
<template id="env-code"><figure class="code"><figcaption><code>.env</code></figcaption><button type="button" data-copy aria-label="Copy .env">${icon("copy")}${icon("check")}</button><pre tabindex="0"><code class="lines"></code></pre></figure></template>
<p class="aside">Secrets are made in your browser and are sent nowhere. <button type="button" data-again>Make new ones</button></p>
</div>\n`;
