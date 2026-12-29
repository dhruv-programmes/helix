import type { FeedbackKind } from "@helix/contracts";
import type { Chunks } from "../chunks.ts";
import { type FeedbackParts, type RequestError, requestError } from "../client.ts";
import type { ImageSource } from "../editor/editor.ts";
import { cleanups, listen, type Report } from "../guard.ts";
import type { RecordingControl } from "../recording/control.ts";
import { fill, type HelixStrings } from "../strings.ts";
import { buildSubmission, createSubmissionId } from "../submission.ts";
import type { HelixOptions, OpenOptions, PublicConfig, Snapshot } from "../types.ts";
import { CROSS, createAttachments } from "./attachments.ts";
import { createDisclosure } from "./disclosure.ts";
import { createButton, createDom, formatBytes, icon, trapTab } from "./dom.ts";
import { createDraftStore } from "./draft.ts";
import { createCustomFields, createField, type Field, optionalLabel } from "./fields.ts";
import type { Shell } from "./shell.ts";

const ICONS = {
  camera: "M3 6h3l1.5-2h5L14 6h3v10H3zM10 8a3 3 0 1 0 0 6 3 3 0 0 0 0-6Z",
  clip: "M14 7l-5.5 5.5a1.5 1.5 0 0 0 2 2L16 9a3.5 3.5 0 0 0-5-5L5 10a5 5 0 0 0 7 7l4-4",
  check: "M4 10.5 8 14.5 16 6",
};
const IMAGE_TYPES = "image/png,image/jpeg,image/webp";

interface PanelOptions {
  shell: Shell;
  config: PublicConfig;
  strings: HelixStrings;
  options: HelixOptions;
  loadCapture: Chunks["capture"];
  /** Null when recording is off, or the person opted out of tracking. */
  recording: RecordingControl | null;
  takeSnapshot: () => Snapshot;
  send: (parts: FeedbackParts) => Promise<{ id: string }>;
  onOpen: (kind: FeedbackKind) => void;
  onClose: () => void;
  onSubmitted: (result: { id: string; kind: FeedbackKind }) => void;
  report: Report;
}

export function createPanel(deps: PanelOptions) {
  const { shell, config, strings, options, recording, report } = deps;
  const h = createDom(report);
  const stop = cleanups(report);
  const store = createDraftStore(options.key);
  const firstKind = config.kinds[0] ?? "general";
  const canCapture = typeof navigator.mediaDevices?.getDisplayMedia === "function";

  let kind: FeedbackKind = firstKind;
  let snapshot: Snapshot = deps.takeSnapshot();
  let sending = false;
  let returnFocus: HTMLElement | null = null;
  let includeRecording = config.recording === "always";
  /** One id per content: repeating a failed send reuses it, so the server stores the report once. */
  let attempt: { id: string; content: string } | null = null;
  /** Something that went wrong while the panel was closed. */
  let notice = "";

  /* Message and kind */
  const messageLabel = h("label", {});
  const message = h("textarea", { name: "message", maxlength: 20_000, dir: "auto", rows: 4 });
  const status = h("div", { class: "status", role: "status", "aria-live": "polite" });
  const kinds = h(
    "fieldset",
    { class: "kinds", hidden: config.kinds.length < 2 },
    h("legend", { class: "sr" }, strings.kindLabel),
    ...config.kinds.map((value) =>
      h(
        "label",
        { class: "pick" },
        h("input", {
          type: "radio",
          name: "helix-kind",
          value,
          checked: value === kind,
          onchange: () => {
            setKind(value);
            changed();
          },
        }),
        h("span", {}, strings[value]),
      ),
    ),
  );

  /* Screenshot and files */
  const attachments = createAttachments({
    h,
    strings,
    onEdit: (current) => markUp(current, strings.imageUnreadable),
    onChange: () => disclosure.refresh(),
    onProblem: (problem) => say(problem, true),
  });
  const imageInput = h("input", {
    type: "file",
    accept: IMAGE_TYPES,
    hidden: true,
    onchange: async () => {
      const file = imageInput.files?.[0];
      // Cleared so that choosing the same file again fires another change event.
      imageInput.value = "";
      if (file) await markUp(file, strings.imageUnreadable);
    },
  });
  const fileInput = h("input", {
    type: "file",
    multiple: true,
    hidden: true,
    onchange: () => {
      attachments.add([...(fileInput.files ?? [])]);
      fileInput.value = "";
    },
  });
  const tool = (path: string, label: string, onclick: () => unknown) =>
    createButton(h, {}, onclick, icon(path), h("span", {}, label));
  const screenshotButton = tool(ICONS.camera, canCapture ? strings.screenshot : strings.addImage, () =>
    canCapture ? takeScreenshot() : imageInput.click(),
  );
  const imageButton = tool(ICONS.camera, strings.addImage, () => imageInput.click());
  imageButton.hidden = true;
  const composer = h(
    "div",
    { class: "composer" },
    message,
    (config.screenshots || config.attachments) &&
      h(
        "div",
        { class: "row" },
        config.screenshots && screenshotButton,
        config.screenshots && imageButton,
        config.attachments && tool(ICONS.clip, strings.attach, () => fileInput.click()),
        imageInput,
        fileInput,
      ),
  );
  const messageField = createField(h, { label: messageLabel, control: message, required: true, box: composer });

  /* Custom fields and email */
  const custom = createCustomFields(h, strings, config.customFields);
  const emailRequired = config.askEmail === "required";
  const emailField = createField(h, {
    label: optionalLabel(h, strings, strings.email, emailRequired),
    control: h("input", { type: "email", name: "email", autocomplete: "email", maxlength: 320, spellcheck: "false" }),
    required: emailRequired,
    help: strings.emailHelp,
  });

  /* Recording */
  const recordInput = h("input", {
    type: "checkbox",
    name: "helix-recording",
    onchange: async () => {
      if (config.recording === "always") {
        includeRecording = recordInput.checked;
        disclosure.refresh();
      } else if (!recordInput.checked) recording?.stop();
      else await recording?.start();
    },
  });
  const recordTitle = h("span");
  const recordHelp = h("span", { class: "note" });
  const recordRow = h("label", { class: "check", hidden: true }, recordInput, recordTitle, recordHelp);

  /** Called whenever recording starts, stops or, with `failed`, turns out to be impossible here. */
  function renderRecording(failed = false) {
    if (failed && config.recording === "ask") {
      notice = strings.recordFailed;
      if (isOpen()) say(notice, true);
    }
    const since = recording?.since() ?? null;
    const always = config.recording === "always";
    recordRow.hidden = !recording || (always && since === null);
    recordInput.checked = always ? includeRecording : since !== null;
    const text = always ? "recordAlways" : since === null ? "recordAsk" : "recordOn";
    const time = new Intl.DateTimeFormat(undefined, { timeStyle: "short" }).format(since ?? 0);
    recordTitle.textContent = fill(strings[text], { time });
    recordHelp.textContent = strings[`${text}Help`];
    disclosure.refresh();
  }
  const sendsRecording = () =>
    (recording?.since() ?? null) !== null && (config.recording === "ask" || includeRecording);

  /* What will be sent */
  const build = (recorded: { startedAt: number; durationMs: number } | null, submissionId: string) =>
    buildSubmission({
      submissionId,
      kind,
      message: message.value,
      user: snapshot.user,
      email: emailField.row.hidden ? "" : emailField.control.value,
      environment: snapshot.environment,
      customFields: custom.read(),
      diagnostics: disclosure.diagnostics(),
      recording: recorded,
    });
  const disclosure = createDisclosure({
    h,
    strings,
    preview: () => {
      const since = recording?.since() ?? null;
      const recorded = sendsRecording() && since !== null ? { startedAt: since, durationMs: Date.now() - since } : null;
      const screenshot = attachments.screenshot();
      const parts = attachments.files().map((file) => `+ ${file.name} (${formatBytes(file.size)})`);
      if (screenshot) parts.unshift(`+ ${strings.screenshotName} (${formatBytes(screenshot.blob.size)})`);
      return { payload: build(recorded, attempt?.id ?? "…"), parts };
    },
  });

  /* Layout */
  const sendButton = h("button", { type: "submit", class: "primary" }, strings.send);
  const form = h(
    "form",
    {
      novalidate: true,
      oninput: () => changed(),
      onsubmit: (event: Event) => {
        event.preventDefault();
        return submit();
      },
    },
    h(
      "div",
      { class: "body" },
      kinds,
      messageField.row,
      attachments.list,
      ...custom.items.map(({ field }) => field.row),
      emailField.row,
      recordRow,
      config.privacy.notice && h("span", { class: "note" }, config.privacy.notice),
      disclosure.element,
    ),
    h("footer", {}, status, sendButton),
  );
  const doneTitle = h("p", { tabindex: -1 }, strings.sentTitle);
  const done = h(
    "div",
    { class: "done", hidden: true },
    icon(ICONS.check),
    doneTitle,
    h(
      "div",
      { class: "row" },
      createButton(h, { class: "primary" }, () => close(true), strings.close),
      createButton(
        h,
        { class: "plain" },
        () => {
          showForm();
          message.focus();
        },
        strings.sentAnother,
      ),
    ),
  );
  const panel = h(
    "div",
    {
      class: `panel${shell.left ? " left" : ""}`,
      role: "dialog",
      "aria-modal": "true",
      "aria-labelledby": "helix-title",
      onkeydown: (event: KeyboardEvent) => {
        // While an input method is composing, Escape and Enter belong to it.
        if (event.isComposing) return;
        trapTab(panel, event);
        if (event.key === "Escape") {
          event.preventDefault();
          close(true);
        }
        if (event.key === "Enter" && (event.ctrlKey || event.metaKey) && !form.hidden) {
          event.preventDefault();
          return submit();
        }
      },
      onpaste: (event: ClipboardEvent) => {
        const pasted = [...(event.clipboardData?.files ?? [])];
        // Spreadsheets put a picture next to the copied text. The text is what was meant.
        if (pasted.length === 0 || event.clipboardData?.types.includes("text/plain")) return;
        event.preventDefault();
        return receive(pasted, true);
      },
      // Always handled, because dropping a file next to the target would make the browser leave the page.
      ondragover: (event: DragEvent) => {
        event.preventDefault();
        setDropping(config.attachments || config.screenshots);
      },
      ondragleave: (event: DragEvent) => {
        // Also fires when moving onto something inside the panel.
        if (!panel.contains(event.relatedTarget as Node | null)) setDropping(false);
      },
      ondrop: (event: DragEvent) => {
        event.preventDefault();
        setDropping(false);
        return receive([...(event.dataTransfer?.files ?? [])], false);
      },
    },
    h(
      "header",
      {},
      h("h2", { id: "helix-title" }, strings.title),
      createButton(h, { "aria-label": strings.close }, () => close(false), icon(CROSS)),
    ),
    form,
    done,
  );
  const scrim = h("div", { class: "scrim", onclick: () => close(false) });

  /* Behaviour */
  const isOpen = () => panel.hasAttribute("data-open");

  const setDropping = (dropping: boolean) => composer.toggleAttribute("data-drop", dropping);

  function say(text: string, isProblem = false) {
    status.textContent = text;
    status.dataset.tone = isProblem ? "error" : "info";
  }

  function setKind(next: FeedbackKind) {
    kind = next;
    messageLabel.textContent = strings[`${kind}Label`];
    message.placeholder = strings[`${kind}Example`];
    for (const input of kinds.querySelectorAll("input")) input.checked = input.value === kind;
  }

  function changed() {
    store.write({ kind, message: message.value, email: emailField.control.value, fields: custom.read() });
    disclosure.refresh();
  }

  async function receive(files: File[], pasted: boolean) {
    // A pasted picture is nearly always a screenshot, so it can be marked up.
    const asScreenshot = config.screenshots && !attachments.screenshot() && (pasted || !config.attachments);
    const image = asScreenshot && files.find((file) => IMAGE_TYPES.includes(file.type || "none"));
    if (config.attachments) attachments.add(files.filter((file) => file !== image));
    if (image) await markUp(image, strings.imageUnreadable);
  }

  async function takeScreenshot() {
    say("");
    shell.setCapturing(true);
    // Loads while the browser asks for permission, because Safari only allows that question right after a click.
    // If it cannot load, markUp runs into the same problem and says so.
    deps.loadCapture().catch(report);
    let stream: MediaStream | null = null;
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({
        video: true,
        audio: false,
        preferCurrentTab: true,
        selfBrowserSurface: "include",
      } as DisplayMediaStreamOptions);
      await markUp(stream, strings.screenshotFailed);
    } catch (error) {
      const declined = (error as Error | null)?.name === "NotAllowedError";
      if (!declined) report(error);
      imageFailed(declined ? strings.screenshotDeclined : strings.screenshotFailed);
    } finally {
      shell.setCapturing(false);
      for (const track of stream?.getTracks() ?? []) track.stop();
    }
  }

  function imageFailed(problem: string) {
    imageButton.hidden = false;
    say(problem, true);
  }

  /** Opens the editor on a new picture, or again on one that already has marks. */
  async function markUp(source: ImageSource, problem: string) {
    try {
      const { openEditor } = await deps.loadCapture();
      const edited = await openEditor(source, {
        root: shell.root,
        frame: shell.frame,
        strings: options.strings ?? {},
        nonce: options.nonce,
        onImage: () => {
          shell.setCapturing(false);
          panel.inert = true;
        },
        report,
      });
      if (edited) {
        attachments.setScreenshot(edited);
        imageButton.hidden = true;
        say("");
      }
    } catch (error) {
      report(error);
      imageFailed(problem);
    } finally {
      panel.inert = false;
      message.focus();
    }
  }

  /** Marks every problem, moves to the first one and says whether the form can be sent. */
  function validate(): boolean {
    const problems: [Field, string | null][] = [
      [messageField, message.value.trim() ? null : strings.needMessage],
      ...custom.items.map(({ definition, field }): [Field, string | null] => {
        const missing = definition.required && !(definition.key in custom.read());
        return [field, missing ? fill(strings.needField, { label: definition.label }) : null];
      }),
    ];
    if (!emailField.row.hidden) {
      const email = emailField.control.value.trim();
      const missing = !email && emailRequired ? strings.needEmail : null;
      problems.push([emailField, email && !/^\S+@\S+\.\S+$/.test(email) ? strings.badEmail : missing]);
    }
    for (const [field, problem] of problems) field.setProblem(problem);
    const first = problems.find(([, problem]) => problem);
    first?.[0].control.focus();
    return !first;
  }

  function setSending(next: boolean) {
    sending = next;
    form.setAttribute("aria-busy", String(next));
    // Not "disabled": that would drop the keyboard focus.
    sendButton.setAttribute("aria-disabled", String(next));
    if (next) sendButton.textContent = strings.sending;
  }

  function failed(error: unknown) {
    const { reason, message: detail } = error as RequestError;
    const texts: Partial<Record<RequestError["reason"], string>> = {
      offline: strings.offline,
      too_large: strings.failedTooLarge,
      rate_limited: strings.failedRateLimited,
      rejected: fill(strings.failedRejected, { reason: detail }),
    };
    sendButton.textContent = strings.retry;
    say(texts[reason] ?? strings.failed, true);
  }

  async function submit() {
    if (sending || !validate()) return;
    if (navigator.onLine === false) return failed(requestError("offline", "The browser is offline"));
    const sentKind = kind;
    setSending(true);
    say(strings.sending);
    try {
      const recorded = sendsRecording() ? await recording?.export() : null;
      const files = [...attachments.files()];
      const screenshot = attachments.screenshot()?.blob ?? null;
      const parts = [...files.map((file) => [file.name, file.size]), screenshot?.size];
      const fingerprint = JSON.stringify([kind, message.value.trim(), emailField.control.value, custom.read(), parts]);
      if (attempt?.content !== fingerprint) attempt = { id: createSubmissionId(), content: fingerprint };
      const payload = build(
        recorded ? { startedAt: recorded.startedAt, durationMs: recorded.durationMs } : null,
        attempt.id,
      );
      const { id } = await deps.send({ payload, screenshot, files, recording: recorded?.blob ?? null });
      setSending(false);
      succeeded();
      deps.onSubmitted({ id, kind: sentKind });
    } catch (error) {
      setSending(false);
      failed(error);
      report(error);
    }
  }

  function succeeded() {
    store.clear();
    attempt = null;
    message.value = "";
    custom.write({});
    attachments.clear();
    disclosure.reset();
    // The person agreed to a recording for this report, not for the next one.
    if (config.recording === "ask") recording?.stop();
    includeRecording = config.recording === "always";
    form.hidden = true;
    done.hidden = false;
    say("");
    if (isOpen()) doneTitle.focus();
  }

  function showForm() {
    done.hidden = true;
    form.hidden = false;
    refresh();
  }

  /** Looks at the page again. Until the next time, this is what is shown and what is sent. */
  function refresh() {
    snapshot = deps.takeSnapshot();
    emailField.row.hidden = config.askEmail === "off" || Boolean(snapshot.user?.email);
    disclosure.show(snapshot);
    renderRecording();
  }

  function open(request: OpenOptions = {}, instant = false) {
    if (!isOpen()) {
      const active = shell.root.activeElement ?? document.activeElement;
      returnFocus = active instanceof HTMLElement && active !== document.body ? active : null;
      shell.sync();
      if (!sending) {
        refresh();
        if (!form.hidden) {
          sendButton.textContent = strings.send;
          say(notice, true);
          notice = "";
        }
      }
    }
    if (request.kind && config.kinds.includes(request.kind)) setKind(request.kind);
    if (request.message && !message.value.trim()) message.value = request.message.slice(0, 20_000);
    if (request.kind || request.message) changed();
    panel.classList.toggle("alone", Boolean(shell.launcher.hidden));
    panel.toggleAttribute("data-instant", instant);
    panel.toggleAttribute("data-open", true);
    shell.launcher.setAttribute("aria-expanded", "true");
    (form.hidden ? doneTitle : message).focus();
    deps.onOpen(kind);
  }

  function close(instant: boolean) {
    if (!isOpen()) return;
    const hadFocus = shell.root.activeElement !== null;
    panel.toggleAttribute("data-instant", instant);
    panel.toggleAttribute("data-open", false);
    shell.launcher.setAttribute("aria-expanded", "false");
    if (hadFocus) {
      const target = returnFocus?.isConnected ? returnFocus : shell.launcher;
      target.focus({ preventScroll: true });
    }
    if (form.hidden) showForm();
    deps.onClose();
  }

  const draft = store.read();
  setKind(draft && config.kinds.includes(draft.kind) ? draft.kind : firstKind);
  message.value = draft?.message ?? "";
  emailField.control.value = draft?.email ?? "";
  custom.write(draft?.fields ?? {});
  shell.frame.append(panel, scrim);

  stop.add(
    listen(window, "offline", report, () => {
      if (isOpen() && !form.hidden) say(strings.offline, true);
    }),
  );
  stop.add(
    listen(window, "online", report, () => {
      if (isOpen() && !form.hidden && status.textContent === strings.offline) say(strings.online);
    }),
  );

  return { open, close, isOpen, renderRecording, destroy: stop.run };
}
export type Panel = ReturnType<typeof createPanel>;
