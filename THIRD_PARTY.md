# Third-party code

HELIX is licensed under the Apache License 2.0 (see `LICENSE`). The packages it depends on keep their own licences.
`pnpm -r licenses list --prod` prints them. A build writes the texts for everything it contains into
`THIRD_PARTY_LICENSES.txt`, which travels with the server, the web app, the runner and the widget, and fails when a licence
does not allow that (`scripts/licenses.mjs`). This file covers code that was copied into the repository and changed.

## ObsidianUI

The application shell and the analytics components started from ObsidianUI's
[Dashboard Shell](https://www.obsidianui.dev/docs/dashboard-shell) and
[Analytics Dashboard](https://www.obsidianui.dev/docs/analytics-dashboard). They are in
`apps/web/src/components/obsidian/`, adapted to HELIX's data, tokens, keyboard handling and accessibility needs.

> MIT License
>
> Copyright (c) 2026 ObsidianUI
>
> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated
> documentation files (the "Software"), to deal in the Software without restriction, including without limitation the
> rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit
> persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the
> Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE
> WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR
> COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
> OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Agent skill

`.claude/skills/high-end-visual-design/` is a skill for coding agents from
[taste-skill](https://github.com/Leonxlnx/taste-skill), under the MIT licence quoted above, Copyright (c) 2026 Leonxlnx. It is not
part of the program.

## Company logos

The marks in `apps/web/src/components/ui/brands.tsx` belong to the companies they stand for. HELIX shows them only next to
that company's product, and is not affiliated with or endorsed by any of them. The drawings come from:

- [Simple Icons](https://github.com/simple-icons/simple-icons) 16.41.0, CC0 1.0: Anthropic, Claude Code, Cursor, GitHub,
  Model Context Protocol.
- [Lobe Icons](https://github.com/lobehub/lobe-icons) 1.107.0, MIT, Copyright (c) 2023 LobeHub: Codex, OpenAI, OpenRouter,
  Ollama.

## Fonts

Hanken Grotesk and JetBrains Mono are distributed under the SIL Open Font License 1.1, through the `@fontsource-variable`
packages.
