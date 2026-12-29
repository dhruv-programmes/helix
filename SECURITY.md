# Security

## Report a problem

Please do not open a public issue. Use [Report a vulnerability](https://github.com/dhruv-programmes/helix/security/advisories/new), which only
the maintainer can read. Say which version or commit, what an attacker can do, and how to repeat it.

HELIX is maintained by one person in their spare time. You will get an answer as soon as possible, and credit in the fix if you want it.

## What is supported

The latest commit on `main`. There are no older versions with fixes of their own yet.

## What counts

Reading or changing another workspace, getting around a role or a token's scope, running code on the server, getting a secret out
of HELIX, a script that runs in someone else's browser, and an agent writing evidence it may not write.

## Known limits

These are choices, not secrets. Ideas for doing better are welcome as ordinary issues.

- **An agent runs as the person who started the runner.** HELIX is not a sandbox. Use a separate account, a container or a virtual
  machine if the people who use your HELIX should not have a shell there. [apps/runner](apps/runner/README.md) says what each agent is held to.
- **Checks run code the agent wrote,** with the network, on the runner's machine.
- **Text from customers can try to steer an agent.** HELIX marks it as untrusted, which helps and is no guarantee.
- **The widget's key is public.** Anyone who has it can send reports from allowed origins. Limits per address, per application and per
  day keep that within bounds.
- **Set `SETUP_TOKEN` before you put a new instance on the internet.** Otherwise whoever opens it first owns it.
