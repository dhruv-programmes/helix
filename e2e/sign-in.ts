import { type FullConfig, request } from "@playwright/test";
import { DEMO } from "./demo.ts";

/** Signs in once. Signing in is limited per minute, and has a test of its own. */
export default async function signIn(config: FullConfig): Promise<void> {
  const { baseURL, storageState } = config.projects[0]?.use ?? {};
  const context = await request.newContext({ baseURL, extraHTTPHeaders: { origin: baseURL as string } });
  const response = await context.post("/api/v1/auth/login", { data: DEMO });
  if (!response.ok()) throw new Error(`Could not sign in: ${await response.text()}`);
  await context.storageState({ path: storageState as string });
  await context.dispose();
}
