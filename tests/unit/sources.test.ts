import { afterEach, expect, it, vi } from "vitest";
import { extractFile } from "../../src/ai/sources";

const options = {
  language: "es",
  translationLanguage: "en",
  suggestMissing: false,
  checkTranslations: false,
  fillExamples: false,
  fillHints: false,
};
const signal = new AbortController().signal;
const response = (word: string) =>
  JSON.stringify({
    cards: [
      {
        word,
        uncertain: false,
        hint: "",
        hintGenerated: false,
        meanings: [
          {
            translations: [],
            examples: [],
            generated: false,
            translatedFrom: [],
            translationIssue: "",
            suggestedTranslations: [],
            exampleGenerated: false,
          },
        ],
      },
    ],
  });

afterEach(() => vi.unstubAllGlobals());

it.each([
  new File([], "empty.txt"),
  new File(["fake"], "image.jpeg", { type: "image/jpeg" }),
  new File(["fake"], "image.png"),
  new File(["fake"], "notes.pdf"),
  new File(["%PDF-1.6"], "notes.txt"),
  new File([new Uint8Array([0xff])], "bad.txt"),
  new File([new Uint8Array(65537)], "large.txt"),
  new File(["hola"], "notes.goodnotes"),
])("rejects invalid files before calling ChatGPT %#", async (file) => {
  const generate = vi.fn();
  await expect(
    extractFile({ generate }, options, file, vi.fn(), signal, vi.fn()),
  ).rejects.toThrow();
  expect(generate).not.toHaveBeenCalled();
});

it("sends text in bounded line groups without the filename and stops on cancellation", async () => {
  const file = new File(["hola".repeat(1000), "\r\nadiós"], "private.TXT");
  const generate = vi
    .fn()
    .mockResolvedValueOnce(response("hola"))
    .mockResolvedValueOnce(response("adiós"));
  const result = await extractFile({ generate }, options, file, vi.fn(), signal, vi.fn());
  expect(result.map((card) => card.word)).toEqual(["hola", "adiós"]);
  expect(JSON.parse(generate.mock.calls[1][1])).toEqual({ ...options, source: "adiós" });
  const controller = new AbortController();
  generate.mockClear().mockImplementation(() => {
    controller.abort();
    return response("hola");
  });
  await expect(
    extractFile({ generate }, options, file, vi.fn(), controller.signal, vi.fn()),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(generate).toHaveBeenCalledOnce();
});

it("renders scanned pages in order, releases them and reports actual page numbers", async () => {
  const file = new File(["%PDF-1.7"], "notes.pdf");
  const destroy = vi.fn(async () => {});
  const cleanup = vi.fn();
  const getPage = vi.fn(async () => ({
    cleanup,
    getViewport: () => ({ width: 100, height: 100 }),
    render: () => ({ promise: Promise.resolve(), cancel: vi.fn() }),
  }));
  const loadPdf = async () => ({
    getDocument: () => ({ destroy, promise: Promise.resolve({ numPages: 2, getPage }) }),
  });
  vi.stubGlobal("document", {
    createElement: () => ({
      getContext: vi.fn(),
      toDataURL: () => "data:image/jpeg;base64,AAAA",
    }),
  });
  const generate = vi
    .fn()
    .mockResolvedValueOnce(response("uno"))
    .mockResolvedValueOnce(response("dos"));
  const progress = vi.fn();
  const result = await extractFile({ generate }, options, file, loadPdf, signal, progress);
  expect(result).toMatchObject([
    { word: "uno", page: 1 },
    { word: "dos", page: 2 },
  ]);
  expect(getPage.mock.calls).toEqual([[1], [2]]);
  expect(cleanup).toHaveBeenCalledTimes(2);
  expect(destroy).toHaveBeenCalledOnce();
  expect(progress).toHaveBeenLastCalledWith("Extracting page 2 of 2…");
  expect(generate.mock.calls[0][4].mime).toBe("image/jpeg");
});

it("closes oversized PDFs without rendering or sending any pages", async () => {
  const file = new File(["%PDF-1.7"], "large.pdf");
  const destroy = vi.fn(async () => {});
  const generate = vi.fn();
  const getPage = vi.fn();
  const loadPdf = async () => ({
    getDocument: () => ({ destroy, promise: Promise.resolve({ numPages: 26, getPage }) }),
  });
  await expect(extractFile({ generate }, options, file, loadPdf, signal, vi.fn())).rejects.toThrow(
    "25 pages",
  );
  expect(getPage).not.toHaveBeenCalled();
  expect(generate).not.toHaveBeenCalled();
  expect(destroy).toHaveBeenCalledOnce();
});

it("cancels an active PDF render before sending any image", async () => {
  const controller = new AbortController();
  const generate = vi.fn();
  const destroy = vi.fn(async () => {});
  const cleanup = vi.fn();
  let cancel!: () => void;
  const promise = new Promise<void>((_, reject) => {
    cancel = () => reject(new Error("render stopped"));
  });
  const getPage = async () => ({
    cleanup,
    getViewport: () => ({ width: 100, height: 100 }),
    render() {
      queueMicrotask(() => controller.abort());
      return { promise, cancel };
    },
  });
  vi.stubGlobal("document", { createElement: () => ({ getContext: vi.fn() }) });
  const loadPdf = async () => ({
    getDocument: () => ({ destroy, promise: Promise.resolve({ numPages: 2, getPage }) }),
  });
  const file = new File(["%PDF-1.7"], "notes.pdf");
  await expect(
    extractFile({ generate }, options, file, loadPdf, controller.signal, vi.fn()),
  ).rejects.toMatchObject({ name: "AbortError" });
  expect(generate).not.toHaveBeenCalled();
  expect(cleanup).toHaveBeenCalledOnce();
  expect(destroy).toHaveBeenCalledOnce();
});
