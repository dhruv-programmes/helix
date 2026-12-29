import type { FileLink } from "@helix/contracts";
import * as Dialog from "@radix-ui/react-dialog";
import { ChevronLeft, ChevronRight, Download, X, ZoomIn, ZoomOut } from "lucide-react";
import { type ComponentProps, useRef, useState } from "react";
import { create } from "zustand";
import { sizeIn } from "@/lib/files.ts";
import { fileUrl } from "@/lib/upload.ts";
import { cn } from "@/lib/utils.ts";
import { returnFocusHere } from "./ui/dialog.tsx";

export interface Shown {
  url: string;
  name: string;
  width?: number | undefined;
  height?: number | undefined;
}
const useLightbox = create<{ pictures: readonly Shown[]; at: number; open: boolean; isLarge: boolean }>()(() => ({
  pictures: [],
  at: 0,
  open: false,
  isLarge: false,
}));
/** Shows pictures as large as the window, over whatever is open. */
export const openPictures = (pictures: readonly Shown[], at = 0) =>
  useLightbox.setState({ pictures, at: Math.max(0, at), open: true, isLarge: false });
export const shownFrom = (link: FileLink): Shown => ({ url: fileUrl(link.id), name: link.name, ...sizeIn(link.note) });

const show = (at: number) => {
  const { pictures } = useLightbox.getState();
  useLightbox.setState({ at: (at + pictures.length) % pictures.length, isLarge: false });
};
/** Pictures are judged on black in both themes, so nothing here follows the theme. */
const TOOL =
  "grid size-9 shrink-0 cursor-pointer place-items-center rounded-lg text-white/75 transition-[background-color,color,scale] outline-white! pointer-coarse:size-11 hover:bg-white/10 hover:text-white active:scale-[0.96] [&_svg]:size-[18px]";
const Tool = ({ label, className, ...props }: ComponentProps<"button"> & { label: string }) => (
  <button type="button" aria-label={label} data-tip={label} className={cn(TOOL, className)} {...props} />
);

export function Lightbox() {
  const { pictures, at, open, isLarge } = useLightbox();
  const file = pictures[at];
  return (
    <Dialog.Root open={open && file !== undefined} onOpenChange={(next) => useLightbox.setState({ open: next })}>
      <Dialog.Portal>
        <Dialog.Overlay data-layer="" className="fixed inset-0 z-50 animate-fade-in bg-black/97" />
        {file && (
          <Dialog.Content
            data-layer=""
            aria-describedby={undefined}
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              (event.currentTarget as HTMLElement).focus();
            }}
            onCloseAutoFocus={returnFocusHere}
            onKeyDown={({ key }) => {
              if (key === "ArrowLeft") show(at - 1);
              if (key === "ArrowRight") show(at + 1);
            }}
            className="fixed inset-0 z-50 flex animate-fade-in flex-col text-sm text-white outline-none"
          >
            <header className="flex h-14 shrink-0 items-center gap-1 pr-3 pl-4">
              <Dialog.Title className="truncate font-medium">{file.name}</Dialog.Title>
              <p className="mr-auto ml-2 shrink-0 text-xs whitespace-nowrap text-white/60 tabular-nums max-sm:hidden">
                {file.width && file.height ? `${file.width} × ${file.height}` : null}
              </p>
              <Tool
                label={isLarge ? "Fit to the window" : "Show at full size"}
                className="max-sm:ml-auto"
                onClick={() => useLightbox.setState({ isLarge: !isLarge })}
              >
                {isLarge ? <ZoomOut /> : <ZoomIn />}
              </Tool>
              <a href={file.url} download={file.name} aria-label="Download" data-tip="Download" className={TOOL}>
                <Download />
              </a>
              <Dialog.Close asChild>
                <Tool label="Close">
                  <X />
                </Tool>
              </Dialog.Close>
            </header>
            <Stage key={file.url} file={file} isLarge={isLarge} hasOthers={pictures.length > 1} at={at} />
            {pictures.length > 1 && (
              <footer className="flex shrink-0 flex-col items-center gap-2 px-4 pb-4">
                <ul aria-label="Pictures" className="flex max-w-full gap-1.5 overflow-x-auto p-1">
                  {pictures.map((each, i) => (
                    <li key={each.url} className="shrink-0">
                      <button
                        type="button"
                        aria-label={`Show ${each.name}`}
                        aria-current={i === at || undefined}
                        onClick={() => show(i)}
                        className="block size-12 cursor-pointer overflow-hidden rounded-md opacity-50 transition-opacity outline-white! hover:opacity-90 aria-[current]:opacity-100 aria-[current]:shadow-[0_0_0_2px_#fff]"
                      >
                        <img src={each.url} alt="" decoding="async" className="size-full object-cover object-top" />
                      </button>
                    </li>
                  ))}
                </ul>
                <p role="status" className="text-xs text-white/60 tabular-nums">
                  {at + 1} of {pictures.length}
                </p>
              </footer>
            )}
          </Dialog.Content>
        )}
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** The picture itself. A click beside it closes, a click on it goes to its full size, a swipe goes to the next. */
function Stage({ file, isLarge, hasOthers, at }: { file: Shown; isLarge: boolean; hasOthers: boolean; at: number }) {
  const from = useRef<number | null>(null);
  const [isBroken, setBroken] = useState(false);
  const close = () => useLightbox.setState({ open: false });
  return (
    <div className="relative min-h-0 flex-1">
      {/* biome-ignore lint/a11y/noStaticElementInteractions: for the pointer; the buttons above and beside it are the controls */}
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes, the arrows go on */}
      <div
        className={cn(
          "hx-scroll size-full overflow-auto overscroll-contain",
          !isLarge && "grid place-items-center px-4 pb-4 sm:px-20",
        )}
        onClick={(event) => event.target === event.currentTarget && close()}
        onPointerDown={({ pointerType, clientX }) => {
          from.current = pointerType === "touch" && hasOthers && !isLarge ? clientX : null;
        }}
        onPointerUp={({ clientX }) => {
          const moved = from.current === null ? 0 : clientX - from.current;
          from.current = null;
          if (Math.abs(moved) > 48) show(moved > 0 ? at - 1 : at + 1);
        }}
      >
        {isBroken ? (
          <p className="place-self-center text-white/75">This picture could not be loaded.</p>
        ) : (
          // biome-ignore lint/a11y/useKeyWithClickEvents: the button above does the same
          <img
            src={file.url}
            alt={file.name}
            width={file.width}
            height={file.height}
            draggable={false}
            onError={() => setBroken(true)}
            onClick={() => useLightbox.setState({ isLarge: !isLarge })}
            className={cn(
              "touch-pan-y select-none",
              isLarge
                ? "mx-auto h-auto max-w-none cursor-zoom-out"
                : "h-auto max-h-full min-h-0 w-auto max-w-full cursor-zoom-in rounded-md object-contain",
            )}
          />
        )}
      </div>
      {hasOthers && !isLarge && (
        <>
          <Tool
            label="Previous picture"
            onClick={() => show(at - 1)}
            className="absolute top-1/2 left-4 -translate-y-1/2 rounded-full bg-white/10 max-sm:hidden"
          >
            <ChevronLeft />
          </Tool>
          <Tool
            label="Next picture"
            onClick={() => show(at + 1)}
            className="absolute top-1/2 right-4 -translate-y-1/2 rounded-full bg-white/10 max-sm:hidden"
          >
            <ChevronRight />
          </Tool>
        </>
      )}
    </div>
  );
}
