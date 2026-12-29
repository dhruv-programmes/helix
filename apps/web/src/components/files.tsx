import type { FileLink } from "@helix/contracts";
import {
  Download,
  FileArchive,
  FileCode,
  FileImage,
  FileMusic,
  FilePlay,
  FileSpreadsheet,
  FileText,
  Paperclip,
  RotateCw,
  X,
} from "lucide-react";
import type { CSSProperties, MouseEvent, ReactNode } from "react";
import { attach, type TrayFile, takeAway, tryAgain, useTray } from "@/data/tray.ts";
import { chooseFiles, endingOf, sizeIn } from "@/lib/files.ts";
import { fileUrl } from "@/lib/upload.ts";
import { cn } from "@/lib/utils.ts";
import { openPictures, shownFrom } from "./lightbox.tsx";
import { IconButton } from "./ui/basics.tsx";

/** Kinds of files have colours of their own, as labels do: they are recognised before the name is read. */
const KINDS: [RegExp, typeof FileText, string][] = [
  [/^(PDF|DOCX?|ODT|RTF|PAGES|PPTX?|KEY|ODP)$/, FileText, "bg-(--hx-file-red)"],
  [/^(CSV|TSV|XLSX?|ODS|NUMBERS)$/, FileSpreadsheet, "bg-(--hx-file-green)"],
  [/^(ZIP|GZ|TGZ|TAR|RAR|7Z|BZ2|XZ|ZST)$/, FileArchive, "bg-(--hx-file-amber)"],
  [/^(PNG|JPE?G|GIF|WEBP|SVG|HEIC|HEIF|AVIF|BMP|TIFF?|ICO|PSD)$/, FileImage, "bg-(--hx-file-violet)"],
  [/^(MP4|MOV|WEBM|MKV|AVI|M4V)$/, FilePlay, "bg-(--hx-file-violet)"],
  [/^(MP3|WAV|OGG|M4A|FLAC|AAC)$/, FileMusic, "bg-(--hx-file-violet)"],
  [
    /^([CM]?[JT]SX?|JSONL?|HAR|HTML?|S?CSS|XML|YA?ML|TOML|PY|RB|GO|RS|JAVA|KT|C|CPP|H|CS|PHP|SH|PS1|SQL|DIFF|PATCH)$/,
    FileCode,
    "bg-(--hx-file-blue)",
  ],
];
function Badge({ name, children }: { name: string; children?: ReactNode }) {
  const ending = endingOf(name);
  const [, Icon, colour] = KINDS.find(([pattern]) => pattern.test(ending)) ?? [null, FileText, "bg-(--hx-file-grey)"];
  return (
    <span className={cn("grid size-9 shrink-0 place-items-center rounded-lg text-white", colour)}>
      {children ?? <Icon aria-hidden className="size-[18px]" strokeWidth={1.75} />}
    </span>
  );
}
const describe = (name: string, note: string) => [endingOf(name) || "File", note].filter(Boolean).join(" · ");

const CARD =
  "flex h-[52px] min-w-0 items-center gap-2.5 rounded-xl bg-hover pr-3 pl-2 shadow-[inset_0_0_0_1px_var(--hx-line)]";
const Lines = ({ name, children }: { name: string; children: ReactNode }) => (
  <span className="min-w-0 flex-1 text-xs leading-4">
    <span className="block truncate font-medium text-ink">{name}</span>
    <span className="block truncate text-subtle tabular-nums">{children}</span>
  </span>
);

/* ── In a text that was sent ── */

/** A file to download. */
export function FileCard({ href, name, note }: { href: string; name: string; note: string }) {
  return (
    <a
      href={href}
      download={name}
      title={name}
      className={cn(
        CARD,
        "group/file text-left font-normal! no-underline! transition-[background-color,scale] hover:bg-active active:scale-[0.985]",
      )}
    >
      <Badge name={name} />
      <Lines name={name}>{describe(name, note)}</Lines>
      <Download
        aria-hidden
        className="size-4 shrink-0 text-muted opacity-0 transition-opacity group-hover/file:opacity-100 group-focus-visible/file:opacity-100 pointer-coarse:opacity-100"
      />
    </a>
  );
}
/** Cards side by side, as wide as an album. */
export const FILE_GRID = "grid w-full max-w-[480px] grid-cols-[repeat(auto-fill,minmax(min(100%,200px),1fr))] gap-1.5";
/** A file in the middle of a sentence. */
export const FileMention = ({ file }: { file: FileLink }) => (
  <a href={fileUrl(file.id)} download={file.name} data-tip={file.note || undefined} className="hx-file">
    <Paperclip aria-hidden />
    {file.name}
  </a>
);

/** An edge for white pictures on a white page and black ones on a black page. */
const EDGE =
  "after:pointer-events-none after:absolute after:inset-0 after:rounded-[inherit] after:shadow-[inset_0_0_0_1px_var(--hx-picture-edge)]";

function Tile({
  file,
  among,
  label = `Open ${file.name}`,
  className,
  style,
  children,
}: {
  file: FileLink;
  label?: string;
  /** All pictures of the text, to go through them. */
  among: readonly FileLink[];
  className?: string;
  style?: CSSProperties;
  children?: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      onClick={() =>
        openPictures(
          among.map(shownFrom),
          among.findIndex(({ id }) => id === file.id),
        )
      }
      style={style}
      className={cn(
        "relative block cursor-zoom-in overflow-hidden bg-sunken transition-[filter] focus-visible:-outline-offset-2 hover:brightness-[0.94]",
        className,
      )}
    >
      <img
        src={fileUrl(file.id)}
        alt=""
        draggable={false}
        loading="lazy"
        decoding="async"
        className="size-full object-cover object-left-top"
      />
      {children}
    </button>
  );
}
/**
 * One picture, in its own shape. Its place is known before it has loaded, so nothing jumps. The text it is in says how
 * large pictures get (--hx-picture-height and --hx-picture-width in tokens.css); only a very long one is cut off below.
 */
export function PictureButton({ file, among }: { file: FileLink; among: readonly FileLink[] }) {
  const size = sizeIn(file.note);
  const shape = size ? size.width / size.height : 0;
  return (
    <Tile
      file={file}
      among={among}
      className={cn("my-1 max-h-(--hx-picture-height) max-w-full rounded-xl", EDGE)}
      style={
        size
          ? {
              width: `min(${size.width}px, var(--hx-picture-width), var(--hx-picture-height) * ${shape.toFixed(4)})`,
              minWidth: Math.min(size.width, 140),
              aspectRatio: shape,
            }
          : { width: "fit-content" }
      }
    />
  );
}

/** How much of its width a picture gets beside another one. Phones would be slivers, and banners would leave no room. */
const share = (file: FileLink) => {
  const size = sizeIn(file.note);
  return size ? Math.min(1.8, Math.max(0.65, size.width / size.height)) : 1.3;
};
const MOST = 4;
/** Several pictures as one block with straight edges. The last one says how many more there are. */
function Album({ pictures, among }: { pictures: readonly FileLink[]; among: readonly FileLink[] }) {
  const tiles = pictures.slice(0, MOST);
  const more = pictures.length - tiles.length;
  const [first, second] = tiles;
  const layout =
    tiles.length === 2 && first && second
      ? { aspectRatio: "12 / 5", gridTemplateColumns: `${share(first)}fr ${share(second)}fr` }
      : tiles.length === 3
        ? { aspectRatio: "9 / 5", gridTemplateColumns: "3fr 2fr", gridTemplateRows: "1fr 1fr" }
        : { aspectRatio: "8 / 5", gridTemplateColumns: "1fr 1fr", gridTemplateRows: "1fr 1fr" };
  return (
    <div
      style={layout}
      className={cn("relative grid w-full max-w-[480px] gap-0.5 overflow-hidden rounded-xl bg-line-strong", EDGE)}
    >
      {tiles.map((file, i) => (
        <Tile
          key={file.id}
          file={file}
          among={among}
          {...(more > 0 && i === MOST - 1 ? { label: `Open ${file.name} and ${more} more` } : {})}
          className={cn("min-h-0 min-w-0", tiles.length === 3 && i === 0 && "row-span-2")}
        >
          {more > 0 && i === MOST - 1 && (
            <span className="absolute inset-0 grid place-items-center bg-black/55 text-lg font-semibold text-white tabular-nums">
              +{more}
            </span>
          )}
        </Tile>
      ))}
    </div>
  );
}
/** Files that stand by themselves: pictures first, everything else as cards below them. */
export function FileGroup({ files, among }: { files: readonly FileLink[]; among: readonly FileLink[] }) {
  const pictures = files.filter((file) => file.isImage);
  const others = files.filter((file) => !file.isImage);
  const [only] = pictures;
  return (
    <div className="my-2.5 flex flex-col gap-2 first:mt-0 last:mb-0 [&>*]:my-0">
      {pictures.length === 1 && only && <PictureButton file={only} among={among} />}
      {pictures.length > 1 && <Album pictures={pictures} among={among} />}
      {others.length > 0 && (
        <div className={FILE_GRID}>
          {others.map((file) => (
            <FileCard key={file.id} href={fileUrl(file.id)} name={file.name} note={file.note} />
          ))}
        </div>
      )}
    </div>
  );
}

/* ── Next to a text that is being written ── */

/** The files that will go with a text, each with its progress and a way to take it out again. */
export function Tray({ name, className }: { name: string; className?: string }) {
  const files = useTray(name);
  if (files.length === 0) return null;
  const failed = files.filter((file) => file.state === "failed");
  return (
    <div className={cn("pt-2", className)}>
      <ul aria-label="Attached files" className="flex flex-wrap gap-2.5">
        {files.map((file) => (
          <li key={file.key} className="relative max-w-full">
            {file.isImage ? <PictureTile file={file} files={files} /> : <FileTile file={file} />}
            <button
              type="button"
              aria-label={`Remove ${file.name}`}
              data-tip="Remove"
              data-remove={file.key}
              onClick={(event) => {
                const beside = files[files.indexOf(file) + 1] ?? files[files.indexOf(file) - 1];
                takeAway(name, file.key);
                goOnFrom(event, name, beside);
              }}
              className="absolute -top-1.5 -right-1.5 grid size-[18px] cursor-pointer place-items-center rounded-full bg-ink text-invert shadow-control transition-[scale] after:absolute after:-inset-1.5 active:scale-[0.94] pointer-coarse:size-6 pointer-coarse:after:-inset-2.5"
            >
              <X className="size-3" strokeWidth={2.5} />
            </button>
          </li>
        ))}
      </ul>
      {failed.length > 0 && (
        <ul role="alert" className="mt-2 flex flex-col gap-1 text-xs text-bad">
          {failed.map((file) => (
            <li key={file.key} className="flex flex-wrap items-baseline gap-x-2">
              <span className="min-w-0 [overflow-wrap:anywhere]">
                {file.name} was not attached. {file.problem}
              </span>
              <button
                type="button"
                aria-label={`Try again to attach ${file.name}`}
                onClick={(event) => {
                  tryAgain(file.key);
                  goOnFrom(event, name, file);
                }}
                className="cursor-pointer font-medium text-ink underline underline-offset-3"
              >
                Try again
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The button that was pressed is gone. Without a new place for the focus the next letters would be shortcuts, so it goes
 * back to the text, or for somebody who uses the keyboard to the file beside it.
 */
function goOnFrom(event: MouseEvent, name: string, beside: TrayFile | undefined): void {
  // On a phone the focus would only bring up the keyboard.
  if ((event.nativeEvent as PointerEvent).pointerType === "touch") return;
  const isKeyboard = event.detail === 0;
  const button = beside && document.querySelector<HTMLElement>(`[data-remove="${CSS.escape(beside.key)}"]`);
  if (isKeyboard && button) button.focus();
  else goOnWriting(name);
}

function PictureTile({ file, files }: { file: TrayFile; files: readonly TrayFile[] }) {
  const pictures = files.filter((each) => each.isImage);
  const addressOf = (each: TrayFile) => each.local ?? (each.link ? fileUrl(each.link.id) : "");
  return (
    <button
      type="button"
      aria-label={file.state === "failed" ? `Try again to attach ${file.name}` : `Open ${file.name}`}
      data-tip={`${file.name}, ${file.note}`}
      onClick={() => {
        if (file.state === "failed") return tryAgain(file.key);
        openPictures(
          pictures.map((each) => ({ url: addressOf(each), name: each.name, ...sizeIn(each.note) })),
          pictures.indexOf(file),
        );
      }}
      className={cn(
        "relative block size-16 cursor-zoom-in overflow-hidden rounded-xl bg-sunken transition-[scale] active:scale-[0.98]",
        EDGE,
        file.state === "failed" && "shadow-[0_0_0_1.5px_var(--hx-bad)]",
      )}
    >
      <img src={addressOf(file)} alt="" draggable={false} decoding="async" className="size-full object-cover" />
      {file.state !== "stored" && (
        <span className="absolute inset-0 grid place-items-center bg-black/45 text-white">
          {file.state === "failed" ? <RotateCw aria-hidden className="size-4" /> : <Progress file={file} />}
        </span>
      )}
    </button>
  );
}
function FileTile({ file }: { file: TrayFile }) {
  const note = {
    waiting: "Waiting",
    uploading: file.progress < 1 ? `Uploading ${Math.floor(file.progress * 100)}%` : "Storing",
    stored: describe(file.name, file.note),
    failed: "Not attached",
  }[file.state];
  const isBusy = file.state === "waiting" || file.state === "uploading";
  return (
    <span
      title={file.name}
      className={cn(CARD, "h-16 w-60 max-w-full pl-3", file.state === "failed" && "shadow-[0_0_0_1.5px_var(--hx-bad)]")}
    >
      <Badge name={file.name}>{isBusy ? <Progress file={file} /> : null}</Badge>
      <Lines name={file.name}>
        <span className={file.state === "failed" ? "text-bad" : undefined}>{note}</span>
      </Lines>
    </span>
  );
}
/** What was sent so far. It turns once everything is sent and the server has not answered yet. */
function Progress({ file }: { file: TrayFile }) {
  const isSent = file.progress >= 1;
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      role="progressbar"
      aria-label={`Uploading ${file.name}`}
      aria-valuemin={0}
      aria-valuemax={100}
      {...(isSent ? {} : { "aria-valuenow": Math.floor(file.progress * 100) })}
      strokeWidth="2.5"
      className={cn("size-6 -rotate-90", isSent && "animate-spin")}
    >
      <circle cx="12" cy="12" r="9" stroke="currentColor" opacity="0.3" />
      <circle
        cx="12"
        cy="12"
        r="9"
        stroke="currentColor"
        strokeLinecap="round"
        pathLength={1}
        strokeDasharray={1}
        strokeDashoffset={1 - Math.max(0.04, isSent ? 0.3 : file.progress)}
        className="transition-[stroke-dashoffset] duration-150 ease-linear"
      />
    </svg>
  );
}

/** Goes on with the text of a tray, to say something about the files. */
export function goOnWriting(name: string): void {
  const tray = document.querySelector<HTMLElement>(`[data-tray="${CSS.escape(name)}"]`);
  const fields = [...(tray?.querySelectorAll<HTMLElement>(".ProseMirror, textarea, [data-write]") ?? [])];
  // The first one that has nothing in it yet: the title of a new issue before its description.
  const field = fields.find((each) => !("value" in each && each.value)) ?? fields.at(-1);
  field?.focus({ preventScroll: true });
  // The files make the field taller, and are only drawn after this.
  requestAnimationFrame(() => tray?.scrollIntoView({ block: "nearest" }));
}
export const chooseInto = async (name: string): Promise<void> => {
  const chosen = await chooseFiles();
  if (chosen.files.length === 0) return;
  attach(name, chosen);
  goOnWriting(name);
};
export function AttachButton({ name, className }: { name: string; className?: string }) {
  return (
    <IconButton
      label="Attach files"
      data-tip="Attach files, or paste and drop them"
      className={className}
      onClick={() => void chooseInto(name)}
    >
      <Paperclip />
    </IconButton>
  );
}
