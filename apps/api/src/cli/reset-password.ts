import { schema } from "@helix/db";
import { sql } from "drizzle-orm";
import { loadConfig, loadEnvFile } from "../kernel/config.ts";
import { createContext } from "../server.ts";
import { createPasswordLink } from "../services/password-links.ts";

const USAGE = `Usage: reset-password you@example.com

Prints a link with which that person chooses a new password. It works once, for a day, and signs them out everywhere
else. Nothing changes until it is used.

The embedded database belongs to one program at a time: stop HELIX before you run this, and start it again afterwards.`;

async function main(): Promise<string> {
  const [email, ...rest] = process.argv.slice(2);
  if (!email?.includes("@") || rest.length > 0) throw new Error(USAGE);
  loadEnvFile();
  const config = loadConfig();
  const ctx = await createContext(config);
  try {
    const { users } = schema;
    const [user] = await ctx.db
      .select({ id: users.id, name: users.name })
      .from(users)
      .where(sql`lower(${users.email}) = ${email.trim().toLowerCase()}`);
    if (!user) throw new Error(`Nobody uses the email address ${email} here. Check the spelling.`);
    const { url } = await createPasswordLink(ctx, null, user.id);
    return `Open this link to choose a new password for ${user.name}. It works once, for a day:\n\n  ${url}\n`;
  } finally {
    await ctx.handle.close();
  }
}

try {
  console.log(await main());
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
