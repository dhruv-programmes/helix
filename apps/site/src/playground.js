// The working examples in the documentation. The filter tester uses HELIX's own parser, so it cannot disagree with it.
import { FILTER_FIELDS, parseQuery, understand } from "@helix/search";

const span = (kind, text) => {
  const made = document.createElement("span");
  if (kind) made.className = `t-${kind}`;
  made.textContent = text;
  return made;
};
const KIND = { field: "name", value: "string", operator: "punctuation" };
function colored(text) {
  const parts = [];
  let at = 0;
  for (const { kind, start, end } of parseQuery(text).tokens) {
    parts.push(text.slice(at, start), span(KIND[kind], text.slice(start, end)));
    at = end;
  }
  return [...parts, text.slice(at)];
}

const queryPlay = document.querySelector('[data-play="query"]');
if (queryPlay) {
  const input = queryPlay.querySelector("input");
  const shadow = queryPlay.querySelector(".colored div");
  const output = queryPlay.querySelector("output");
  const every = Object.values(FILTER_FIELDS).flat();
  const names = {
    issue: "issues",
    feedback: "feedback",
    execution: "agent runs",
    pull_request: "pull requests",
    customer: "customers",
  };
  const OP = { eq: "is", gt: "is after or above", gte: "is at least", lt: "is before or below", lte: "is at most" };
  const labelOf = (field, value) => {
    const known = every.filter(({ name }) => name === field).flatMap(({ values }) => values ?? []);
    return (
      known.find((each) => each.value === value.toLowerCase() || each.aliases?.includes(value.toLowerCase()))?.label ??
      value
    );
  };
  const line = (head, ...rest) => {
    const row = document.createElement("div");
    const strong = document.createElement("strong");
    strong.textContent = head;
    row.append(strong, " ", ...rest);
    return row;
  };
  const draw = () => {
    shadow.replaceChildren(...colored(input.value));
    shadow.scrollLeft = input.scrollLeft;
    const text = input.value;
    const rows = [];
    // Names of people, projects and labels are only known inside a workspace.
    const nobody = () => [];
    const plain = understand(text, {
      me: "you",
      now: Date.now(),
      resolve: { user: nobody, project: nobody, label: nobody, customer: nobody, agent: nobody },
    });
    if (plain) {
      const code = document.createElement("code");
      code.append(...colored(plain.query));
      rows.push(line("Read as", code), line("In words", plain.explanation));
    }
    const parsed = parseQuery(plain?.query ?? text);
    for (const { field, values, negated, op } of parsed.filters) {
      const known = every.find(({ name }) => name === field);
      const where = Object.entries(FILTER_FIELDS)
        .filter(([, fields]) => fields.some(({ name }) => name === field))
        .map(([type]) => names[type] ?? type);
      const words = `${negated ? "is not" : OP[op]} ${values.map((value) => labelOf(field, value)).join(" or ")}`;
      const where_ = document.createElement("small");
      where_.textContent = `for ${where.join(", ")}`;
      rows.push(line(known?.label ?? field, words, " ", where_));
    }
    if (parsed.text) rows.push(line("Search for", `“${parsed.text}”`));
    if (rows.length === 0) rows.push(line("Nothing yet", "An empty filter shows everything."));
    output.replaceChildren(...rows);
  };
  input.addEventListener("input", draw);
  input.addEventListener("scroll", () => {
    shadow.scrollLeft = input.scrollLeft;
  });
  for (const button of queryPlay.querySelectorAll(".chips button"))
    button.addEventListener("click", () => {
      input.value = button.textContent;
      draw();
      input.focus();
    });
  draw();
}

const envPlay = document.querySelector('[data-play="env"]');
if (envPlay) {
  const form = envPlay.querySelector("form");
  const made = envPlay.querySelector(".made");
  const random = (bytes) =>
    [...crypto.getRandomValues(new Uint8Array(bytes))].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  const fresh = () => ({ password: random(24), key: random(32), token: random(16) });
  let secrets = fresh();
  const draw = () => {
    const data = Object.fromEntries(new FormData(form));
    for (const row of form.querySelectorAll("[data-when]")) {
      const when = row.dataset.when.split(" ");
      row.hidden = !when.includes(data.how) && !when.includes(data.files);
    }
    const lines = [];
    const add = (name, value, comment) => {
      if (comment) lines.push([`# ${comment}`]);
      lines.push([name, value]);
    };
    if (data.how === "docker") add("POSTGRES_PASSWORD", secrets.password, "Password of the bundled database");
    else if (data.database.trim()) add("DATABASE_URL", data.database.trim());
    let url = data.url.trim().replace(/\/+$/, "");
    if (url && !/^https?:\/\//.test(url)) url = `https://${url}`;
    if (url) {
      add("PUBLIC_URL", url, "Where people reach HELIX");
      if (url.startsWith("https:")) add("TRUST_PROXY", "1", "One reverse proxy in front of HELIX");
      add("SETUP_TOKEN", secrets.token, "HELIX asks for this when the first person signs up");
    }
    add("HELIX_SECRET_KEY", secrets.key, "Encrypts stored credentials. Back it up with the database");
    if (data.files !== "disk") {
      add("STORAGE_URL", `s3://${data.bucket.trim() || "helix-files"}`, "Files go to a bucket");
      if (data.files === "aws") add("S3_REGION", data.region.trim() || "us-east-1");
      else add("S3_ENDPOINT", data.endpoint.trim() || "https://storage.example.com");
      add("S3_ACCESS_KEY_ID", "");
      add("S3_SECRET_ACCESS_KEY", "");
    }
    if (data.private) add("ALLOW_PRIVATE_NETWORK", "true", "Calls to addresses on your own network are allowed");
    const code = made.querySelector("code.lines");
    code.replaceChildren(
      ...lines.flatMap(([name, value]) => {
        const row = document.createElement("span");
        row.className = "line";
        if (value === undefined) row.append(span("comment", name));
        else row.append(span("name", name), span("punctuation", "="), value);
        return [row, "\n"];
      }),
    );
  };
  const figure = document.querySelector("template#env-code")?.content.cloneNode(true);
  made.append(figure);
  const button = made.querySelector("[data-copy]");
  button.addEventListener("click", async () => {
    await navigator.clipboard.writeText(made.querySelector("code.lines").textContent);
    button.dataset.state = "done";
    setTimeout(() => delete button.dataset.state, 1600);
  });
  form.addEventListener("input", draw);
  form.addEventListener("submit", (event) => event.preventDefault());
  envPlay.querySelector("[data-again]").addEventListener("click", () => {
    secrets = fresh();
    draw();
  });
  draw();
}
