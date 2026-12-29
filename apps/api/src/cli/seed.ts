import { parseArgs } from "node:util";
import { loadConfig, loadEnvFile } from "../kernel/config.ts";
import { createContext } from "../server.ts";
import { isEmail } from "../services/customers.ts";
import { DatabaseInUse, seedDemo } from "./demo/index.ts";

const USAGE = `Usage: seed [--email you@example.com] [--password "a long password"] [--force-new-workspace]
            [--more-issues 10000]

Creates a workspace of an invented company, to look around in. Without --email the owner is demo@helix.test, and
without --password one is made up and printed once. --more-issues adds older issues to see how a full workspace feels.
Nothing that exists is changed or deleted.

The embedded database belongs to one program at a time: stop HELIX before you run this, and start it again afterwards.`;

const MIN_PASSWORD = 10;

function readOptions() {
  const { values } = parseArgs({
    options: {
      email: { type: "string" },
      password: { type: "string" },
      "force-new-workspace": { type: "boolean", default: false },
      "more-issues": { type: "string", default: "0" },
      help: { type: "boolean", default: false },
    },
  });
  if (values.email !== undefined && !isEmail(values.email))
    throw new Error(`"${values.email}" is not an email address.`);
  if (values.password !== undefined && values.password.length < MIN_PASSWORD)
    throw new Error(`The password needs at least ${MIN_PASSWORD} characters.`);
  if (!/^\d{1,6}$/.test(values["more-issues"])) throw new Error("--more-issues takes a number.");
  return values;
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

let options: ReturnType<typeof readOptions>;
try {
  options = readOptions();
} catch (error) {
  fail(`${error instanceof Error ? error.message : String(error)}\n\n${USAGE}`);
}
if (options.help) {
  console.log(USAGE);
  process.exit(0);
}

loadEnvFile();
const config = loadConfig();
const ctx = await createContext(config);
try {
  const { email, password, counts } = await seedDemo(ctx, {
    ...(options.email ? { email: options.email } : {}),
    ...(options.password ? { password: options.password } : {}),
    forceNewWorkspace: options["force-new-workspace"],
    moreIssues: Number(options["more-issues"]),
  });
  console.log(
    `Added a workspace with ${counts.issues} issues, ${counts.feedback} feedback items and ${counts.executions} executions.`,
  );
  console.log(`Sign in at ${config.publicUrl} as ${email}`);
  if (password === null) console.log("This account existed already, so its password is unchanged.");
  else if (!options.password) console.log(`Password: ${password}\nIt is not shown again.`);
} catch (error) {
  if (!(error instanceof DatabaseInUse)) throw error;
  console.error(
    `${error.message} Run the command again with --force-new-workspace to add another workspace next to them.`,
  );
  process.exitCode = 1;
} finally {
  await ctx.handle.close();
}
