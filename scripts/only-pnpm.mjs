// HELIX is pnpm-only. Fail early instead of leaving a competing lockfile behind.
const agent = process.env.npm_config_user_agent ?? "";
if (!agent.startsWith("pnpm/")) {
  console.error("\nHELIX uses pnpm exclusively. Run: pnpm install");
  console.error("https://pnpm.io/installation says how to get pnpm, without another package manager.\n");
  process.exit(1);
}
