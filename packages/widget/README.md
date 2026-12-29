# HELIX widget

A small feedback button for any website. People describe a problem or an idea, add a screenshot or files, and see
exactly what is sent. Your team gets the report in HELIX together with the errors, requests and clicks that led to it.

- The first script is under 18 KB gzipped. The screenshot editor and the recorder load only when they are used.
- It lives in a shadow root, so your styles and its styles do not affect each other.
- It cannot break your page: every handler is guarded, and `Helix.destroy()` puts everything back.

## Install

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../../docs/images/widget-dark.webp">
  <img src="../../docs/images/widget-light.webp" alt="The feedback panel open on a web shop. A customer describes a problem and sees what will be sent.">
</picture>

Create an application in HELIX, copy its public key, and put this before `</body>`:

```html
<script src="https://helix.example.com/widget/widget.js"
        data-key="hlx_pub_…" async></script>
```

The key is meant to be public. It can only send reports. List your sites under **Allowed sites** of the application, so
other sites cannot use it.

If no button appears, look in the browser's console. The usual reason is that the site is missing from the allowed
origins. While HELIX runs on your own computer, only pages on your own computer can load it: browsers do not let a public
site reach `localhost`.

Colours, texts on the button, position, questions and everything that is captured are set in HELIX and apply without
a change to your site.

| Attribute                                           |                                                                              |
| --------------------------------------------------- | ---------------------------------------------------------------------------- |
| `data-key`                                          | Public key of the application. Leave it out to call `Helix.init()` yourself. |
| `data-host`                                         | Address of HELIX, when it differs from where the script comes from           |
| `data-environment`, `data-release`                  | Shown with every report, such as `production` and a commit id                |
| `data-user-id`, `data-user-email`, `data-user-name` | Who is signed in                                                             |
| `data-trigger="hidden"`                             | No button. Open the widget with `Helix.open()`                               |
| `data-error-sample-rate`                            | Share of page views that send errors on their own, from 0 to 1. Default 1    |

### Calls before the script has loaded

`window.Helix` accepts calls in a queue, which run in order once the widget is ready:

```html
<script>
  window.Helix = window.Helix || [];
  Helix.push(["identify", { id: "u_42", email: "ann@example.com" }]);
</script>
```

`push` keeps working afterwards, so code that uses it does not need to know whether the widget has loaded.

### With a bundler

The package is not on a registry. Make it from a checkout of HELIX, and add the file it writes to your project:

```bash
pnpm --filter @helix/widget pack --pack-destination ~/packages
pnpm add ~/packages/helix-widget-0.1.0.tgz      # in your project
```

```ts
import { Helix, init } from "@helix/widget";

init({ key: "hlx_pub_…", host: "https://helix.example.com", release: "9f2c1ab" });
Helix.open({ kind: "bug" });
```

Importing and calling it on a server does nothing. Make the package again when you update HELIX.

## SDK

| Call                                 |                                                                                                                                          |
| ------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| `init(options)`                      | Starts the widget. A second call does nothing until `destroy()`.                                                                         |
| `open({ kind, message })`            | Opens the panel. `kind` is `bug`, `feature` or `general`. `message` is a suggestion and never replaces what someone wrote.               |
| `close()`                            | Closes the panel. The text is kept.                                                                                                      |
| `identify(user)`                     | `{ id, name, email, company, plan }`, or `null` after signing out. With an email address the panel does not ask for one.                 |
| `captureException(error, { extra })` | Reports an error you caught. Does nothing when the application does not capture errors.                                                  |
| `addContext({ cartId: "c_9" })`      | Adds facts to later reports and errors. `undefined` removes one. The person sees them and can leave them out of a report.                |
| `startRecording()`                   | With "ask", opens the panel at the question; only the person can agree. With "always", resumes a stopped recording. With "off", nothing. |
| `stopRecording()`                    | Stops and discards the recording.                                                                                                        |
| `on(event, listener)`                | Returns a function that removes the listener.                                                                                            |
| `destroy()`                          | Removes the widget and restores `console`, `fetch`, `XMLHttpRequest` and `history`.                                                      |

`init` takes `key`, `host`, `environment`, `release`, `user`, `trigger`, `errorSampleRate`, `nonce` and `strings`.

| Event       | Detail                                                                                                  |
| ----------- | ------------------------------------------------------------------------------------------------------- |
| `open`      | `{ kind }`                                                                                              |
| `close`     | `{}`                                                                                                    |
| `submitted` | `{ id, kind }`                                                                                          |
| `error`     | `{ error }`. Something inside the widget failed, such as a request to HELIX. Your page is not affected. |

### Texts and languages

Every text can be replaced. Keep the `{placeholders}`:

```ts
init({
  key,
  host,
  strings: { title: "Feedback geben", send: "Senden", removeFile: "{name} entfernen" },
});
```

All names are in [`src/strings.ts`](src/strings.ts) and [`src/editor/strings.ts`](src/editor/strings.ts). The label of
the button and the privacy notice come from HELIX. The layout follows the direction of your page.

## Privacy

What is captured is decided per application in HELIX. It stays in the page until someone presses Send. Only errors are
sent on their own, and only when the application captures them.

|           | Kept in the page                                                                        | Never captured                                               |
| --------- | --------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| Console   | Last 200 messages, with values that look like passwords, tokens or card numbers removed |                                                              |
| Requests  | Last 100: method, address without query, status, duration, size                         | Headers and bodies                                           |
| Activity  | Last 50 clicks, changes and page addresses, such as `button "Pay now"`                  | What was typed or which option was chosen                    |
| Errors    | At most 20 different ones per page view, with their stack                               |                                                              |
| Recording | Last minute, only with "ask" or "always"                                                | Values of fields; password, card and similar fields entirely |

Interactions and page changes are captured while at least one of console, requests or errors is on.

**Hide parts of your page** with attributes, or with selectors in HELIX:

```html
<span data-helix-mask>Ann Lee</span>              <!-- text is replaced in recordings and activity -->
<section data-helix-block>Medical notes</section> <!-- left out completely -->
```

Masking does not apply to screenshots. A screenshot shows what the person chose to share, and the editor has a tool to
black parts out. Blacked-out pixels are gone from the image that is sent.

**Query parameters** are removed from every address, unless their name is listed in HELIX. Pictures that need theirs, such as
those behind a signed link, are therefore missing when a recording is played.

**Addresses keep their path.** A page such as `/reset/<token>` has a secret in its path, which only goes when it looks like
a known kind of credential. Do not load the widget there. A recording also keeps `data-` attributes and which boxes are ticked.

**When someone else signs in,** `identify` with another person, or with `null`, forgets what was captured before.

**Recording.** With "ask", nothing is recorded, and the recorder is not even loaded, until the person ticks the box.
With "always", the last minute stays in the page's memory and is sent only with a report, where the person can leave it
out. Browsers that send Global Privacy Control or Do Not Track are not recorded. If a masking selector in HELIX is not
valid, the widget masks all text and does not record.

**Limits.** For each application HELIX takes up to 2 GB of files and recordings in 24 hours. After that people are asked to send
their report without files.

**Unsent text** is kept in the tab's `sessionStorage` until it is sent or the tab closes. Files are not kept.

## Content Security Policy

With your HELIX address in place of `https://helix.example.com`:

```http
script-src  https://helix.example.com;
connect-src https://helix.example.com;
```

- With nonces, put `nonce="…"` on the script tag and keep `'strict-dynamic'` or the address above, because the editor
  and the recorder load later from the same place.
- `unsafe-inline`, `unsafe-eval`, `blob:` and `data:` are not needed.
- `style-src` needs nothing in browsers with constructable stylesheets (Chrome 73, Firefox 101, Safari 16.4). Older ones
  use a style element with the script's nonce.
- A `Permissions-Policy` header must allow `display-capture=(self)` for screenshots. Without it the widget offers to add
  or paste an image.
- The file changes when you update HELIX, so do not use Subresource Integrity on it.

## Try it

`demo/index.html` is a small shop whose "Pay now" button is broken on purpose. Start HELIX with `pnpm dev`, which builds the
widget as well, open the demo in a browser and enter the public key of an application. The key and address can also be in
the link: `demo/index.html?key=hlx_pub_…&host=http://localhost:4000`. The demo only loads the widget from your own
computer.

## Development

```bash
pnpm --filter @helix/widget build       # dist/, prints gzipped sizes, fails above the budget
pnpm --filter @helix/widget test
pnpm --filter @helix/widget typecheck
```

`src/helix.ts` is the public API, `src/ui` the panel, `src/diagnostics` what is captured, `src/capture.ts` and
`src/recorder.ts` the two files that load later. Import only types from `@helix/contracts`: its values would add zod to
every customer's page, and the build refuses that.
