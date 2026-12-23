import { ChatGPTError } from "./chatgpt-auth";
import { importLimit } from "../import";
import type { Attachment, VocabularyProvider } from "./chatgpt-provider";
import { extractVocabulary, type Candidate, type ExtractionOptions } from "./extraction";

export const sourceAccept =
  ".jpg,.jpeg,.png,.pdf,.txt,image/jpeg,image/png,application/pdf,text/plain";
export const sourceLimits = "JPG, PNG or PDF up to 10 MiB · 25 pages max · UTF-8 TXT up to 64 KiB";
const binaryLimit = 10 * 1024 * 1024;
const pageLimit = 25;

// Obsidian exposes PDF.js via loadPdfJs(). Only one page is rendered at a time.
type PdfPage = {
  getViewport(options: { scale: number }): { width: number; height: number };
  render(options: object): { promise: Promise<unknown>; cancel(): void };
  cleanup(): void;
};
type LoadPdf = () => Promise<{
  getDocument(options: object): {
    promise: Promise<{ numPages: number; getPage(n: number): Promise<PdfPage> }>;
    destroy(): Promise<void>;
  };
}>;

export function sourceType(file: File): Attachment["mime"] | "text/plain" {
  const ext = /\.([a-z]+)$/i.exec(file.name)?.[1].toLowerCase();
  if (!file.size) throw new ChatGPTError("Choose a non-empty source file.");
  if (file.size > (ext === "txt" ? 65536 : binaryLimit))
    throw new ChatGPTError(`The file is too large. ${sourceLimits}.`);
  switch (ext) {
    case "txt":
      return "text/plain";
    case "png":
      return "image/png";
    case "jpeg":
    case "jpg":
      return "image/jpeg";
    case "pdf":
      return "application/pdf";
    default:
      throw new ChatGPTError(
        "Choose a JPEG, PNG, PDF or TXT file. Export notes or HEIC photos to a supported format first.",
      );
  }
}

function chunks(bytes: ArrayBuffer) {
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    throw new ChatGPTError("Save the text file as UTF-8 and try again.");
  }
  if (!text.trim() || /[\u0000-\u0008\u000e-\u001f]/.test(text) || text.startsWith("%PDF-"))
    throw new ChatGPTError("Choose a plain text file containing vocabulary.");
  const parts: string[] = [];
  let part = "";
  for (const line of text.split(/\r\n?|\n/)) {
    if (line.length > 12000)
      throw new ChatGPTError("Split long lines in your text file before importing.");
    if (part.length + line.length > 4000) {
      if (part.trim()) parts.push(part);
      part = "";
    }
    part += (part ? "\n" : "") + line;
  }
  if (part.trim()) parts.push(part);
  return parts;
}

function inline(file: File, mime: Attachment["mime"], signal: AbortSignal): Promise<Attachment> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    const cancel = () => reader.abort();
    reader.onloadend = () => {
      signal.removeEventListener("abort", cancel);
      if (typeof reader.result === "string") resolve({ mime, dataUrl: reader.result });
      else reject(new ChatGPTError("Could not read the file. Select it again."));
    };
    signal.addEventListener("abort", cancel, { once: true });
    reader.readAsDataURL(file.slice(0, file.size, mime));
  });
}

async function checkImage(file: File, signal: AbortSignal) {
  const image = new Image();
  const url = URL.createObjectURL(file);
  let cancel: (() => void) | undefined;
  const loaded = new Promise<void>((resolve, reject) => {
    image.onload = () => resolve();
    image.onerror = () =>
      reject(new ChatGPTError("Could not open this image. Try exporting it again."));
    cancel = () => {
      image.removeAttribute("src");
      reject(signal.reason);
    };
    signal.addEventListener("abort", cancel, { once: true });
  });
  try {
    image.src = url;
    await loaded;
    if (image.naturalWidth * image.naturalHeight > 25_000_000)
      throw new ChatGPTError("Resize this photo to 25 megapixels or less.");
    await image.decode();
  } finally {
    if (cancel) signal.removeEventListener("abort", cancel);
    image.removeAttribute("src");
    URL.revokeObjectURL(url);
  }
}

async function renderPage(page: PdfPage, signal: AbortSignal): Promise<Attachment> {
  const canvas = document.createElement("canvas");
  try {
    signal.throwIfAborted();
    const { width, height } = page.getViewport({ scale: 1 });
    const viewport = page.getViewport({ scale: 2048 / Math.max(width, height) });
    canvas.width = Math.ceil(viewport.width);
    canvas.height = Math.ceil(viewport.height);
    const task = page.render({ canvasContext: canvas.getContext("2d"), viewport });
    const cancel = () => task.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    try {
      await task.promise;
    } finally {
      signal.removeEventListener("abort", cancel);
    }
    signal.throwIfAborted();
    const dataUrl = canvas.toDataURL("image/jpeg", 0.94);
    if (!dataUrl.startsWith("data:image/jpeg;base64,"))
      throw new ChatGPTError("Could not render the PDF page.");
    return { mime: "image/jpeg", dataUrl };
  } finally {
    canvas.width = canvas.height = 0;
    page.cleanup();
  }
}

async function readPdf(
  file: File,
  loadPdf: LoadPdf,
  signal: AbortSignal,
  consume: (attachment: Attachment, page: number, total: number) => Promise<void>,
) {
  const pdf = await loadPdf();
  const data = await file.arrayBuffer();
  signal.throwIfAborted();
  const task = pdf.getDocument({
    data,
    isEvalSupported: false,
    verbosity: 0,
    maxImageSize: 25_000_000,
  });
  let disposed: Promise<void> | undefined;
  const destroy = () => {
    disposed ??= task.destroy().catch(() => undefined);
  };
  signal.addEventListener("abort", destroy, { once: true });
  try {
    const doc = await task.promise;
    if (!doc.numPages || doc.numPages > pageLimit)
      throw new ChatGPTError(`Choose a PDF with 1–${pageLimit} pages.`);
    if (doc.numPages === 1) {
      try {
        return await consume(await inline(file, "application/pdf", signal), 1, 1);
      } catch (error) {
        if (!(
          error instanceof ChatGPTError &&
          error.status === 400 &&
          [
            "subscription_sharing_unsupported_capability",
            "unsupported_value",
            "unsupported_file",
          ].includes(error.code ?? "")
        ))
          throw error;
      }
    }
    // Keep references deterministic even for handwritten notes without a text layer.
    for (let n = 1; n <= doc.numPages; n++) {
      signal.throwIfAborted();
      const attachment = await renderPage(await doc.getPage(n), signal);
      await consume(attachment, n, doc.numPages);
    }
  } finally {
    signal.removeEventListener("abort", destroy);
    destroy();
    await disposed;
  }
}

export async function extractFile(
  provider: VocabularyProvider,
  options: ExtractionOptions,
  file: File,
  loadPdf: LoadPdf,
  signal: AbortSignal,
  progress: (message: string) => void,
) {
  const mime = sourceType(file);
  const cards: Candidate[] = [];
  async function processSource(source: Parameters<typeof extractVocabulary>[2], message: string) {
    signal.throwIfAborted();
    progress(message);
    const batch = await extractVocabulary(provider, options, source, signal);
    if (cards.length + batch.length > importLimit)
      throw new ChatGPTError("More than 1,000 cards found. Split the source into smaller files.");
    cards.push(...batch);
  }
  try {
    signal.throwIfAborted();
    progress("Checking source…");
    const header = new Uint8Array(await file.slice(0, 8).arrayBuffer());
    signal.throwIfAborted();
    const starts = (...bytes: number[]) => bytes.every((value, i) => header[i] === value);
    if (mime === "text/plain") {
      const parts = chunks(await file.arrayBuffer());
      for (const [i, text] of parts.entries())
        await processSource({ text }, `Extracting text section ${i + 1} of ${parts.length}…`);
    } else if (mime === "application/pdf" && starts(37, 80, 68, 70, 45)) {
      await readPdf(file, loadPdf, signal, (attachment, page, total) =>
        processSource({ attachment, page }, `Extracting page ${page} of ${total}…`),
      );
    } else if (
      (mime === "image/png" && starts(137, 80, 78, 71, 13, 10, 26, 10)) ||
      (mime === "image/jpeg" && starts(255, 216, 255))
    ) {
      await checkImage(file, signal);
      await processSource(
        { attachment: await inline(file, mime, signal) },
        "Reading vocabulary from image…",
      );
    } else
      throw new ChatGPTError(
        "The contents do not match the file extension. Export the source again.",
      );
    signal.throwIfAborted();
    if (!cards.length)
      throw new ChatGPTError("No vocabulary found. Try a clearer source or check the languages.");
    return cards;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof ChatGPTError) throw error;
    throw new ChatGPTError(
      mime === "application/pdf"
        ? "Could not read this PDF. Try exporting an unlocked copy."
        : "Could not read this file. Select it again or try another export.",
    );
  }
}
