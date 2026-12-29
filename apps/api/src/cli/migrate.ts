import { createDatabase, MIGRATIONS_FOLDER } from "@helix/db";
import { loadConfig, loadEnvFile } from "../kernel/config.ts";

loadEnvFile();
const handle = await createDatabase(loadConfig().databaseUrl);
await handle.migrate(MIGRATIONS_FOLDER);
await handle.close();
console.log("Database is up to date.");
