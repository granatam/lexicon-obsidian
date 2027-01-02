import { webkit } from "playwright";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const dir = "dist/personal-flashcards/";
const bundle = await readFile(dir + "main.js", "utf8");
const browser = await webkit.launch();
async function openLexicon(page, { mockClock = true } = {}) {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("https://lexicon.test/**", (route) =>
    route.fulfill({
      contentType: "text/html",
      body: '<!doctype html><meta name="viewport" content="width=device-width, initial-scale=1"><title>Lexicon test host</title>',
    }),
  );
  await page.goto("https://lexicon.test/");
  if (mockClock) await page.clock.install({ time: new Date("2026-01-15T12:00:00Z") });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err));
  // Host rules that previously leaked into the plugin, plus a popover height reset
  // to exercise the full-inset stretch when the UA's intrinsic height is overridden.
  await page.addStyleTag({
    content: `.workspace-leaf-content .view-content { padding: 12px; overflow: auto; }
      button { height: var(--input-height, 30px); padding: 4px 12px; white-space: nowrap; }
      button:not(.clickable-icon) { background: white; color: black; box-shadow: 0 1px 3px black; }
      .is-mobile { --input-height: 48px; --safe-area-inset-bottom: 34px; }
      input[type=checkbox] { appearance: none; width: 16px; height: 16px; padding: 0; }
      input[type=checkbox]:checked { background-color: #6253bf; }
      input[type=checkbox]:checked:hover { background-color: #5545ae; }
      .modal-container { padding: 0; border: 0; width: 100%; max-width: 100%; max-height: 100%; background: transparent; }
      .modal-container::backdrop { background: #0008; }
      .modal { margin: auto; position: relative; padding: 20px; background: white; }
      .modal-header-button { position: absolute; right: 4px; top: 4px; }
      .modal-header { height: 28px; }
      .lexicon-dialog [popover="auto"] { height: auto; }
      kbd { background: black; }`,
  });
  await page.addStyleTag({ path: dir + "styles.css" });
  await page.addStyleTag({
    content: `body { margin: 0; } .workspace-leaf-content { height: 100dvh; display: flex;
        flex-direction: column; } .view-header { flex: 0 0 40px; }
      #host { margin-inline: auto; width: 100%; }
      #host,.lexicon-dialog {
        --background-primary: #fff; --background-secondary: #f7f7f8;
        --text-normal: #23242a; --text-muted: #60636b; --background-modifier-border: #e1e2e5;
        --background-modifier-hover: #edeef0; --text-accent: #5545ae;
        --interactive-accent: #6253bf; --text-on-accent: #fff;
        --background-modifier-form-field: #fafafa; --text-error: #a12133; }
      .theme-dark #host, .theme-dark .lexicon-dialog { --background-primary: #1e1e1e; --background-secondary: #252525;
        --text-normal: #e6e6e6; --text-muted: #b7b7b7; --background-modifier-border: #383838;
        --background-modifier-hover: #303030; --text-accent: #bbadff;
         --interactive-accent: #a48aff; --text-on-accent: #181324;
         --background-modifier-form-field: #292929; --text-error: #ff8b97; }`,
  });
  await page.evaluate(() => {
    const leaf = document.createElement("div");
    leaf.className = "workspace-leaf-content";
    leaf.innerHTML = '<div class="view-header"></div><div id="host" class="view-content"></div>';
    document.body.append(leaf);
    const host = leaf.lastElementChild;
    const otherView = document.createElement("div");
    otherView.style.position = "fixed";
    otherView.style.inset = "auto auto 0 -500px";
    otherView.innerHTML = '<button class="primary" data-other-view>Unrelated view</button>';
    document.body.append(otherView);

    class TFolder {
      children = [];
    }
    const files = new Map();
    const vault = {
      on() {},
      getMarkdownFiles: () => [...files.values()].filter((f) => f.path),
      getFileByPath: (p) => files.get(p),
      getAbstractFileByPath: (p) => files.get(p),
      createFolder: (p) => files.set(p, new TFolder()),
      create(p, raw) {
        if (window.failImport && p.startsWith("Flashcards/Cards/") && raw.includes("edited fare")) {
          window.failImport = false;
          throw Error("Injected card write failure");
        }
        if (window.failReviewWrite && p.startsWith("Flashcards/Reviews/")) {
          window.failReviewWrite = false;
          throw Error("Injected review write failure");
        }
        if (files.has(p)) throw Error("exists");
        files.set(p, { path: p, raw, stat: { size: raw.length } });
      },
      async read(f) {
        if (f.path === "Flashcards/Profile.md" && window.pauseProfileRead)
          await window.pauseProfileRead;
        return f.raw;
      },
      process(f, fn) {
        f.raw = fn(f.raw);
      },
      trash(f) {
        files.delete(f.path);
      },
    };
    const workspace = {
      onLayoutReady: (fn) => fn(),
      getLeavesOfType: () => [],
      getLeaf: () => ({
        async setViewState() {
          window.view = window.factory();
          await window.view.onOpen();
        },
      }),
      revealLeaf() {},
    };
    class Plugin {
      app = {
        workspace,
        vault,
        loadLocalStorage: (key) => JSON.parse(localStorage.getItem(key)),
        saveLocalStorage: (key, value) => localStorage.setItem(key, JSON.stringify(value)),
      };
      loadData() {
        return Promise.resolve(window.pluginData);
      }
      saveData(data) {
        window.pluginData = data;
        return Promise.resolve();
      }
      register() {}
      registerView(_, fn) {
        window.factory = fn;
      }
      addRibbonIcon() {}
      addCommand(c) {
        window.openView = c.callback;
      }
    }
    class ItemView extends Plugin {
      contentEl = host;
      registerEvent() {}
      registerDomEvent() {}
    }
    class Notice {
      constructor(message) {
        (window.notices ??= []).push(message);
      }
    }
    class Modal {
      constructor() {
        this.containerEl = document.createElement("dialog");
        this.containerEl.className = "modal-container";
        this.containerEl.innerHTML = `<div class="modal"><div class="modal-header-button">×</div>
          <div class="modal-header"><div class="modal-title"></div></div>
          <div class="modal-content"></div></div>`;
        this.modalEl = this.containerEl.firstElementChild;
        this.titleEl = this.modalEl.querySelector(".modal-title");
        this.contentEl = this.modalEl.querySelector(".modal-content");
        this.modalEl.querySelector(".modal-header-button").onclick = () => this.close();
        this.containerEl.onclick = (event) => {
          if (event.target === this.containerEl) this.close();
        };
        this.containerEl.oncancel = (event) => {
          event.preventDefault();
          this.close();
        };
      }
      open() {
        document.body.append(this.containerEl);
        this.containerEl.showModal();
      }
      close() {
        this.containerEl.close();
        this.containerEl.remove();
        this.onClose?.();
      }
    }
    const mockDesktop = {
      "node:http": {},
      "node:os": { homedir: () => "/test-home" },
      "node:path": { join: (...parts) => parts.join("/") },
      "node:process": { getuid: () => 101 },
      "node:child_process": {},
      "node:fs/promises": {
        async lstat(path) {
          return {
            isDirectory: () => !path.endsWith(".json"),
            isFile: () => path.endsWith(".json"),
            uid: 101,
            mode: 0o700,
            size: 200,
          };
        },
        async readFile() {
          window.connection ??= {
            host: "urn:uuid:00000000-0000-4000-8000-000000000001",
            active: "mock",
            registrations: [
              {
                clientId: "mock",
                account: "learner@example.test",
                idToken: "simulated",
                credentials: {
                  access: "simulated",
                  expires: Date.now() + 3600000,
                  scopes: ["resource.invoke", "chatgpt.tokens.use.direct"],
                },
              },
            ],
          };
          return JSON.stringify(window.connection);
        },
        async open() {
          let contents;
          return {
            writeFile: async (value) => (contents = value),
            async sync() {},
            async close() {
              window.pendingConnection = JSON.parse(contents);
            },
          };
        },
        async rename() {
          window.connection = window.pendingConnection;
        },
        async mkdir() {},
        async rmdir() {},
      },
      "node:https": {
        request(url, _, callback) {
          return {
            on() {},
            end(body) {
              const payload = url.pathname.endsWith("/models")
                ? JSON.stringify({
                    models: [
                      { slug: "test-model", display_name: "Test", visibility: "list" },
                      { slug: "other-model", display_name: "Other", visibility: "list" },
                    ],
                  })
                : (() => {
                    const content = JSON.parse(body).input[0].content;
                    if (content === "Verify the ChatGPT connection.")
                      return 'data: {"type":"response.output_text.delta","delta":"Lexicon connected."}\n\ndata: {"type":"response.completed"}\n\n';
                    const input = JSON.parse(Array.isArray(content) ? content[0].text : content);
                    if ("suggestMissing" in input) {
                      (window.importRequests ??= []).push(input);
                      const card = (word, answer, uncertain = false, translatedFrom = []) => ({
                        word,
                        uncertain,
                        hint: input.fillHints && word === "fare" ? "Lo que cuesta un viaje" : "",
                        hintGenerated: input.fillHints && word === "fare",
                        ...(input.topicNames
                          ? {
                              topicIndex:
                                word === "fare" ? -1 : input.topicNames.indexOf("Travel phrases"),
                              newTopic: word === "fare" ? "Transport costs" : "",
                            }
                          : {}),
                        meanings: [
                          {
                            translations: answer
                              ? [answer]
                              : input.suggestMissing
                                ? ["perdido"]
                                : [],
                            examples:
                              input.fillExamples && word === "fare" ? ["I paid the fare."] : [],
                            generated:
                              translatedFrom.length > 0 || (!answer && input.suggestMissing),
                            translatedFrom,
                            translationIssue:
                              input.checkTranslations && word === "fare"
                                ? "La traducción tiene una errata."
                                : "",
                            suggestedTranslations:
                              input.checkTranslations && word === "fare" ? ["tarifa"] : [],
                            exampleGenerated: input.fillExamples && word === "fare",
                          },
                        ],
                      });
                      const cards = [
                        card("cab", "taxi"),
                        card("fare", input.checkTranslations ? "tarfia" : "tarifa"),
                        card("fare", input.checkTranslations ? "tarfia" : "tarifa"),
                        card("platform", "andén", true),
                        card("return", "vuelta", false, ["retour"]),
                        card("lost", ""),
                        ...Array.from({ length: 6 }, (_, index) => card(`stop ${index}`, "parada")),
                      ];
                      return `data: ${JSON.stringify({ type: "response.output_text.delta", delta: window.invalidAI ? "{}" : JSON.stringify({ cards }) })}\n\ndata: {"type":"response.completed"}\n\n`;
                    }
                    if (input.direction) {
                      (window.fillRequests ??= []).push(input);
                      const entries = (
                        input.direction === "word" ? [input.term] : ["train", "railway"]
                      ).map((word) => ({
                        word,
                        translations: [input.meaning || "tren", "ferrocarril"],
                        examples: ["A long train."],
                        exampleTranslation: "Un tren largo.",
                        hint: "On rails",
                        level: "A1",
                        context: "Travel",
                      }));
                      return `data: ${JSON.stringify({ type: "response.output_text.delta", delta: window.invalidAI ? "{}" : JSON.stringify({ entries }) })}\n\ndata: {"type":"response.completed"}\n\n`;
                    }
                    (window.generatedRequests ??= []).push(input);
                    const make = (word, translation) => ({
                      word,
                      translations: [translation],
                      examples: input.examples ? [`Example for ${word}.`] : [],
                      level: "B1",
                      context: "Everyday use",
                    });
                    const entries = [
                      ...(input.omitWords.length ? [] : [make("cab", "taxi")]),
                      ...Array.from({ length: input.count }, (_, i) =>
                        make(
                          `travel term ${input.omitWords.length + i + 1}`,
                          `translation ${input.omitWords.length + i + 1}`,
                        ),
                      ),
                    ];
                    return (
                      `data: ${JSON.stringify({ type: "response.output_text.delta", delta: JSON.stringify({ entries }) })}\n\n` +
                      `data: {"type":"response.completed"}\n\n`
                    );
                  })();
              Promise.resolve(window.pauseAI).then(() =>
                callback({
                  statusCode: 200,
                  headers: {},
                  async *[Symbol.asyncIterator]() {
                    yield new TextEncoder().encode(payload);
                  },
                  destroy() {},
                }),
              );
            },
          };
        },
      },
    };
    window.module = { exports: {} };
    window.mobileModuleRequests = [];
    window.require = (name) => {
      if (name !== "obsidian") {
        if (!window.mockAI) window.mobileModuleRequests.push(name);
        if (!window.mockAI || !Object.hasOwn(mockDesktop, name))
          throw Error(`Unavailable host module: ${name}`);
        return mockDesktop[name];
      }
      return {
        Plugin,
        ItemView,
        TFolder,
        Modal,
        Notice,
        Platform: {
          get isMobile() {
            return matchMedia("(pointer: coarse)").matches;
          },
          get isPhone() {
            return !!window.mockPhone;
          },
          get isDesktopApp() {
            return !!window.mockAI;
          },
          get isMacOS() {
            return !!window.mockAI;
          },
        },
        setTooltip: (el, text) => (el.dataset.hostTooltip = text),
      };
    };
    window.vault = vault;
  });
  await page.addScriptTag({ content: `(function(){${bundle}\n})();` });
  await page.evaluate(async () => {
    new window.module.exports.default().onload();
    await window.openView();
  });
  assert.deepEqual(await page.evaluate(() => window.mobileModuleRequests), []);
  return errors;
}

async function checkMenuLayout(panel, minRowHeight) {
  const layout = await panel.evaluate((el) => {
    const bounds = el.getBoundingClientRect();
    const trigger = el.previousElementSibling.getBoundingClientRect();
    const pane = el.closest(".library").getBoundingClientRect();
    const rows = [...el.querySelectorAll("button")];
    return {
      triggerGap: Math.max(bounds.top - trigger.bottom, trigger.top - bounds.bottom),
      inPane:
        bounds.left >= pane.left && bounds.right <= pane.right && bounds.bottom <= pane.bottom,
      topPadding: rows[0].getBoundingClientRect().top - bounds.top,
      bottomPadding: bounds.bottom - rows.at(-1).getBoundingClientRect().bottom,
      rows: rows.map((row) => {
        const label = row.querySelector(".context-label");
        const text = document.createRange();
        text.selectNodeContents(label);
        return {
          height: row.getBoundingClientRect().height,
          labelOffset: label.getBoundingClientRect().left - bounds.left,
          lines: text.getClientRects().length,
        };
      }),
    };
  });
  assert.equal(layout.triggerGap, 8);
  assert(layout.inPane);
  assert.equal(layout.topPadding, 5);
  assert.equal(layout.bottomPadding, layout.topPadding);
  for (const row of layout.rows) {
    assert.equal(row.height, minRowHeight);
    assert.equal(row.labelOffset, 38);
    assert.equal(row.lines, 1);
  }
}

async function checkHomeNavigation(page, headerHeight) {
  const sidebar = page.locator(".sidebar");
  const home = sidebar.getByRole("button", { name: "Lexicon — Home" });
  const activate = (await page.evaluate(() => matchMedia("(pointer: coarse)").matches))
    ? (control, options) => control.tap(options)
    : (control, options) => control.click(options);
  const narrow = headerHeight === undefined;
  const opener = page.locator(".drawer-toggle");
  if (narrow) {
    await opener.waitFor();
    assert(!(await sidebar.isVisible()));
    assert.equal(await opener.getAttribute("aria-expanded"), "false");
    const heading = page.locator(".page-title");
    const content = page.locator(".library");
    const nativeHeader = page.locator(".view-header");
    const bounds = await content.boundingBox();
    const title = await heading.boundingBox();
    const header = await nativeHeader.boundingBox();
    const toggle = await opener.boundingBox();
    assert(toggle.x + toggle.width <= title.x);
    assert(toggle.width >= 44 && toggle.height >= 44);

    await activate(opener);
    const close = sidebar.getByRole("button", { name: "Close sidebar" });
    await close.waitFor();
    assert.equal(await opener.getAttribute("aria-expanded"), "true");
    assert.equal(await opener.getAttribute("aria-controls"), await sidebar.getAttribute("id"));
    assert.deepEqual(await content.boundingBox(), bounds);
    assert.deepEqual(await heading.boundingBox(), title);
    assert.deepEqual(await nativeHeader.boundingBox(), header);
    assert(await content.evaluate((el) => el.inert));
    const drawer = await sidebar.boundingBox();
    assert.equal(drawer.x, bounds.x);
    assert.equal(drawer.y, bounds.y);
    const toolbarTop = await page.evaluate(
      () => document.querySelector(".mock-native-toolbar")?.getBoundingClientRect().top,
    );
    assert.equal(drawer.y + drawer.height, toolbarTop ?? bounds.y + bounds.height);
    assert(drawer.width < bounds.width);
    assert(await close.evaluate((el) => el === el.ownerDocument.activeElement));
    if (toolbarTop === undefined) {
      const layers = await content.evaluate((el) => {
        const label = el.querySelector(".activity-weekday").getBoundingClientRect();
        const { right } = el.getBoundingClientRect();
        const y = label.top + label.height / 2;
        // Include inert content in the hit test to check paint order.
        el.inert = false;
        const overLabel = document.elementFromPoint(label.left + label.width / 2, y);
        const overPage = document.elementFromPoint(right - 10, y);
        el.inert = true;
        return [!!overLabel?.closest(".sidebar"), !!overPage?.matches(".sidebar-backdrop")];
      });
      assert.deepEqual(layers, [true, true]);
    }

    await close.press("Escape");
    await sidebar.waitFor({ state: "hidden" });
    assert.deepEqual(await content.boundingBox(), bounds);
    assert.deepEqual(await heading.boundingBox(), title);
    assert(await opener.evaluate((el) => el === el.ownerDocument.activeElement));
    assert(!(await content.evaluate((el) => el.inert)));
    await activate(opener);
    await activate(page.locator(".sidebar-backdrop"), {
      position: { x: bounds.width - 10, y: 30 },
    });
    await sidebar.waitFor({ state: "hidden" });
    assert(await opener.evaluate((el) => el === el.ownerDocument.activeElement));
    await activate(opener);
  } else {
    await sidebar.waitFor();
    assert(
      await home.evaluate(
        (el) => getComputedStyle(el).fontSize === getComputedStyle(el.closest(".sidebar")).fontSize,
      ),
    );
    const icon = await home.locator(".brand-mark").boundingBox();
    assert.equal(icon.width, 26);
    assert.equal(icon.height, 26);
    const header = await home.boundingBox();
    const toggle = await page.getByRole("button", { name: "Hide sidebar" }).boundingBox();
    assert.equal(header.height, headerHeight);
    assert(header.x + header.width <= toggle.x, JSON.stringify({ header, toggle }));
  }
  const title = await home.evaluate((el) => {
    const range = document.createRange();
    range.selectNode(el.lastChild);
    const bounds = range.getBoundingClientRect();
    const button = el.getBoundingClientRect();
    const icon = el.querySelector(".brand-mark").getBoundingClientRect();
    return {
      lines: range.getClientRects().length,
      startPadding: icon.left - button.left,
      endPadding: button.right - bounds.right,
    };
  });
  assert.equal(title.lines, 1);
  assert(Math.abs(title.startPadding - 12) < 0.5, JSON.stringify(title));
  assert(Math.abs(title.endPadding - 12) < 0.5, JSON.stringify(title));
  await activate(sidebar.getByRole("button", { name: "Settings", exact: true }));
  await page.getByRole("heading", { name: "Settings", exact: true }).waitFor();
  if (narrow) {
    await sidebar.waitFor({ state: "hidden" });
    await activate(opener);
  }
  await activate(home);
  await page.getByRole("heading", { name: "Home", exact: true }).waitFor();
  if (narrow) {
    await sidebar.waitFor({ state: "hidden" });
    await activate(opener);
  }
  assert.equal(await home.getAttribute("aria-current"), "page");
  if (narrow) await activate(sidebar.getByRole("button", { name: "Close sidebar" }));
}

async function checkDialogHeader(dialog) {
  const layout = await dialog.evaluate((el) => {
    const title = el.querySelector('[role="heading"]');
    const close = el.querySelector('[aria-label="Close dialog"]');
    const content = el.querySelector(".modal-content").getBoundingClientRect();
    const titleBounds = title.getBoundingClientRect();
    const closeBounds = close.getBoundingClientRect();
    const center = ({ top, height }) => top + height / 2;
    const targetSize = matchMedia("(pointer: coarse)").matches ? 44 : 32;
    return {
      sharedRow: title.parentElement === close.parentElement,
      centered: Math.abs(center(titleBounds) - center(closeBounds)) < 1,
      leadingAligned: Math.abs(titleBounds.left - content.left) < 1,
      trailingAligned: Math.abs(closeBounds.right - content.right) < 1,
      contentGap: content.top - Math.max(titleBounds.bottom, closeBounds.bottom),
      usableTarget: closeBounds.width >= targetSize && closeBounds.height >= targetSize,
    };
  });
  assert.deepEqual(layout, {
    sharedRow: true,
    centered: true,
    leadingAligned: true,
    trailingAligned: true,
    contentGap: 16,
    usableTarget: true,
  });
}

async function checkEditorLayout(editor, { scrolls, top = 0, bottom, left = 0, right }) {
  const layout = await editor.evaluate((modal) => {
    const body = modal.querySelector(".modal-content");
    const header = modal.querySelector(".lexicon-dialog-header");
    const footer = modal.querySelector(".lexicon-editor-footer");
    const lastField = body.querySelector(".word-editor").lastElementChild;
    const start = body.scrollTop;
    const fixedRows = () => [
      header.getBoundingClientRect().top,
      footer.getBoundingClientRect().top,
    ];
    const before = fixedRows();
    body.scrollTop = body.scrollHeight;
    const deadSpace =
      body.getBoundingClientRect().bottom - lastField.getBoundingClientRect().bottom;
    const rowsStayedPut = before.every((position, index) => position === fixedRows()[index]);
    body.scrollTop = start;
    return {
      bounds: modal.getBoundingClientRect().toJSON(),
      scrolls: body.scrollHeight > body.clientHeight + 1,
      deadSpace,
      rowsStayedPut,
      separateRows:
        header.getBoundingClientRect().bottom <= body.getBoundingClientRect().top &&
        body.getBoundingClientRect().bottom <= footer.getBoundingClientRect().top,
      hasOtherScrollers: [modal, ...body.querySelectorAll("*")].some(
        (el) =>
          !el.matches("input, textarea, select") &&
          el.scrollHeight > el.clientHeight + 1 &&
          ["auto", "scroll"].includes(getComputedStyle(el).overflowY),
      ),
      footerTargets: [...footer.querySelectorAll("button")].map((button) => {
        const { x, y, width, height } = button.getBoundingClientRect();
        return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
      }),
    };
  });
  assert.equal(layout.scrolls, scrolls);
  assert(Math.abs(layout.deadSpace) <= 1, JSON.stringify(layout));
  assert(layout.rowsStayedPut && layout.separateRows && !layout.hasOtherScrollers);
  assert.deepEqual(layout.footerTargets, [true, true, true]);
  assert(layout.bounds.left >= left && layout.bounds.right <= right, JSON.stringify(layout));
  assert(layout.bounds.top >= top && layout.bounds.bottom <= bottom, JSON.stringify(layout));
  return layout.bounds;
}

async function checkFileRequirements(panel, { scrolls = false } = {}) {
  await panel.waitFor();
  const layout = await panel.evaluate((el) => {
    const style = getComputedStyle(el);
    const bounds = el.getBoundingClientRect();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const gap = parseFloat(style.getPropertyValue("--space-8"));
    const padding = parseFloat(style.getPropertyValue("--space-16"));
    const rows = [...el.children].map((row) => row.getBoundingClientRect());
    const contentTop = bounds.top + parseFloat(style.borderTopWidth) + padding;
    const contentBottom = bounds.bottom - parseFloat(style.borderBottomWidth) - padding;
    const contentRight = bounds.right - parseFloat(style.borderRightWidth) - padding;
    return {
      scrolls: el.scrollHeight > el.clientHeight,
      width: bounds.width,
      expectedWidth: Math.min(24 * rem, innerWidth - 2 * rem),
      height: bounds.height,
      maxHeight: innerHeight - 2 * rem,
      gaps: rows.slice(1).map((row, i) => row.top - rows[i].bottom - gap),
      topPadding: rows[0].top - contentTop,
      bottomPadding: contentBottom - rows.at(-1).bottom,
      actionInset: contentRight - el.querySelector("button").getBoundingClientRect().right,
    };
  });
  const details = JSON.stringify(layout);
  assert(Math.abs(layout.width - layout.expectedWidth) <= 1, details);
  assert(layout.height <= layout.maxHeight + 1, details);
  assert.equal(layout.scrolls, scrolls, details);
  if (!scrolls) {
    for (const delta of [
      ...layout.gaps,
      layout.topPadding,
      layout.bottomPadding,
      layout.actionInset,
    ])
      assert(Math.abs(delta) <= 1, details);
  }
}

try {
  const touch = await browser.newPage({
    viewport: { width: 768, height: 1024 },
    hasTouch: true,
    isMobile: true,
    timezoneId: "UTC",
  });
  const touchErrors = await openLexicon(touch, { mockClock: false });
  await touch.getByRole("button", { name: "Initialize library" }).tap();
  await touch.getByRole("heading", { name: "Home", exact: true }).waitFor();
  assert(await touch.evaluate(() => matchMedia("(pointer: coarse)").matches));
  // Exercise the tablet sidebar with a larger host interface font.
  await touch.locator("#host").evaluate((el) => el.style.setProperty("--font-ui-small", "24px"));
  await checkHomeNavigation(touch, 44);
  await touch.setViewportSize({ width: 1024, height: 768 });
  await checkHomeNavigation(touch, 44);
  const nativeToolbar = await touch.evaluateHandle(() => {
    document.body.classList.add("is-mobile", "is-tablet", "has-native-chrome");
    const bar = document.createElement("div");
    bar.className = "mock-native-toolbar";
    bar.style.cssText =
      "position:fixed; inset:auto 0 0; height:var(--native-toolbar-clearance); z-index:100";
    document.body.style.setProperty("--native-toolbar-clearance", "70px");
    document.body.append(bar);
    return bar;
  });
  await touch.locator("#host").evaluate((el) => (el.style.width = "512px"));
  await checkHomeNavigation(touch);
  await touch.locator("#host").evaluate((el) => (el.style.width = ""));
  await touch.setViewportSize({ width: 375, height: 667 });
  await touch.evaluate(() => {
    document.body.classList.replace("is-tablet", "is-phone");
    document.body.style.setProperty("--native-toolbar-clearance", "96px");
  });
  await checkHomeNavigation(touch);
  const touchButton = (name) => touch.getByRole("button", { name, exact: true });
  const drawer = touch.getByRole("navigation", { name: "Navigation" });
  await touchButton("Open sidebar").tap();
  await touch.setViewportSize({ width: 375, height: 244 });
  const settings = drawer.getByRole("button", { name: "Settings", exact: true });
  await settings.tap();
  await touch.getByRole("heading", { name: "Settings", exact: true }).waitFor();
  await touch.setViewportSize({ width: 375, height: 667 });
  await touchButton("Open sidebar").tap();
  await touchButton("Lexicon — Home").tap();
  await nativeToolbar.evaluate((bar) => {
    bar.remove();
    document.body.classList.remove("is-mobile", "is-phone", "has-native-chrome");
    document.body.style.removeProperty("--native-toolbar-clearance");
  });
  const drawerAddLanguage = drawer.getByRole("button", { name: "Add language", exact: true });
  await touchButton("Open sidebar").tap();
  await drawerAddLanguage.tap();
  await touch.getByRole("dialog", { name: "Add language", exact: true }).waitFor();
  assert(!(await touch.locator(".sidebar").isVisible()));
  await touchButton("Close dialog").tap();
  await touch
    .getByRole("dialog", { name: "Add language", exact: true })
    .waitFor({ state: "hidden" });
  assert(await touchButton("Open sidebar").evaluate((el) => el === el.ownerDocument.activeElement));
  await touchButton("Open sidebar").tap();
  await drawerAddLanguage.tap();
  await touch.getByRole("searchbox", { name: "Search languages" }).fill("French");
  await touchButton("Add French").press("Enter");
  await touch.getByRole("heading", { name: "French", exact: true }).waitFor();
  await touchButton("Open sidebar").tap();
  await touchButton("Lexicon — Home").tap();
  await touchButton("Open sidebar").tap();
  await drawer.getByRole("button", { name: "French", exact: true }).tap();
  await touch.getByRole("heading", { name: "French", exact: true }).waitFor();
  assert(!(await touch.locator(".sidebar").isVisible()));
  await touchButton("Add topic").press("Enter");
  await touch.getByLabel("Topic name").fill("Mobile vocabulary");
  await touchButton("Create topic").press("Enter");
  await touch.getByRole("heading", { name: "Mobile vocabulary", exact: true }).waitFor();
  assert.equal(await touchButton("Generate").count(), 0);
  assert.equal(await touch.locator(".words-toolbar-divider").count(), 0);
  await touchButton("Add word").press("Enter");
  const editor = touch.getByRole("dialog", { name: "Add word" });
  await checkDialogHeader(editor);
  await editor.getByLabel("Word or phrase").fill("bonjour");
  await editor.getByLabel("Meaning or translation", { exact: true }).fill("hi");
  assert.equal(await editor.getByRole("button", { name: "Fill with AI" }).count(), 0);
  assert.equal(await editor.getByLabel("Translate into").count(), 0);
  await editor.getByRole("button", { name: "Add word", exact: true }).press("Enter");
  await touchButton("Edit bonjour").press("Enter");
  const edit = touch.getByRole("dialog", { name: "Edit word" });
  const hostModalStyles = await touch.addStyleTag({
    content: `.is-tablet.has-trailing-rail .modal-container { padding-right: var(--safe-area-inset-right); }
      .is-phone .modal.mod-lg { height: 100%; margin-top: auto; }
      .is-phone .modal-content { display: flex; padding: 16px 24px; }
      .is-mobile { --safe-area-inset-top: 24px; --safe-area-inset-right: 36px; --safe-area-inset-left: 20px; }`,
  });
  await touch.evaluate(() =>
    document.body.classList.add("is-mobile", "is-tablet", "has-trailing-rail"),
  );
  await edit.evaluate((el) => el.classList.add("mod-lg"));
  await touch.setViewportSize({ width: 768, height: 1024 });
  await touch.waitForFunction(
    () =>
      document
        .querySelector(".lexicon-editor")
        .style.getPropertyValue("--editor-viewport-width") === "768px",
  );
  const short = await checkEditorLayout(edit, {
    scrolls: false,
    top: 24,
    bottom: 990,
    left: 20,
    right: 732,
  });
  assert(short.width > 510 && short.height < 650, JSON.stringify(short));
  const examples = edit.getByText("Examples and hints", { exact: true });
  const details = edit.getByText("Additional details", { exact: true });
  await examples.tap();
  await details.tap();
  const expanded = await checkEditorLayout(edit, { scrolls: false, bottom: 990, right: 732 });
  assert(expanded.height > short.height);

  await touch.setViewportSize({ width: 1024, height: 768 });
  const context = edit.getByLabel("Usage context");
  await context.focus();
  await touch.evaluate(() =>
    document.documentElement.style.setProperty("--keyboard-height", "460px"),
  );
  await checkEditorLayout(edit, { scrolls: true, top: 24, bottom: 308, right: 988 });
  await touch.waitForFunction(() => {
    const field = document.activeElement;
    const body = field?.closest(".modal-content");
    return body && field.getBoundingClientRect().bottom <= body.getBoundingClientRect().bottom + 1;
  });
  await touch.evaluate(() => {
    document.documentElement.style.removeProperty("--keyboard-height");
    document.body.classList.replace("is-tablet", "is-phone");
    document.body.classList.remove("has-trailing-rail");
  });
  await touch.setViewportSize({ width: 375, height: 667 });
  // Simulate an OS keyboard that resizes and pans the visual viewport without
  // changing the layout viewport or Obsidian's keyboard variable.
  await touch.evaluate(() => {
    Object.defineProperties(visualViewport, {
      height: { configurable: true, value: 320 },
      offsetTop: { configurable: true, value: 40 },
    });
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await checkEditorLayout(edit, { scrolls: true, top: 64, bottom: 360, left: 20, right: 339 });
  await touch.evaluate(() => {
    delete visualViewport.height;
    delete visualViewport.offsetTop;
    visualViewport.dispatchEvent(new Event("resize"));
  });
  await checkEditorLayout(edit, { scrolls: true, bottom: 633, right: 339 });
  await details.tap();
  await examples.tap();
  const collapsed = await checkEditorLayout(edit, { scrolls: false, bottom: 633, right: 339 });
  assert(collapsed.height < 575, JSON.stringify(collapsed));

  await touch.getByLabel("Meaning or translation", { exact: true }).fill("hello");
  await touchButton("Save changes").press("Enter");
  await touch.locator(".dictionary-meaning").getByText("hello", { exact: true }).waitFor();
  await hostModalStyles.evaluate((el) => el.remove());
  await touch.evaluate(() => document.body.classList.remove("is-mobile", "is-phone"));

  await touch.locator(".topic-back").press("Enter");
  await touchButton("Import words").press("Enter");
  const csvDialog = touch.getByRole("dialog", { name: "Import words" });
  assert.equal(await csvDialog.getByText(/ChatGPT|Automatically assign topics/).count(), 0);
  assert.equal(await csvDialog.getByLabel("Translate into").count(), 0);
  const touchRequirements = csvDialog.locator(".file-requirements");
  const touchRequirementsTrigger = touchButton("File requirements");
  for (const [device, width, height] of [
    ["is-phone", 667, 375],
    ["is-phone", 375, 667],
    ["is-tablet", 1024, 768],
    ["is-tablet", 512, 768],
  ]) {
    await touch.evaluate((deviceClass) => {
      document.body.classList.remove("is-phone", "is-tablet");
      document.body.classList.add("is-mobile", deviceClass);
    }, device);
    await touch.setViewportSize({ width, height });
    await touchRequirementsTrigger.tap();
    await checkFileRequirements(touchRequirements);
    await touchRequirements.getByRole("button", { name: "Done" }).tap();
    await touchRequirements.waitFor({ state: "hidden" });
    assert(await touchRequirementsTrigger.isVisible());
  }
  await touch.evaluate(() => document.body.classList.remove("is-mobile", "is-tablet"));
  await touch.setViewportSize({ width: 375, height: 667 });
  const csvFile = csvDialog.locator('input[type="file"]');
  assert.equal(await csvFile.getAttribute("accept"), ".csv,text/csv");
  await csvFile.setInputFiles({
    name: "words.csv",
    mimeType: "text/csv",
    buffer: Buffer.from('\ufeffword,translation\r\n"au revoir, ami","goodbye, ""friend"""\r\n'),
  });
  await csvDialog.getByLabel("Destination topic").selectOption({ label: "Mobile vocabulary" });
  await touchButton("Review CSV").press("Enter");
  await touchButton("Import 1 selected").press("Enter");
  await csvDialog.getByText("1 imported · 0 skipped · 0 failed", { exact: true }).waitFor();
  await touchButton("Open destination topic").press("Enter");
  await touchButton("Edit au revoir, ami").waitFor();
  await touch.getByText('goodbye, "friend"', { exact: true }).waitFor();
  assert.deepEqual(touchErrors, []);
  await touch.close();

  const page = await browser.newPage({ viewport: { width: 1440, height: 800 }, timezoneId: "UTC" });
  const errors = await openLexicon(page);
  const host = page.locator("#host");
  const button = (name) => page.getByRole("button", { name, exact: true });
  const spanishSidebarButton = page.locator(".sidebar .nav-item").filter({ hasText: "Spanish" });
  const spanishSidebarCount = spanishSidebarButton.locator(".nav-count");
  const studySummary = page.getByRole("region", { name: "Study summary" });
  async function checkStudySummary(practice, fresh, progress, description) {
    assert.deepEqual(await studySummary.locator("dt").allTextContents(), [
      "To practice",
      "New words",
    ]);
    assert.deepEqual(await studySummary.locator("dd").allTextContents(), [practice, fresh]);
    const meter = studySummary.getByRole("progressbar", { name: "Introduced words" });
    assert.equal(await meter.getAttribute("value"), String(progress));
    assert.equal(await page.getByRole("progressbar").count(), 1);
    await studySummary.getByText(description, { exact: true }).waitFor();
    assert.equal(await studySummary.getByRole("button").locator("svg").count(), 1);
  }
  const heading = (name) => page.getByRole("heading", { name, exact: true }).waitFor();
  const text = (value) => page.getByText(value, { exact: true }).waitFor();
  const navigate = async (name, keyboard = false) => {
    const destination = page.locator(".sidebar").getByRole("button", { name, exact: true });
    const activate = (control) => (keyboard ? control.press("Enter") : control.click());
    if ((await host.boundingBox()).width <= 600) await activate(button("Open sidebar"));
    await activate(destination);
  };
  const home = () => navigate("Lexicon — Home");
  const openLanguage = async (name) => {
    await home();
    await page.locator(".daily-entry").getByRole("button", { name, exact: true }).click();
    await heading(name);
  };
  const homeAddLanguage = page
    .getByRole("region", { name: "My languages" })
    .getByRole("button", { name: "Add language" });
  const addLanguage = () => navigate("Add language");
  const resizePane = async (width) => {
    await host.evaluate((el, width) => (el.style.width = `${width}px`), width);
    await page.waitForFunction((narrow) => {
      const workspace = document.querySelector(".pf-workspace");
      return !workspace || workspace.classList.contains("narrow") === narrow;
    }, width <= 600);
  };
  const dark = (enabled) =>
    host.evaluate(
      (el, enabled) => el.ownerDocument.body.classList.toggle("theme-dark", enabled),
      enabled,
    );
  const fit = async () => {
    assert.deepEqual(
      await page.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll(
            ".pf, .sidebar, .library, .single-scroll, .study, .dictionary-list, .activity",
          ),
        ]
          .filter((el) => el.scrollWidth > el.clientWidth + 1)
          .map((el) => `${el.className || el.tagName}: ${el.scrollWidth} > ${el.clientWidth}`),
      ),
      [],
    );
    assert.equal(await host.evaluate((el) => getComputedStyle(el).overflowY), "hidden");
    assert.equal((await host.locator(".pf").boundingBox()).height, 760);
  };
  const touchSize = async (control) => assert((await control.boundingBox()).height >= 44);
  const narrowDialog = async (name) => {
    await page.setViewportSize({ width: 320, height: 500 });
    const modal = page.locator(".lexicon-dialog .modal");
    const bounds = await modal.boundingBox();
    console.log("Compact dialog", name, bounds);
    assert(
      bounds.x >= 0 &&
        bounds.y >= 0 &&
        bounds.width + bounds.x <= 321 &&
        bounds.height + bounds.y <= 501,
    );
    assert(
      await modal.locator(".modal-content").evaluate((el) => el.scrollWidth <= el.clientWidth + 1),
    );
    await checkDialogHeader(modal);
    await capture(name);
    await page.setViewportSize({ width: 1440, height: 800 });
  };
  const contrast = async (selector) => {
    const ratios = await page.locator(selector).evaluateAll((elements) =>
      elements.map((el) => {
        const rgba = (value) => value.match(/[\d.]+/g).map(Number);
        const base = rgba(getComputedStyle(el.closest(".pf")).backgroundColor);
        const { backgroundColor, color } = getComputedStyle(el);
        const tint = rgba(backgroundColor);
        const alpha = tint[3] ?? 1;
        const lum = (rgb) =>
          rgb.slice(0, 3).reduce((sum, c, i) => {
            const x = c / 255;
            return (
              sum +
              [0.2126, 0.7152, 0.0722][i] *
                (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4)
            );
          }, 0);
        const fg = lum(rgba(color)),
          bg = lum(base.map((c, i) => c * (1 - alpha) + tint[i] * alpha));
        return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
      }),
    );
    assert(ratios.length && Math.min(...ratios) >= 4.5, `${selector}: ${ratios}`);
    console.log("Contrast", selector, ratios);
  };
  const capture = async (name) => {
    if (process.env.SHOTS)
      await page.screenshot({ path: `docs/design/ui-refinement/${process.env.SHOTS}-${name}.png` });
  };
  async function measure(name, checkLayout) {
    const bounds = () =>
      host.evaluate(async (host) => {
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const rect = (selector) => host.querySelector(selector).getBoundingClientRect();
        const root = rect(".pf");
        return [
          root.height,
          ...[".library", ".library-header", ".page-title", ".page-grid"].map(
            (s) => rect(s).top - root.top,
          ),
          host.querySelector(".library").scrollTop,
        ];
      });
    for (const width of [768, 1024, 1440]) {
      await resizePane(width);
      const before = await bounds();
      await checkLayout?.();
      if (width === 1024) await capture(name);
      for (let i = 0; i < 2; i++) {
        await button("Hide sidebar").evaluate((el) => el.click());
        const after = await bounds();
        if (!i) await checkLayout?.();
        if (!i) console.log(name, width, before, after);
        if (!i && width === 1024 && name === "home") await capture("collapsed");
        await fit();
        await button("Show sidebar").evaluate((el) => el.click());
        const restored = await bounds();
        for (const values of [after, restored])
          values.forEach((v, j) => assert(Math.abs(v - before[j]) <= 1));
      }
    }
    await resizePane(375);
  }
  const markdown = (prefix) =>
    page.evaluate(
      (prefix) => window.vault.getMarkdownFiles().filter(({ path }) => path.startsWith(prefix)),
      prefix,
    );
  const ratings = async () =>
    (await markdown("Flashcards/Reviews/")).filter(({ path }) => !path.includes("/Undo/"));
  const activity = page.getByRole("region", { name: "Study activity" });
  const activityGrid = activity.locator(".activity-grid");
  const day = (date) => activity.locator(`[data-date="${date}"]`);
  const today = day("2026-01-15");
  const answerCount = async (count) =>
    assert.equal(
      await today.getAttribute("aria-label"),
      `January 15, 2026 · ${count} ${count === 1 ? "answer" : "answers"}`,
    );
  const prompt = (word) => page.locator(".study-prompt").getByText(word, { exact: true }).waitFor();
  const grade = (name) => page.locator(`[data-grade="${name}"]`);
  const choose = (name) => page.getByRole("radio", { name, exact: true }).check();
  const reload = () =>
    page.evaluate(async () => {
      await window.view.onClose();
      await window.openView();
    });
  const refresh = () => host.evaluate((el) => el.dispatchEvent(new CustomEvent("pf-refresh")));
  const openTopic = (name) => page.locator(".topic-link").filter({ hasText: name }).click();
  const meaningField = (scope = page) =>
    scope.getByLabel("Meaning or translation", { exact: true });
  const examplesSummary = page
    .locator(".word-options > summary")
    .filter({ hasText: "Examples and hints" });
  async function addTopic(name) {
    await button("Add topic").click();
    await page.getByLabel("Topic name").fill(name);
    await button("Create topic").click();
    await heading(name);
  }
  async function addWord(word, meaning, details = {}) {
    await button("Add word").click();
    await page.getByLabel("Word or phrase").fill(word);
    await meaningField().fill(meaning);
    if (Object.keys(details).length) await examplesSummary.click();
    for (const [label, value] of Object.entries(details))
      await page.getByLabel(label, { exact: true }).fill(value);
    await button("Add word").click();
    await text(word);
  }
  async function start(name) {
    await button(name).click();
    await heading("Study session");
    assert(await host.locator("main").evaluate((el) => el.inert));
    assert.equal(await page.getByRole("navigation").count(), 0);
  }

  await resizePane(375);
  await button("Initialize library").click();
  await heading("Home");
  await resizePane(1440);
  await checkHomeNavigation(page, 38);
  await resizePane(601);
  await button("Hide sidebar").click();
  await resizePane(600);
  await checkHomeNavigation(page);
  await button("Open sidebar").click();
  await resizePane(601);
  await button("Show sidebar").waitFor();
  assert(!(await page.locator(".sidebar-backdrop").isVisible()));
  await button("Show sidebar").click();
  await resizePane(375);
  assert.equal(
    await page.locator("[data-other-view]").evaluate((el) => getComputedStyle(el).backgroundColor),
    "rgb(255, 255, 255)",
  );
  await fit();
  async function checkHeatmap() {
    await activity.getByText("Last 12 months").waitFor();
    const layout = await activityGrid.evaluate((el) => {
      const viewport = el.parentElement.getBoundingClientRect();
      const latest = el.querySelector('[data-date="2026-01-15"]').getBoundingClientRect();
      const previousWeek = el.querySelector('[data-date="2026-01-08"]').getBoundingClientRect();
      const yesterday = el.querySelector('[data-date="2026-01-14"]').getBoundingClientRect();
      const monday = el.querySelector('[data-date="2026-01-12"]').getBoundingClientRect();
      const label = el.querySelector(".activity-weekday").getBoundingClientRect();
      const january = [...el.querySelectorAll(".activity-month")].at(-1).getBoundingClientRect();
      const first = el.querySelector('[data-date="2026-01-01"]').getBoundingClientRect();
      return {
        cell: [latest.width, latest.height],
        gap: [latest.left - previousWeek.right, latest.top - yesterday.bottom],
        latestAtEnd: Math.abs(latest.right - viewport.right) < 1,
        weekdayAligned: Math.abs(monday.top + monday.height / 2 - label.top - label.height / 2) < 1,
        monthAligned: Math.abs(first.left - january.left) < 1,
      };
    });
    assert.deepEqual(layout, {
      cell: [13, 13],
      gap: [3, 3],
      latestAtEnd: true,
      weekdayAligned: true,
      monthAligned: true,
    });
    assert.equal(await day("2025-01-15").count(), 0);
    assert.equal(await day("2025-01-16").count(), 1);
    assert.equal(await day("2026-01-16").count(), 0);
  }
  async function scrollToOldest() {
    const positions = await activityGrid.evaluate((grid) => {
      const viewport = grid.parentElement;
      const labels = [...grid.querySelectorAll(".activity-weekday")];
      const labelPositions = () => labels.map((label) => label.getBoundingClientRect().left);
      const before = labelPositions();
      viewport.scrollLeft = -viewport.scrollWidth;
      const oldest = grid.querySelector('[data-date="2025-01-16"]').getBoundingClientRect();
      return {
        before,
        after: labelPositions(),
        left: viewport.getBoundingClientRect().left,
        labelRight: labels[0].getBoundingClientRect().right,
        oldestLeft: oldest.left,
        scrolled: viewport.scrollLeft < 0,
      };
    });
    assert(positions.scrolled);
    assert.deepEqual(positions.after, positions.before);
    assert(positions.after.every((left) => Math.abs(left - positions.left) < 1));
    assert(positions.oldestLeft >= positions.labelRight);
  }
  await activity.getByText("0 cards studied today", { exact: true }).waitFor();
  await activity.getByText("0-day streak", { exact: true }).waitFor();
  await checkHeatmap();
  await scrollToOldest();

  // Home opens the picker even at widths where the sidebar is hidden.
  await touchSize(homeAddLanguage);
  await page.setViewportSize({ width: 320, height: 360 });
  await homeAddLanguage.scrollIntoViewIfNeeded();
  // Let WebKit apply the viewport resize and scroll before sending pointer input.
  await page.evaluate(
    () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))),
  );
  await homeAddLanguage.click();
  const languageDialog = page.getByRole("dialog", { name: "Add language", exact: true });
  const languageSearch = languageDialog.getByRole("searchbox", { name: "Search languages" });
  const languageResults = languageDialog.getByRole("list", { name: "Languages" });
  assert(await languageSearch.evaluate((el) => el === el.ownerDocument.activeElement));
  assert.deepEqual(await languageResults.locator("strong").allTextContents(), [
    "Arabic",
    "Chinese",
    "English",
    "French",
    "German",
    "Italian",
    "Japanese",
    "Korean",
    "Spanish",
  ]);
  const english = languageResults.getByRole("listitem").filter({ hasText: "English" });
  assert.equal(await english.locator(".flag").textContent(), "🇬🇧");
  assert.equal(await english.locator("small").count(), 0);
  assert.match(
    await languageResults.getByRole("button", { name: "Add French" }).innerText(),
    /🇫🇷\s+French\s+Français/,
  );
  assert.equal(await languageDialog.getByRole("status").count(), 0);
  const pickerBounds = await languageDialog.boundingBox();
  assert(
    pickerBounds.x >= 0 &&
      pickerBounds.y >= 0 &&
      pickerBounds.x + pickerBounds.width <= 321 &&
      pickerBounds.y + pickerBounds.height <= 361,
  );
  const searchTop = (await languageSearch.boundingBox()).y;
  assert(
    await languageResults.evaluate((el) => {
      el.scrollTop = el.scrollHeight;
      return el.scrollTop > 0;
    }),
  );
  assert.equal((await languageSearch.boundingBox()).y, searchTop);
  await languageDialog.getByRole("button", { name: "Close dialog" }).click();
  await languageDialog.waitFor({ state: "hidden" });
  await heading("Home");
  await page.setViewportSize({ width: 1440, height: 800 });
  await homeAddLanguage.click();
  await languageSearch.fill("not a real language");
  await text("No matching languages.");
  await languageSearch.fill("Franc\u0327ais");
  const french = languageResults.getByRole("button", { name: "Add French", exact: true });
  assert.equal(await languageResults.getByRole("listitem").count(), 1);
  const availableIcon = await french.locator("svg path").getAttribute("d");
  await french.click();
  await languageDialog.waitFor({ state: "hidden" });
  await heading("French");
  await checkHeatmap();
  await scrollToOldest();
  await answerCount(0);
  await page.getByLabel("Language options").click();
  assert.equal(await button("Rename language").count(), 0);
  await button("Delete language").click();
  await heading("Delete French?");
  await button("Delete language").click();
  await heading("Home");
  await checkHeatmap();
  assert.equal((await markdown("Flashcards/Languages/")).length, 0);
  await resizePane(1024);
  const sidebarAddLanguage = page.locator(".sidebar").getByRole("button", { name: "Add language" });
  await addLanguage();
  await languageDialog.waitFor();
  await french.click();
  await languageDialog.waitFor({ state: "hidden" });
  await heading("French");
  await addLanguage();
  await languageSearch.fill("French");
  const addedFrench = languageResults.getByRole("button", { name: "French (added)", exact: true });
  assert(await addedFrench.isDisabled());
  assert.notEqual(await addedFrench.locator("svg path").getAttribute("d"), availableIcon);
  await page.keyboard.press("Escape");
  await languageDialog.waitFor({ state: "hidden" });
  await heading("French");
  assert(await sidebarAddLanguage.evaluate((el) => el === el.ownerDocument.activeElement));
  assert.equal((await markdown("Flashcards/Languages/")).length, 1);
  await resizePane(375);

  await openLanguage("English");
  await checkStudySummary("0", "0", 0, "0 of 0 words introduced");
  await addTopic("Greetings");
  await checkStudySummary("0", "0", 0, "0 of 0 words introduced");
  await text("No words in this topic yet.");
  assert.equal(await page.getByRole("searchbox", { name: "Search vocabulary" }).count(), 0);
  await addWord("window", "an opening in a wall");
  await openLanguage("Spanish");
  await addTopic("Food & drinks");
  await addWord("el café", "Café con leche", {
    Hint: "Think morning beverage",
    Example: "Un café, por favor.",
  });
  await addWord("el queso", "cheese", {
    Example: "El queso está en la mesa.",
    "Example translation or note": "**Cheese**",
  });
  for (const name of ["Animals", "Colors", "Directions", "Numbers", "Travel"]) {
    await button("Spanish").click();
    if (name === "Travel") {
      assert.equal(await page.locator(".topic-link").count(), 5);
      assert.equal(await button("See all topics").count(), 0);
    }
    await addTopic(name);
  }
  await button("Spanish").click();
  await heading("Topics 6");
  await checkStudySummary("0", "2", 0, "0 of 2 words introduced");
  assert.equal(await spanishSidebarButton.count(), 1);
  assert.equal(await spanishSidebarCount.count(), 0);
  const topics = page.getByRole("region", { name: "Topics 6", exact: true });
  assert.equal(await topics.getAttribute("aria-label"), null);
  assert.deepEqual(
    await topics
      .locator(".toolbar button")
      .evaluateAll((buttons) => buttons.map((el) => el.getAttribute("aria-label"))),
    ["Add topic"],
  );
  const topicList = topics.getByRole("list");
  assert.equal(await topicList.getByRole("listitem").count(), 5);
  const foodTopic = page.locator(".topic-link").filter({ hasText: "Food & drinks" });
  assert.equal(await foodTopic.innerText(), "Food & drinks\n2 words");
  const seeAllTopics = button("See all topics");
  const listBounds = await topicList.boundingBox();
  assert((await seeAllTopics.boundingBox()).y >= listBounds.y + listBounds.height);
  await seeAllTopics.press("Enter");
  assert.equal(await seeAllTopics.count(), 0);
  assert.equal(await topicList.getByRole("listitem").count(), 6);
  const travelTopic = topicList.getByRole("button", { name: "Travel 0 words", exact: true });
  assert(await travelTopic.evaluate((el) => el === document.activeElement));
  await measure("topics");
  await openLanguage("Spanish");
  assert.equal(await topicList.getByRole("listitem").count(), 5);
  await measure("language");
  await home();
  assert.equal(await button("Import words").count(), 0);
  const spanishRow = page.locator(".daily-entry").filter({ has: button("Spanish") });
  const languageLink = await spanishRow.locator(".daily-language-link").boundingBox();
  const studyAction = await spanishRow.getByRole("button", { name: /Study/ }).boundingBox();
  assert(studyAction.x - (languageLink.x + languageLink.width) >= 8);
  async function checkHomeAlignment() {
    const layout = await host.locator(".home").evaluate((home) => {
      const rect = (selector) => home.querySelector(selector).getBoundingClientRect();
      return {
        languagesHeading: rect(".panel-section h2").left,
        activityHeading: rect(".activity-header h2").left,
        right: rect(".activity-scroll").right,
        edges: {
          "latest heatmap cell": rect('[data-date="2026-01-15"]').right,
          "activity metadata": rect(".activity-header span").right,
          "activity legend": rect(".activity-legend span:last-child").right,
          "Add language button": rect(".toolbar button").right,
        },
        rows: [...home.querySelectorAll(".daily-entry")].map((row) => ({
          divider: row.getBoundingClientRect().right,
          study: row.querySelector(".primary").getBoundingClientRect().right,
        })),
      };
    });
    assert(
      Math.abs(layout.languagesHeading - layout.activityHeading) < 1,
      "Home heading alignment",
    );
    for (const [label, edge] of Object.entries(layout.edges)) {
      assert(
        Math.abs(edge - layout.right) < 1,
        `${label}: ${edge} should align at ${layout.right}`,
      );
    }
    assert(layout.rows.length > 1);
    for (const { divider, study } of layout.rows) {
      assert(
        Math.abs(divider - layout.right) < 1,
        `List divider: ${divider} should align at ${layout.right}`,
      );
      assert(
        Math.abs(study - layout.right) < 1,
        `Study button: ${study} should align at ${layout.right}`,
      );
    }
  }
  await measure("home", checkHomeAlignment);
  await checkHomeAlignment();
  await button("Open sidebar").press("Enter");
  await checkHomeAlignment();
  await button("Close sidebar").press("Enter");
  await navigate("Settings");
  assert.equal(await button("Import words").count(), 0);
  await measure("settings");
  await openLanguage("Spanish");
  await openTopic("Food & drinks");
  assert.equal(await page.locator(".page-title svg").count(), 0);
  await checkStudySummary("0", "2", 0, "0 of 2 words introduced");
  await measure("topic");
  assert.equal(await page.locator(".topic-vocabulary .word-row").count(), 2);
  assert.equal(await page.getByLabel("Filter", { exact: true }).count(), 1);
  assert.equal(await page.getByLabel("Sort", { exact: true }).count(), 1);
  assert.equal(await button("Add word").getAttribute("data-host-tooltip"), "Add word");
  assert.equal(await button("Import words").count(), 0);
  await openLanguage("Spanish");
  await resizePane(1024);
  const importAction = button("Import words");
  assert.deepEqual(
    await page
      .locator(".library-header .actions [aria-label]")
      .evaluateAll((controls) => controls.map((el) => el.getAttribute("aria-label"))),
    ["Import words", "Search words", "Language options"],
  );
  const importLabel = importAction.getByText("Import words", { exact: true });
  assert(await importLabel.isVisible());
  assert.equal(await importAction.locator("svg").count(), 1);
  assert.equal(
    await page.locator(".library button.primary").getAttribute("aria-label"),
    "Study all: Spanish",
  );
  await resizePane(375);
  assert.equal(await importLabel.isVisible(), false);
  await touchSize(importAction);
  await importAction.click();
  await heading("Import words");
  assert.equal(await page.getByText(/ChatGPT|Automatically assign topics/).count(), 0);
  const fileRequirements = page.locator(".file-requirements");
  const fileRequirementsTrigger = button("File requirements");
  await fileRequirementsTrigger.press("Enter");
  await checkFileRequirements(fileRequirements);
  await page.keyboard.press("Escape");
  await fileRequirements.waitFor({ state: "hidden" });
  assert(await fileRequirementsTrigger.isVisible());
  await page.setViewportSize({ width: 375, height: 800 });
  await fileRequirementsTrigger.click();
  await checkFileRequirements(fileRequirements);
  await page.setViewportSize({ width: 375, height: 140 });
  await checkFileRequirements(fileRequirements, { scrolls: true });
  await fileRequirements.getByRole("button", { name: "Done" }).click();
  await fileRequirements.waitFor({ state: "hidden" });
  assert(await fileRequirementsTrigger.isVisible());
  await page.setViewportSize({ width: 1440, height: 800 });
  await button("Close dialog").click();
  assert(await importAction.evaluate((el) => el === document.activeElement));
  assert.equal(await page.locator(".topic-link").count(), 5);
  await button("Search words").click();
  const searchDialog = page.getByRole("dialog", { name: "Search vocabulary" });
  const scopedSearch = page.getByRole("searchbox", { name: "Search words in Spanish" });
  assert(await scopedSearch.evaluate((el) => el === document.activeElement));
  assert.equal(await host.locator(".topic-link").count(), 5);
  assert.equal(await searchDialog.getByRole("button", { name: /Filter|Sort/ }).count(), 0);
  assert.equal(await searchDialog.evaluate((el) => el.getBoundingClientRect().x), 384);
  await text("2 cards");
  await scopedSearch.fill("opening");
  await text("No matching words.");
  await button("Clear search").click();
  assert.equal(await scopedSearch.inputValue(), "");
  await text("2 cards");
  await scopedSearch.press("Escape");
  assert.equal(await scopedSearch.count(), 0);
  assert(await button("Search words").evaluate((el) => el === document.activeElement));
  await page.setViewportSize({ width: 820, height: 900 });
  await button("Search words").click();
  assert.equal((await searchDialog.boundingBox()).x, 74);
  assert.equal((await searchDialog.boundingBox()).y, 162);
  await page.mouse.click(10, 10);
  await searchDialog.waitFor({ state: "detached" });
  await page.setViewportSize({ width: 1440, height: 800 });
  await button("Search words").click();
  await scopedSearch.fill("CAFE\u0301 CON LECHE");
  await text("1 card");
  await capture("search");
  await fit();
  await page.locator(".word-row").click();
  await text("Un café, por favor.");
  await page.locator(".word-row").click();
  assert.equal(await scopedSearch.inputValue(), "CAFE\u0301 CON LECHE");
  await button("Open el café in Food & drinks").click();
  await heading("Food & drinks");
  await text("Un café, por favor.");
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const disclosure = page.locator(".word-disclosure:not([inert])");
  const row = page.locator(".word-row[aria-expanded]").first();
  const fullHeight = (await disclosure.boundingBox()).height;
  assert(fullHeight > 0);
  await row.press("Enter");
  await page.waitForFunction(() => document.querySelector(".word-disclosure").offsetHeight === 0);
  assert(
    await page
      .locator(".word-disclosure")
      .first()
      .evaluate((el) => el.inert),
  );
  await row.evaluate(async (el) => {
    el.click();
    await new Promise(requestAnimationFrame);
    el.click();
    await new Promise(requestAnimationFrame);
    el.click();
  });
  await page.waitForFunction(
    (height) =>
      document.querySelector(".word-disclosure").getBoundingClientRect().height === height,
    fullHeight,
  );
  await page.emulateMedia({ reducedMotion: "reduce" });
  await measure("expanded");
  await capture("narrow");
  for (const width of [320, 390, 480, 768, 1024, 1440]) {
    await resizePane(width);
    const gaps = await host.evaluate((el) => {
      const rects = [
        ".topic-back",
        ".library-header .toolbar",
        ".study-summary",
        ".words-toolbar",
        ".dictionary-list",
      ].map((s) => el.querySelector(s).getBoundingClientRect());
      return rects.slice(1).map((r, i) => r.top - rects[i].bottom);
    });
    console.log("Topic spacing", width, gaps);
    assert.deepEqual(gaps, [16, 24, 24, 12]);
    const headingRow = await page.locator(".page-heading").boundingBox();
    assert.equal(headingRow.x, (await page.locator(".study-summary").boundingBox()).x);
    assert.equal(headingRow.x, (await page.locator(".word-item").first().boundingBox()).x);
    assert.equal(await page.locator(".words-toolbar-divider").count(), 0);
    const toolbarButtons = await page
      .locator(".words-toolbar .actions :is(button, summary)")
      .evaluateAll((els) =>
        els.map((el) => ({
          label: el.getAttribute("aria-label") ?? el.textContent.trim(),
          top: el.getBoundingClientRect().top,
        })),
      );
    assert.deepEqual(
      toolbarButtons.map(({ label }) => label),
      ["Search words", "Filter", "Sort", "Add word"],
    );
    assert.equal(new Set(toolbarButtons.map(({ top }) => top)).size, 1);
    await fit();
  }
  await resizePane(390);
  const listTop = async () => (await page.locator(".dictionary-list").boundingBox()).y;
  const y = await listTop();
  const sortMenu = page.getByLabel("Sort", { exact: true });
  const filterMenu = page.getByLabel("Filter", { exact: true });
  const activeFilterMenu = page.getByLabel("Filter (1)", { exact: true });
  const vocabularyPanel = page.locator(".words-toolbar .context-panel");
  const menuItems = vocabularyPanel.locator("button");
  const selectedItem = menuItems.filter({ has: page.locator(".context-check svg") });
  const isFocused = (locator) => locator.evaluate((el) => el === document.activeElement);
  assert.equal(await sortMenu.getAttribute("data-host-tooltip"), "Sort");
  assert.equal(await filterMenu.getAttribute("data-host-tooltip"), "Filter");
  await page.evaluate(() => document.body.classList.add("is-mobile"));
  await sortMenu.press("Enter");
  await menuItems.first().waitFor();
  await checkMenuLayout(vocabularyPanel, 44);
  await capture("sort");
  assert.equal(await listTop(), y);
  assert.deepEqual(
    (await menuItems.allTextContents()).map((label) => label.trim()),
    ["Default", "Alphabetical", "Recently added"],
  );
  assert.equal((await selectedItem.textContent()).trim(), "Default");
  assert(await isFocused(button("Default")));
  await page.keyboard.press("ArrowDown");
  assert(await isFocused(button("Alphabetical")));
  await page.keyboard.press("Enter");
  await menuItems.first().waitFor({ state: "hidden" });
  assert(await isFocused(sortMenu));
  assert.match(await sortMenu.getAttribute("class"), /\bactive\b/);
  await sortMenu.click();
  assert.equal((await selectedItem.textContent()).trim(), "Alphabetical");
  await page.keyboard.press("Escape");
  assert(await isFocused(sortMenu));
  await filterMenu.click();
  await menuItems.first().waitFor();
  await checkMenuLayout(vocabularyPanel, 44);
  assert.equal(await listTop(), y);
  assert.deepEqual(
    (await menuItems.allTextContents()).map((label) => label.trim()),
    ["All words", "New", "To practice", "Introduced"],
  );
  assert.equal((await selectedItem.textContent()).trim(), "All words");
  assert.doesNotMatch((await filterMenu.getAttribute("class")) ?? "", /\bactive\b/);
  await button("New").click();
  await text("2 of 2 words");
  await menuItems.first().waitFor({ state: "hidden" });
  assert(await isFocused(activeFilterMenu));
  assert.match(await activeFilterMenu.getAttribute("class"), /\bactive\b/);
  assert.equal(await activeFilterMenu.getAttribute("data-host-tooltip"), "Filter (1)");
  await activeFilterMenu.click();
  assert.equal((await selectedItem.textContent()).trim(), "New");
  await capture("filter");
  await button("All words").click();
  await menuItems.first().waitFor({ state: "hidden" });
  await page.evaluate(() => document.body.classList.remove("is-mobile"));
  assert(await isFocused(filterMenu));
  assert.doesNotMatch((await filterMenu.getAttribute("class")) ?? "", /\bactive\b/);
  assert.match(await sortMenu.getAttribute("class"), /\bactive\b/);
  await filterMenu.click();
  await button("To practice").click();
  await text("No matching words.");
  await menuItems.first().waitFor({ state: "hidden" });
  assert.equal(await host.locator(".topic-vocabulary .word-row").count(), 0);
  await page.setViewportSize({ width: 390, height: 240 });
  await activeFilterMenu.scrollIntoViewIfNeeded();
  await activeFilterMenu.press("Enter");
  await vocabularyPanel.waitFor();
  assert(
    await vocabularyPanel.evaluate((el) => {
      const { top, bottom } = el.getBoundingClientRect();
      return top >= 0 && bottom <= innerHeight && el.scrollHeight > el.clientHeight;
    }),
  );
  await page.keyboard.press("Escape");
  await vocabularyPanel.waitFor({ state: "hidden" });
  await page.evaluate(() => (window.mockPhone = true));
  await page.setViewportSize({ width: 390, height: 740 });
  await button("Search words").click();
  const topicSearch = page.getByRole("searchbox", { name: "Search words in Food & drinks" });
  assert.deepEqual(await searchDialog.boundingBox(), { x: 0, y: 0, width: 390, height: 740 });
  await checkDialogHeader(searchDialog);
  await page.evaluate(() => document.body.style.setProperty("--keyboard-height", "300px"));
  assert.deepEqual(await searchDialog.boundingBox(), { x: 0, y: 0, width: 390, height: 440 });
  await topicSearch.fill("queso");
  await text("1 card");
  const cheeseRow = searchDialog.getByRole("listitem").filter({ hasText: "el queso" });
  const cheeseHeader = cheeseRow.getByRole("button", { name: "el queso cheese", exact: true });
  await cheeseHeader.click();
  assert.equal(await cheeseHeader.getAttribute("aria-expanded"), "true");
  assert.equal(await cheeseHeader.locator(".dictionary-meaning").innerText(), "cheese");
  const cheeseDetails = cheeseRow.locator(".word-details");
  const cheeseExample = cheeseDetails.getByText("El queso está en la mesa.", { exact: true });
  await cheeseExample.waitFor();
  assert.equal(await cheeseDetails.innerText(), "El queso está en la mesa.");
  assert.equal(await cheeseExample.evaluate((el) => getComputedStyle(el).fontStyle), "italic");
  await button("Close dialog").click();
  await page.evaluate(() => {
    window.mockPhone = false;
    document.body.style.removeProperty("--keyboard-height");
  });
  await page.setViewportSize({ width: 1440, height: 800 });
  assert.equal(await host.locator(".topic-vocabulary .word-row").count(), 0);
  await button("Clear filters").click();
  await text("el café");
  await resizePane(375);
  assert.equal(await page.getByText("Café con leche", { exact: true }).count(), 1);

  await start("Study topic: Food & drinks");
  const setup = page.locator(".study-setup");
  const directions = setup.getByRole("group", { name: "Direction" }).getByRole("radio");
  const directionRows = () =>
    directions.evaluateAll((options) => options.map((el) => el.getBoundingClientRect().top));
  assert.equal(new Set(await directionRows()).size, 1);
  assert.equal(await setup.getByText("Spanish · Food & drinks", { exact: true }).count(), 1);
  const countEdges = await setup
    .getByRole("group", { name: "Vocabulary" })
    .locator("small")
    .evaluateAll((counts) => counts.map((el) => el.getBoundingClientRect().right));
  assert.equal(new Set(countEdges).size, 1);
  assert.deepEqual(
    await setup.getByRole("group", { name: "Vocabulary" }).locator("small").allTextContents(),
    ["0", "2", "2"],
  );
  await capture("setup");
  assert(await page.getByRole("radio", { name: "Flashcards" }).isChecked());
  assert(await directions.first().isChecked());
  await directions.first().press("ArrowRight");
  await page.setViewportSize({ width: 320, height: 500 });
  assert.equal(new Set(await directionRows()).size, 3);
  assert(await directions.nth(1).isChecked());
  assert(await isFocused(directions.nth(1)));
  await narrowDialog("setup-compact");
  assert(await page.getByRole("radio", { name: "25", exact: true }).isChecked());
  assert.deepEqual(
    await setup.getByRole("group", { name: "Session size" }).locator("label").allTextContents(),
    ["10", "25", "50", "100", "All"],
  );
  await choose("All");
  assert(await button("Study 2 words").isEnabled());
  await choose("To practice");
  assert(await button("Study 0 words").isDisabled());
  await page.getByRole("radio", { name: "Flashcards" }).press("Escape");
  await heading("Food & drinks");
  assert.equal((await ratings()).length, 0);
  await start("Study topic: Food & drinks");
  await choose("Type answer");
  assert(await page.getByRole("radio", { name: "25", exact: true }).isChecked());
  await choose("10");
  await choose("New words");
  await button("Study 2 words").click();
  await prompt("el café");
  await text("0 of 2 answered");
  assert.equal(await page.locator(".session-progress").innerText(), "0 of 2 answered");
  assert.equal(
    await page.getByRole("progressbar", { name: "Session progress" }).getAttribute("value"),
    "0",
  );
  const question = page.locator(".study-prompt");
  const revealedAnswer = page.getByRole("group", { name: "Answer", exact: true });
  const ratingsTop = async () => (await page.locator(".review-controls").boundingBox()).y;
  const input = page.getByRole("textbox", { name: "Your answer" });
  await input.press("1");
  assert.equal((await ratings()).length, 0);
  assert.equal(await page.getByText("Café con leche", { exact: true }).count(), 0);
  await input.fill("  CAFE\u0301  CON leche ");
  await capture("typing");
  await contrast(".reveal");
  await dark(true);
  await contrast(".reveal");
  await dark(false);
  const checkY = (await button("Check answer").boundingBox()).y;
  await button("Show hint").click();
  await text("Hint: Think morning beverage");
  assert.equal((await button("Check answer").boundingBox()).y, checkY);
  await capture("hint");
  await button("Hide hint").click();
  assert.match(await input.inputValue(), /CAFE/);
  const questionTop = (await question.boundingBox()).y;
  const beforeReveal = await ratingsTop();
  await input.press("Enter");
  await text("Correct");
  assert(await isFocused(revealedAnswer));
  await page.keyboard.press("Enter");
  assert.equal((await ratings()).length, 0);
  assert(await isFocused(revealedAnswer));
  assert.equal(await revealedAnswer.getByText("Café con leche", { exact: true }).count(), 1);
  assert.equal(await revealedAnswer.getByText(/Your answer|Expected answer/).count(), 0);
  assert.equal((await question.boundingBox()).y, questionTop);
  assert.equal(await ratingsTop(), beforeReveal);
  // WebKit on macOS uses Option-Tab to include buttons in the default tab order.
  await page.keyboard.press(process.platform === "darwin" ? "Alt+Tab" : "Tab");
  assert(await isFocused(grade("again")));
  await text("Un café, por favor.");
  assert.match(await grade("again").innerText(), /1 min/);
  await touchSize(grade("again"));
  await capture("ratings");
  await contrast("[data-grade]");
  await dark(true);
  await contrast("[data-grade]");
  await capture("ratings-dark");
  await dark(false);
  for (const width of [320, 375, 390, 768, 1150]) {
    await resizePane(width);
    await fit();
    const buttons = page.locator(".grades button");
    assert(
      await buttons.evaluateAll((elements) =>
        elements.every((el) => {
          const label = el.querySelector(".grade-label").getBoundingClientRect();
          const bounds = el.getBoundingClientRect();
          return label.left >= bounds.left && label.right <= bounds.right;
        }),
      ),
    );
  }
  await resizePane(375);
  await page.evaluate(() => (window.failReviewWrite = true));
  await grade("again").click();
  const retry = page.getByRole("button", { name: /Retry · Again/ });
  await retry.waitFor();
  assert.equal((await ratings()).length, 0);
  await retry.evaluate((el) => {
    el.click();
    el.click();
  });
  await prompt("el queso");
  assert.equal((await ratings()).length, 1);
  await text("1 of 2 answered");
  await button("Show hint").click();
  await text("Hint: c…");
  await input.fill("some dairy");
  await input.press("Enter");
  await text("No exact match");
  await text("Your answer: some dairy");
  await text("Expected answer");
  await revealedAnswer.getByText("cheese", { exact: true }).waitFor();
  await page.clock.fastForward(61_000);
  await grade("hard").click();
  await prompt("el café");
  await text("Repeat practice");
  await button("Check answer").click();
  await text("Your answer: —");
  await grade("good").click();
  await heading("Session complete");
  assert.deepEqual(await page.locator(".session-metrics dd").allTextContents(), [
    "2",
    "2",
    "1 min",
  ]);
  await capture("summary");
  await button("Done").click();
  await heading("Food & drinks");
  await checkStudySummary("0", "0", 1, "2 of 2 words introduced");
  assert(await button("Study topic: Food & drinks").isDisabled());
  await openLanguage("Spanish");
  await checkStudySummary("0", "0", 1, "2 of 2 words introduced");
  await openTopic("Food & drinks");
  await heading("Food & drinks");
  const card = (await markdown("Flashcards/Cards/")).find(({ raw }) =>
    raw.includes("Café con leche"),
  );
  const originalRatings = await ratings();
  await button("Edit el café").click();
  await capture("editor");
  await narrowDialog("editor-compact");
  await page.getByRole("dialog", { name: "Edit word" }).waitFor();
  assert.equal(await host.locator("h1").textContent(), " Food & drinks");
  await meaningField().fill("draft translation");
  await button("Delete").click();
  await heading("Delete word?");
  await checkDialogHeader(page.getByRole("dialog", { name: "Delete word?" }));
  await button("Cancel").click();
  await heading("Edit word");
  assert.equal(await meaningField().inputValue(), "draft translation");
  assert.deepEqual(await markdown(card.path), [card]);
  await page.keyboard.press("Escape");
  await heading("Discard changes?");
  await button("Stay").click();
  assert.equal(await meaningField().inputValue(), "draft translation");
  await button("Close dialog").click();
  await button("Leave").click();
  assert(await button("Edit el café").evaluate((el) => el === document.activeElement));
  assert.deepEqual(await markdown(card.path), [card]);
  await button("Edit el café").click();
  await meaningField().fill("coffee with milk");
  await button("Save changes").click();
  await text("coffee with milk");
  assert.match((await markdown(card.path))[0].raw, /coffee with milk/);
  assert.deepEqual(await ratings(), originalRatings);
  await button("Spanish").click();
  await answerCount(3);

  await openLanguage("English");
  await answerCount(0);
  await start("Study all: English");
  assert(await page.getByRole("radio", { name: "10", exact: true }).isChecked());
  assert(await page.getByRole("radio", { name: "New words", exact: true }).isChecked());
  assert(await page.getByRole("radio", { name: "Type answer" }).isChecked());
  await choose("Flashcards");
  await choose("Meaning → Word");
  await button("Study 1 word").click();
  await prompt("an opening in a wall");
  await page.locator(".study-prompt").press("Space");
  await text("window");
  assert(await isFocused(revealedAnswer));
  await page.keyboard.press("4");
  await heading("Session complete");
  await button("Done").click();
  await heading("English");
  await openLanguage("English");
  await answerCount(1);
  await home();
  await answerCount(4);
  await text("3 cards studied today");
  assert.equal(await activity.getByText("Find a date").count(), 0);
  const legend = activity.getByRole("group", { name: "Answers per day" });
  assert.deepEqual(await legend.locator("span").allTextContents(), ["Less", "More"]);
  assert.equal(
    new Set(
      await legend
        .locator("i")
        .evaluateAll((swatches) => swatches.map((el) => getComputedStyle(el).backgroundColor)),
    ).size,
    5,
  );
  const yesterday = day("2026-01-14");
  await yesterday.hover();
  assert.equal(await yesterday.getAttribute("title"), "January 14, 2026 · 0 answers");
  assert.equal(await yesterday.evaluate((el) => getComputedStyle(el).outlineStyle), "solid");
  await yesterday.click();
  assert.equal(await activity.getByRole("button").count(), 0);
  assert.equal(await yesterday.evaluate((el) => el === document.activeElement), false);
  await page.mouse.move(0, 0);
  assert.equal(await yesterday.evaluate((el) => getComputedStyle(el).outlineStyle), "none");
  await today.focus();
  await page.keyboard.press("ArrowUp");
  assert.equal(await yesterday.evaluate((el) => el === document.activeElement), true);
  await page.keyboard.press("ArrowDown");
  assert.equal(await today.evaluate((el) => el === document.activeElement), true);
  const cellColor = () => today.evaluate((el) => getComputedStyle(el).backgroundColor);
  const firstActiveSwatch = legend.locator('[data-chart-level="1"]');
  const swatchColor = () =>
    firstActiveSwatch.evaluate((el) => getComputedStyle(el).backgroundColor);
  const lightColor = await cellColor();
  assert.equal(lightColor, await swatchColor());
  await dark(true);
  assert.notEqual(await cellColor(), lightColor);
  assert.equal(await cellColor(), await swatchColor());
  await reload();
  await heading("Home");
  await answerCount(4);
  await text("3 cards studied today");

  await openLanguage("French");
  await addTopic("Phrases");
  await addWord("bonjour", "hello");
  await addWord("merci", "thanks");
  await home();
  assert(await button("Study: French").locator('svg[aria-hidden="true"]').isVisible());
  await start("Study: French");
  assert(await page.getByRole("radio", { name: "Meaning → Word" }).isChecked());
  await button("Cancel").click();
  await heading("Home");
  await start("Study: French");
  await choose("Mixed");
  await button("Study 2 words").click();
  assert.equal(await page.getByRole("radio").count(), 0);
  const direction = page.locator(".study-label");
  await button("Reveal answer").waitFor();
  await capture("flashcard");
  const firstDirection = await direction.innerText();
  assert.match(await page.locator(".study-prompt").innerText(), /^(bonjour|merci|hello|thanks)$/);
  await button("Reveal answer").click();
  await grade("good").waitFor();
  await capture("revealed");
  await grade("easy").click();
  await button("Reveal answer").waitFor();
  assert.notEqual(await direction.innerText(), firstDirection);
  await button("Undo last answer").click();
  await grade("easy").waitFor();
  assert.equal(await direction.innerText(), firstDirection);
  await grade("easy").click();
  await button("Reveal answer").waitFor();
  await button("End session").click();
  await heading("Session ended");
  assert.deepEqual((await page.locator(".session-metrics dd").allTextContents()).slice(0, 2), [
    "1",
    "1",
  ]);
  await capture("early");
  await button("Done").click();
  await answerCount(5);
  await text("4 cards studied today");
  await start("Study: French");
  await button("Study 1 word").click();
  await button("End session").click();
  await heading("Home");
  await answerCount(5);
  await text("4 cards studied today");
  await reload();
  await openLanguage("French");
  await openTopic("Phrases");
  assert.equal(await page.locator(".dictionary-list li").count(), 2);

  // Obsidian pane width can change independently of the desktop window.
  for (const theme of [false, true]) {
    await dark(theme);
    for (const width of [320, 375, 390, 480, 768, 1024, 1150, 1440]) {
      await resizePane(width);
      await home();
      await heading("Home");
      await fit();
      await checkHeatmap();
      await openLanguage("Spanish");
      await fit();
      await checkHeatmap();
      await openLanguage("English");
      await checkHeatmap();
      await openLanguage("Spanish");
      await openTopic("Food & drinks");
      await fit();
    }
  }
  await resizePane(1150);
  const sidebar = page.getByRole("navigation", { name: "Navigation" }).filter({ visible: true });
  assert.equal(
    await sidebar.getByRole("button", { name: "Spanish" }).getAttribute("aria-current"),
    "page",
  );
  assert.equal(
    await sidebar.getByRole("button", { name: /^(Today|Progress|Vocabulary)$/ }).count(),
    0,
  );
  await page.emulateMedia({ reducedMotion: "no-preference" });
  const expandedToggle = await button("Hide sidebar").boundingBox();
  const titleY = (await page.locator(".page-title").boundingBox()).y;
  const reversed = await host.evaluate(async (host) => {
    const clip = host.querySelector(".sidebar-clip");
    const toggle = host.querySelector(".sidebar-toggle");
    const title = host.querySelector(".page-title");
    const frame = () => new Promise(requestAnimationFrame);
    toggle.click();
    await frame();
    const [motion] = clip.getAnimations();
    motion.pause();
    motion.currentTime = 50;
    const width = clip.getBoundingClientRect().width;
    const top = title.getBoundingClientRect().top;
    toggle.click();
    await frame();
    await Promise.all(clip.getAnimations().map((a) => a.finished));
    return { width, top, restored: clip.offsetWidth };
  });
  assert(reversed.width > 0 && reversed.width < 220);
  assert.equal(reversed.top, titleY);
  assert.equal(reversed.restored, 220);
  await button("Hide sidebar").filter({ visible: true }).press("Enter");
  assert(await page.locator(".sidebar").evaluate((el) => el.inert));
  await page.waitForFunction(
    () => document.querySelector(".sidebar-clip").getBoundingClientRect().width === 0,
  );
  const collapsedToggle = await button("Show sidebar").boundingBox();
  assert.equal((await page.locator(".page-title").boundingBox()).y, titleY);
  assert.equal(collapsedToggle.y, expandedToggle.y);
  assert.equal(collapsedToggle.width, expandedToggle.width);
  assert(collapsedToggle.x >= (await page.locator(".pf-workspace").boundingBox()).x + 12);
  assert(collapsedToggle.x < expandedToggle.x);
  await button("Show sidebar").filter({ visible: true }).press("Enter");
  await page.waitForFunction(
    () => document.querySelector(".sidebar-clip").getBoundingClientRect().width === 220,
  );
  assert(!(await page.locator(".sidebar").evaluate((el) => el.inert)));
  assert.equal((await page.locator(".page-title").boundingBox()).y, titleY);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await home();
  await page.clock.fastForward(12 * 60 * 60 * 1000);
  await day("2026-01-16").waitFor();
  await text("0 cards studied today");
  assert.equal(await day("2026-01-16").getAttribute("aria-label"), "January 16, 2026 · 0 answers");

  // Keep the large-topic and legacy Markdown regressions on the inline word list.
  await openLanguage("Spanish");
  await foodTopic.getByText(/\d+ to practice/).waitFor();
  await openTopic("Food & drinks");
  const legacy = await page.evaluate(async () => {
    const vault = window.vault;
    const topic = vault.getMarkdownFiles().find(({ raw }) => raw.includes("name: Food & drinks"));
    const deckId = topic.path.split("/").at(-1).slice(0, -3);
    async function insert(index, fields, body = "") {
      const id = `10000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
      const path = `Flashcards/Cards/${deckId}/${id}.md`;
      const values = {
        pf_schema: 1,
        pf_type: "flashcard",
        id,
        deck_id: deckId,
        kind: "basic",
        created_at: "2026-01-15T12:00:00.000Z",
        ...fields,
      };
      const fm = Object.entries(values).map(([key, value]) => `${key}: ${JSON.stringify(value)}`);
      await vault.create(path, `---\n${fm.join("\n")}\n---\n${body}`);
      return path;
    }
    for (let index = 0; index < 2000; index++) {
      await insert(index, {
        front: `Bulk term ${String(index).padStart(4, "0")}`,
        back: "Definition",
      });
    }
    return insert(
      2000,
      {
        front: "**Café helado** ☕",
        back: "Iced coffee",
        example: "Un **café helado**, por favor. ![Cup](https://example.invalid/cup.png)",
        example_translation: "An iced coffee, please.",
        tags: ["morning ☀️"],
        custom: "Unknown field 🌱",
      },
      "Body stays unchanged 📝\n",
    );
  });
  await refresh();
  await text("2,003");
  const words = page.getByRole("list", { name: "Words" });
  assert.equal(await words.getByRole("listitem").count(), 50);
  await page.locator(".library").evaluate((el) => (el.scrollTop = 175));
  await measure("scrolled");
  await resizePane(1150);
  const firstWord = await words.locator(".dictionary-word").first().innerText();
  await button("Next").click();
  assert.notEqual(await words.locator(".dictionary-word").first().innerText(), firstWord);
  assert.equal(await words.getByRole("listitem").count(), 50);
  await resizePane(390);
  const scroll = await page.locator(".library").evaluate((el) => (el.scrollTop = 90));
  await button("Search words").evaluate((el) => el.click());
  const results = searchDialog.getByRole("region", { name: "Search results" });
  assert(await results.evaluate((el) => (el.scrollTop = 100) > 0 && el.scrollTop === 100));
  assert.equal(await page.locator(".library").evaluate((el) => el.scrollTop), scroll);
  await topicSearch.fill("morning");
  assert.equal(await results.evaluate((el) => el.scrollTop), 0);
  await text("No matching words.");
  await topicSearch.press("Escape");
  assert.equal(await page.locator(".library").evaluate((el) => el.scrollTop), scroll);
  await button("Search words").click();
  await topicSearch.fill("CAFE\u0301 HELADO");
  await text("1 card");
  assert.equal(await topicSearch.inputValue(), "CAFE\u0301 HELADO");
  const searchWords = searchDialog.getByRole("list", { name: "Words" });
  await searchWords.locator(".word-row").click();
  await searchWords.getByText("café helado", { exact: true }).waitFor();
  assert.equal(await searchWords.getByText("café helado", { exact: true }).count(), 1);
  await text("An iced coffee, please.");
  assert.equal(await searchWords.locator("img").count(), 0);
  await button("Edit Café helado ☕").click();
  await meaningField().fill("cold coffee");
  await button("Save changes").click();
  await text("cold coffee");
  await searchDialog.getByRole("button", { name: "Close dialog" }).click();
  const [{ raw }] = await markdown(legacy);
  assert.match(raw, /Unknown field 🌱/);
  assert.match(raw, /morning ☀️/);
  assert.match(raw, /Body stays unchanged 📝\n$/);
  await fit();
  await button("Spanish").click();
  await studySummary.getByText("2 of 2,003 words introduced", { exact: true }).waitFor();
  const [practice, fresh] = await studySummary.locator("dd").allTextContents();
  assert(Number(practice) > 0);
  assert(Number(fresh) > 0);
  assert.equal((await spanishSidebarCount.textContent()).trim(), practice);
  assert.equal(await spanishSidebarCount.getAttribute("aria-label"), `${practice} to practice`);
  await checkStudySummary(practice, fresh, 2 / 2003, "2 of 2,003 words introduced");

  // Sidebar geometry stays consistent when switching between a language and Settings.
  {
    await resizePane(1150);
    const sidebarSettings = sidebar.getByRole("button", { name: "Settings", exact: true });
    const spanishRow = await spanishSidebarButton.boundingBox();
    const settingsRow = await sidebarSettings.boundingBox();
    assert.equal(spanishRow.x, settingsRow.x);
    assert.equal(spanishRow.width, settingsRow.width);
    assert.equal(spanishRow.height, settingsRow.height);
    const flag = await spanishSidebarButton.locator(".flag").boundingBox();
    const gear = await sidebarSettings.locator("svg").boundingBox();
    assert(Math.abs(flag.x + flag.width / 2 - (gear.x + gear.width / 2)) < 0.5);
    assert.equal(
      (await spanishSidebarButton.locator("span:not(.flag)").boundingBox()).x,
      (await sidebarSettings.locator("span").boundingBox()).x,
    );
    const count = await spanishSidebarCount.boundingBox();
    const addIcon = await sidebar
      .getByRole("button", { name: "Add language" })
      .locator("svg")
      .boundingBox();
    assert.equal(count.x + count.width, addIcon.x + addIcon.width);
    const label = await sidebar.getByText("Languages", { exact: true }).boundingBox();
    assert.equal(label.x - spanishRow.x, spanishRow.x + spanishRow.width - (count.x + count.width));
    assert(label.x > spanishRow.x);
    await sidebarSettings.click();
    await heading("Settings");
    assert.deepEqual(await spanishSidebarButton.boundingBox(), spanishRow);
    assert.deepEqual(await sidebarSettings.boundingBox(), settingsRow);
    await spanishSidebarButton.click();
    await heading("Spanish");
    await resizePane(390);
  }

  await openTopic("Food & drinks");
  await checkStudySummary(practice, fresh, 2 / 2003, "2 of 2,003 words introduced");

  const malformed = "Flashcards/Cards/invalid.md";
  await page.evaluate((path) => window.vault.create(path, "Invalid synthetic note"), malformed);
  await refresh();
  await heading("Library unavailable");
  assert.match(await page.getByRole("alert").innerText(), /Flashcards\/Cards\/invalid\.md/);
  await page.evaluate((path) => window.vault.trash(window.vault.getFileByPath(path)), malformed);
  await button("Reload").click();
  await heading("Food & drinks");
  await page.evaluate(() => {
    window.pauseProfileRead = new Promise((resolve) => (window.resumeProfileRead = resolve));
  });
  await reload();
  await page.getByRole("status").filter({ hasText: "Reading topics…" }).waitFor();
  await page.evaluate(() => {
    window.resumeProfileRead();
    window.pauseProfileRead = undefined;
  });
  await heading("Home");
  await navigate("Settings", true);
  const newDefault = page.getByRole("spinbutton", { name: "New words per topic per day" });
  const practiceDefault = page.getByRole("spinbutton", {
    name: "Practice answers per topic per day",
  });
  const unlimited = page.getByRole("switch", { name: "Unlimited practice" });
  assert.equal(await unlimited.getAttribute("aria-checked"), "true");
  await newDefault.fill("-1");
  await newDefault.blur();
  await text("Enter a whole number of 0 or more.");
  assert(!(await markdown("Flashcards/Profile.md"))[0].raw.includes("study_new_per_day"));
  await page.evaluate(() => {
    window.pauseProfileRead = new Promise((resolve) => (window.releaseDefaults = resolve));
  });
  await newDefault.fill("3");
  await unlimited.click();
  assert.equal(await practiceDefault.inputValue(), "100");
  await practiceDefault.fill("8");
  await practiceDefault.press("Enter");
  await page.evaluate(() => {
    window.releaseDefaults();
    window.pauseProfileRead = undefined;
  });
  await text("Saved");
  await unlimited.click();
  await text("Saved");
  await reload();
  await heading("Home");
  await navigate("Settings");
  await unlimited.click();
  await text("Saved");
  await reload();
  await heading("Home");
  await navigate("Settings");
  assert.equal(await newDefault.inputValue(), "3");
  assert.equal(await practiceDefault.inputValue(), "8");
  await button("Reload").click();
  await page.waitForFunction(() => window.notices?.includes("Library reloaded."));
  assert.equal(await host.getByText("Library reloaded.", { exact: true }).count(), 0);
  await practiceDefault.fill("0");
  await practiceDefault.blur();
  await text("Saved");
  await unlimited.click();
  await text("Saved");
  await unlimited.click();
  await text("Saved");
  assert.equal(await practiceDefault.inputValue(), "0");
  await practiceDefault.fill("8");
  await practiceDefault.blur();
  await text("Saved");
  for (const width of [320, 390, 480, 768, 1024, 1440]) {
    await resizePane(width);
    await fit();
  }
  await resizePane(390);

  await openLanguage("English");
  await page.getByLabel("Language options").click();
  await checkMenuLayout(page.locator(".library-header .context-panel"), 44);
  await button("Delete language").click();
  await heading("Delete English?");
  await capture("delete");
  assert.equal(await button("Cancel").count(), 1);
  assert(await button("Delete language").isDisabled());
  await button("Cancel").click();
  await heading("English");
  await openTopic("Greetings");
  await text("window");
  await openLanguage("English");
  await page.getByLabel("Language options").click();
  await button("Delete language").click();
  const reviewsBeforeDeletion = await ratings();
  const deleteTopics = page.getByRole("checkbox", { name: /move all 1 topic and 1 word/i });
  assert(!(await deleteTopics.isChecked()));
  assert.notEqual(await deleteTopics.evaluate((el) => getComputedStyle(el).appearance), "none");
  await deleteTopics.check();
  await button("Cancel").hover();
  assert(await deleteTopics.isChecked());
  assert.deepEqual(
    await deleteTopics.evaluate((input) => {
      const { width, height, backgroundColor } = getComputedStyle(input);
      return { width, height, backgroundColor };
    }),
    { width: "16px", height: "16px", backgroundColor: "rgb(98, 83, 191)" },
  );
  await button("Delete language").click();
  await heading("Home");
  assert.equal(
    await page.locator(".daily-entry").getByRole("button", { name: "English" }).count(),
    0,
  );
  assert.deepEqual(await ratings(), reviewsBeforeDeletion);
  await addLanguage();
  await languageResults.getByRole("button", { name: "Add English", exact: true }).click();
  await heading("English");
  assert.equal(await page.locator(".topic-link").count(), 0);
  await addTopic("Travel phrases");
  await button("Add word").click();
  const wordField = page.getByLabel("Word or phrase");
  const shortHeight = await wordField.evaluate((field) => field.offsetHeight);
  await wordField.fill("cab\nwith a second line");
  assert((await wordField.evaluate((field) => field.offsetHeight)) > shortHeight);
  await wordField.fill("cab");
  await meaningField().fill("taxi");
  assert.deepEqual(
    await page
      .locator(".word-editor details")
      .evaluateAll((sections) => sections.map((el) => el.open)),
    [false, false],
  );
  assert.equal(await button("Fill with AI").count(), 0);
  assert.equal(await page.getByLabel("Translate into").count(), 0);
  assert.equal(await meaningField().inputValue(), "taxi");
  await button("Add synonym").click();
  await page.getByLabel("Synonym 1").fill("taxicab");
  await button("Add meaning").click();
  const secondSense = page.getByRole("group", { name: "Meaning 2" });
  await meaningField(secondSense).fill("truck cabin");
  await secondSense.getByRole("button", { name: "Add synonym" }).click();
  await secondSense.getByLabel("Synonym 1").fill("**TAXI**");
  await button("Add word").click();
  const cabHeader = page.getByRole("button", { name: "cab taxi", exact: true });
  await cabHeader.click();
  await capture("meanings");
  assert.equal(await cabHeader.locator(".dictionary-meaning").innerText(), "taxi");
  assert.equal(
    await page.locator(".word-disclosure:not([inert]) .word-details").innerText(),
    "taxicab\ntruck cabin",
  );
  await button("Edit cab").click();
  assert.deepEqual(
    await page.getByLabel("Synonym 1").evaluateAll((fields) => fields.map((field) => field.value)),
    ["taxicab", "**TAXI**"],
  );
  await examplesSummary.press("Enter");
  const firstExamples = page.getByRole("group", { name: "Meaning 1 examples" });
  const secondExamples = page.getByRole("group", { name: "Meaning 2 examples" });
  await firstExamples.getByLabel("Example", { exact: true }).fill("Call a cab.");
  await firstExamples.getByLabel("Example translation or note").fill("Book a taxi.");
  await firstExamples.getByRole("button", { name: "Add example" }).click();
  await firstExamples.getByLabel("Example 2").fill("The cab arrived.");
  await secondExamples.getByLabel("Example", { exact: true }).fill("The cab seats two.");
  await page.getByLabel("Hint", { exact: true }).fill("On the road");
  await button("Save changes").click();
  await button("Edit cab").click();
  assert(await examplesSummary.evaluate((summary) => summary.parentElement.open));
  assert.deepEqual(
    await firstExamples
      .locator("textarea")
      .evaluateAll((fields) => fields.map((field) => field.value)),
    ["Call a cab.", "Book a taxi.", "The cab arrived."],
  );
  assert.equal(
    await secondExamples.getByLabel("Example", { exact: true }).inputValue(),
    "The cab seats two.",
  );
  assert.equal(await page.getByLabel("Hint", { exact: true }).inputValue(), "On the road");
  await button("Close dialog").click();
  await navigate("Settings");
  const preferences = page.locator(".preferences");
  assert.equal(await preferences.locator(":scope > *").count(), 2);
  assert.deepEqual(await preferences.getByRole("heading").allTextContents(), [
    "Study defaults",
    "Data and maintenance",
  ]);
  assert.equal(await preferences.getByText(/ChatGPT|Manage usage/).count(), 0);
  assert(
    await preferences.evaluate((grid) => {
      const [study, maintenance] = grid.children;
      const gap = maintenance.getBoundingClientRect().top - study.getBoundingClientRect().bottom;
      return Math.abs(gap - parseFloat(getComputedStyle(grid).rowGap)) <= 1;
    }),
  );

  await openLanguage("Spanish");
  await openTopic("Directions");
  await addWord("la entrada", "билет");
  await page.evaluate(async () => {
    const colors = window.vault
      .getMarkdownFiles()
      .find((file) => file.raw.includes("name: Colors"));
    window.vault.process(colors, (raw) =>
      raw.replace("front_language: es", "front_language: es-ES\nback_language: pt-BR"),
    );
    // The old import preference cannot be assigned to a study language.
    localStorage.setItem("lexicon:import-translation-language", JSON.stringify("en"));
    await window.view.onClose();
    window.mockAI = true;
    new window.module.exports.default().onload();
    await window.openView();
  });
  await navigate("Settings");
  const modelSelect = page.getByRole("combobox", { name: "Model" });
  const accountSelect = page.getByRole("combobox", { name: "ChatGPT account" });
  const accountMenu = page.getByLabel("ChatGPT account actions", { exact: true });
  const accountActions = page.locator(".ai-settings .context-panel button");
  await modelSelect.waitFor();
  assert.equal(await modelSelect.inputValue(), "test-model");
  const modelBounds = await modelSelect.boundingBox();
  const chevronBounds = await modelSelect.locator("..").locator("svg").boundingBox();
  assert(modelBounds.x + modelBounds.width - (chevronBounds.x + chevronBounds.width) >= 8);
  await text("Connected · Using ChatGPT plan");
  await text("learner@example.test");
  assert.equal(await accountSelect.count(), 0);
  const usageLink = page.getByRole("link", { name: "Manage usage" });
  assert.equal(await usageLink.getAttribute("href"), "https://chatgpt.com/settings/usage");
  const privacyDisclosure = page.getByText("What is shared with ChatGPT?", { exact: true });
  await privacyDisclosure.press("Enter");
  await page.getByRole("link", { name: "ChatGPT plan access" }).waitFor();
  await privacyDisclosure.press("Enter");
  await resizePane(1024);
  await capture("connected");
  await resizePane(320);
  await accountMenu.press("Enter");
  await accountActions.first().waitFor();
  assert.deepEqual(
    (await accountActions.allTextContents()).map((label) => label.trim()),
    ["Reconnect", "Add account", "Verify connection", "Disconnect"],
  );
  assert(await isFocused(button("Reconnect")));
  await page.keyboard.press("Escape");
  await accountActions.first().waitFor({ state: "hidden" });
  assert(await isFocused(accountMenu));
  await accountMenu.click();
  await accountActions.first().waitFor();
  // The host header is outside the pane, where the compact popover can't cover it.
  await page.locator(".view-header").click();
  await accountActions.first().waitFor({ state: "detached" });
  await accountMenu.press("Enter");
  await button("Reconnect").and(page.locator(":focus")).waitFor();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert(await isFocused(button("Verify connection")));
  await page.keyboard.press("Enter");
  await page.waitForFunction(() =>
    window.notices.includes("Verified: a request completed using your ChatGPT plan."),
  );
  assert(await isFocused(accountMenu));
  await fit();
  await resizePane(390);
  await page.evaluate(() => {
    const [primary] = window.connection.registrations;
    window.connection.registrations.push(
      { ...primary, clientId: "other", account: "other@example.test", model: "other-model" },
      { ...primary, clientId: "same-name" },
    );
  });
  await openLanguage("Spanish");
  await navigate("Settings");
  await accountSelect.waitFor();
  assert.deepEqual(await accountSelect.locator("option").allTextContents(), [
    "learner@example.test · 1",
    "other@example.test",
    "learner@example.test · 2",
  ]);
  assert.equal(await accountSelect.inputValue(), "mock");
  await accountSelect.selectOption("other");
  await modelSelect
    .locator("option:checked")
    .filter({ hasText: "Other" })
    .waitFor({ state: "attached" });
  await accountMenu.click();
  await button("Disconnect").click();
  const connectionError = page.getByRole("alert").filter({ hasText: "Signed out locally." });
  await connectionError.waitFor();
  await button("Continue with ChatGPT").waitFor();
  await accountMenu.click();
  await button("Add account").waitFor();
  assert.equal(await button("Disconnect").count(), 0);
  assert(await connectionError.isVisible());
  await page.keyboard.press("Escape");
  await openLanguage("Spanish");
  await openTopic("Directions");
  assert.equal(await page.locator(".words-toolbar-divider").count(), 1);
  await button("Generate").click();
  await text("Connect ChatGPT in Lexicon settings to generate words.");
  await button("Cancel").click();
  await button("Edit la entrada").click();
  await button("Fill with AI").click();
  await button("Continue with ChatGPT").waitFor();
  await accountMenu.press("Enter");
  await button("Add account").waitFor();
  await page.keyboard.press("Escape");
  await accountActions.first().waitFor({ state: "hidden" });
  assert(await isFocused(accountMenu));
  await button("Back to draft").click();
  await button("Close dialog").click();
  await navigate("Settings");
  await accountSelect.selectOption("mock");
  await modelSelect
    .locator("option:checked")
    .filter({ hasText: "Test" })
    .waitFor({ state: "attached" });
  const translateInto = page.getByRole("combobox", { name: "Translate into" });
  await openLanguage("Spanish");
  await openTopic("Colors");
  await button("Generate").click();
  assert.equal(await translateInto.locator("option:checked").innerText(), "🇵🇹 Portuguese");
  await button("Cancel").click();
  await openLanguage("Spanish");
  await openTopic("Directions");
  await button("Edit la entrada").click();
  const beforeTranslationChoice = await markdown("Flashcards/Cards/");
  assert.equal(await meaningField().inputValue(), "билет");
  assert.deepEqual(
    await page
      .locator(".word-editor :is(textarea, select)")
      .filter({ visible: true })
      .evaluateAll((fields) =>
        fields.map((field) => field.labels[0].firstChild.textContent.trim()),
      ),
    ["Word or phrase", "Meaning or translation", "Translate into"],
  );
  assert.equal(await page.getByRole("link", { name: "Manage usage" }).count(), 0);
  assert.equal(await translateInto.inputValue(), "");
  assert(await button("Fill with AI").isDisabled());
  await translateInto.selectOption({ label: "🇷🇺 Russian" });
  await button("Fill with AI").click();
  await heading("Review suggestions");
  assert.equal(await page.evaluate(() => window.fillRequests.at(-1).translationLanguage), "ru");
  await button("Cancel preview").click();
  await button("Close dialog").click();
  assert.deepEqual(await markdown("Flashcards/Cards/"), beforeTranslationChoice);
  await reload();
  await openLanguage("Spanish");
  await openTopic("Colors");
  await button("Generate").click();
  assert.equal(await translateInto.inputValue(), "ru");
  await button("Cancel").click();
  await openLanguage("Spanish");
  await button("Import words").click();
  assert.equal(await translateInto.inputValue(), "ru");
  await translateInto.selectOption({ label: "🇵🇹 Portuguese" });
  await button("Cancel").click();
  await openTopic("Directions");
  await button("Add word").click();
  assert.equal(await translateInto.inputValue(), "pt");
  await button("Close dialog").click();

  await openLanguage("English");
  await openTopic("Travel phrases");
  await button("Edit cab").waitFor();
  await button("Generate").click();
  await heading("Generate words");
  await text("English · Travel phrases");
  const quantity = page.getByRole("group", { name: "Quantity" });
  const quantityChoice = (name) => quantity.getByRole("radio", { name, exact: true });
  const customQuantity = quantity.getByRole("spinbutton", { name: "Number of words" });
  assert(await quantityChoice("10").isChecked());
  assert.equal(await customQuantity.count(), 0);
  assert.equal(await translateInto.inputValue(), "");
  assert(await button("Generate 10 words").isDisabled());
  await capture("bulk");
  await translateInto.selectOption("es");
  const level = page.getByRole("combobox", { name: "Level", exact: true });
  await level.selectOption({ label: "CEFR B1" });
  for (const preset of ["50", "100", "25"]) {
    await quantityChoice(preset).check();
    assert(await button(`Generate ${preset} words`).isEnabled());
    assert.equal(await customQuantity.count(), 0);
  }
  const instructions = page.getByLabel("Additional instructions (optional)");
  assert.equal(await instructions.getAttribute("placeholder"), "Prioritize everyday vocabulary.");
  await instructions.fill("Focus on buses and trains.");
  assert(await page.getByLabel("Include examples").isChecked());
  await button("Generate 25 words").click();
  await heading("Review generated vocabulary");
  await text("25 of 25 requested words have new vocabulary.");
  await text("· Duplicate");
  await button("Deselect all").click();
  assert(await button("Add selected").isDisabled());
  await button("Select all").click();
  await text("25 selected");
  await button("Cancel preview").click();
  await heading("Words 1");
  assert.equal(
    (await markdown("Flashcards/Cards/")).filter(({ raw }) => raw.includes("travel term")).length,
    0,
  );

  await button("Generate").click();
  await quantityChoice("Custom").check();
  await narrowDialog("bulk-custom-mobile");
  for (const invalid of ["0", "101", "2.5", ""]) {
    await customQuantity.fill(invalid);
    assert(await page.getByRole("button", { name: /^Generate.*words$/ }).isDisabled());
  }
  await customQuantity.fill("1");
  assert(await button("Generate 1 word").isEnabled());
  await customQuantity.fill("100");
  assert(await quantityChoice("Custom").isChecked());
  assert(await button("Generate 100 words").isEnabled());
  await customQuantity.fill("2");
  await page.getByLabel("Include examples").uncheck();
  await button("Generate 2 words").click();
  await heading("Review generated vocabulary");
  await button("Deselect all").click();
  const firstSuggestion = page.locator(".suggestion-list li").filter({ hasText: "travel term 1" });
  await firstSuggestion.getByRole("checkbox").check();
  await firstSuggestion.getByRole("button", { name: "Edit suggestion" }).click();
  await firstSuggestion.getByLabel("Word", { exact: true }).fill("single ticket");
  await button("Add selected").click();
  await text("1 added, 0 updated, 0 duplicates skipped.");
  await text("single ticket");
  assert.equal(await page.getByText("travel term 2", { exact: true }).count(), 0);
  const [firstRequest] = await page.evaluate(() => window.generatedRequests);
  assert.equal(firstRequest.translationLanguage, "es");
  assert.equal(firstRequest.count, 10);
  assert.equal(firstRequest.level, "B1");
  assert.equal(firstRequest.additionalInstructions, "Focus on buses and trains.");
  await button("Add word").click();
  assert.equal(await translateInto.inputValue(), "es");
  assert(await button("Fill with AI").isDisabled());
  await meaningField().fill("tren");
  await page.evaluate(() => {
    window.invalidAI = true;
    window.pauseAI = new Promise((resolve) => (window.releaseAI = resolve));
  });
  await button("Fill with AI").click();
  await text("Generating suggestions…");
  assert(await button("Fill with AI").isDisabled());
  await button("Cancel generation").click();
  await page.evaluate(() => {
    window.releaseOld = window.releaseAI;
    window.pauseAI = new Promise((resolve) => (window.releaseAI = resolve));
  });
  await button("Fill with AI").click();
  await text("Generating suggestions…");
  await page.evaluate(() => window.releaseOld());
  await page.evaluate(() => new Promise(requestAnimationFrame));
  assert(await button("Fill with AI").isDisabled());
  assert.equal(await page.getByRole("alert").count(), 0);
  await page.evaluate(() => window.releaseAI());
  await page.getByRole("alert").waitFor();
  await page.evaluate(() => (window.invalidAI = false));
  await button("Fill with AI").click();
  await heading("Review suggestions");
  await capture("suggestions");
  await page.getByRole("radio", { name: /train/ }).check();
  await button("Apply selected").click();
  assert.equal(await page.getByLabel("Word or phrase").inputValue(), "train");
  assert.equal(await page.getByLabel("Hint", { exact: true }).inputValue(), "On rails");
  assert(!(await markdown("Flashcards/Cards/")).some((f) => f.raw.includes("On rails")));
  await button("Add word").click();
  await button("Edit train").click();
  await translateInto.selectOption({ label: "🇬🇧 English" });
  await page.getByLabel("Hint", { exact: true }).fill("My own clue");
  await button("Fill with AI").click();
  await button("Apply selected").press("Enter");
  assert.deepEqual(
    await page.evaluate(() => {
      const { language, translationLanguage } = window.fillRequests.at(-1);
      return { language, translationLanguage };
    }),
    { language: "en", translationLanguage: "en" },
  );
  assert.equal(await page.getByLabel("Hint", { exact: true }).inputValue(), "My own clue");
  await button("Save changes").click();
  await button("Edit train").waitFor();
  await openLanguage("English");
  await addTopic("Travel references");
  await openLanguage("English");
  const beforeImport = await markdown("Flashcards/Cards/");
  const topicsBeforeImport = await markdown("Flashcards/Decks/");
  await button("Import words").click();
  const importDialog = page.getByRole("dialog", { name: "Import words" });
  assert.match(await importDialog.locator(".import-language").innerText(), /🇬🇧\s+English/);
  const automatic = importDialog.getByRole("radio", { name: "Automatically assign topics" });
  const manual = importDialog.getByRole("radio", { name: "Choose a topic" });
  const targetTopic = importDialog.getByRole("combobox", { name: "Destination topic" });
  const translationLanguage = importDialog.getByLabel("Translate into");
  assert.equal(await translationLanguage.inputValue(), "en");
  const privacy = importDialog.getByText("What is shared?", { exact: true });
  const topicDisclosure = importDialog.getByText(
    /Automatic assignment also sends existing topic names/,
  );
  assert(await automatic.isChecked());
  assert.equal(await targetTopic.count(), 0);
  assert(await importDialog.getByText(/Extraction sends source content to ChatGPT/).isVisible());
  assert(!(await topicDisclosure.isVisible()));
  await privacy.press("Enter");
  assert(await topicDisclosure.isVisible());
  assert(await importDialog.getByText(/study and translation\s+languages/).isVisible());
  assert(await importDialog.getByText(/include any embedded metadata/).isVisible());
  await privacy.press("Space");
  assert(!(await topicDisclosure.isVisible()));
  const dropZone = importDialog.locator(".import-source");
  const requirements = dropZone.getByRole("button", { name: "File requirements" });
  await requirements.press("Enter");
  await heading("File requirements");
  await text(/25 megapixels/);
  await page.keyboard.press("Escape");
  await importDialog
    .getByRole("heading", { name: "File requirements" })
    .waitFor({ state: "hidden" });
  await requirements.click();
  await heading("File requirements");
  await button("Done").press("Enter");
  const notesFile = {
    name: "notes.txt",
    mimeType: "text/plain",
    buffer: Buffer.from(
      "cab taxi\nfare tarifa\nplatform andén\nreturn retour\nlost\nstop 0 stop 1 stop 2 stop 3 stop 4 stop 5 parada",
    ),
  };
  const pickFile = dropZone.getByRole("button", { name: "Choose a file or drop it here" });
  const removeFile = dropZone.getByRole("button", { name: "Remove file" });
  const [fileChooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    pickFile.press("Enter"),
  ]);
  await translationLanguage.selectOption({ label: "🇪🇸 Spanish" });
  await fileChooser.setFiles(notesFile);
  await dropZone.getByText(notesFile.name, { exact: true }).waitFor();
  assert(await dropZone.getByText(`${notesFile.buffer.length} B`, { exact: true }).isVisible());
  assert.equal(await pickFile.count(), 0);
  assert.equal(await requirements.count(), 0);
  assert(await removeFile.evaluate((el) => el === document.activeElement));
  await removeFile.press("Enter");
  assert(await pickFile.evaluate((el) => el === document.activeElement));
  assert(await button("Extract words").isDisabled());
  await importDialog.locator('input[type="file"]').setInputFiles(notesFile);
  await dropZone.evaluate((zone) => {
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File(["unsupported"], "notes.json"));
    zone.dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true }));
  });
  assert.match(await importDialog.getByRole("alert").innerText(), /Choose a JPEG, PNG, PDF or TXT/);
  assert(await dropZone.getByText(notesFile.name, { exact: true }).isVisible());
  await narrowDialog("import-source");
  await page.evaluate(() => {
    window.pauseAI = new Promise((resolve) => (window.releaseAI = resolve));
  });
  await button("Extract words").click();
  await button("Cancel extraction").click();
  await page.evaluate(() => window.releaseAI());
  await text("Extraction cancelled.");
  await button("Extract words").click();
  await heading("Review extracted cards");
  const automaticRequest = await page.evaluate(() => window.importRequests.at(-1));
  assert.equal(automaticRequest.language, "en");
  assert.equal(automaticRequest.translationLanguage, "es");
  assert.equal(automaticRequest.suggestMissing, false);
  assert.equal(automaticRequest.checkTranslations, false);
  assert.equal(automaticRequest.fillExamples, false);
  assert.equal(automaticRequest.fillHints, false);
  assert.deepEqual(automaticRequest.topicNames.sort(), ["Travel phrases", "Travel references"]);
  await text("12 extracted · 7 selected");
  await text("Possible duplicate · In vocabulary");
  await text("Uncertain recognition");
  await text("AI-generated translation");
  await text("vuelta");
  await button("Select all").click();
  await text("12 extracted · 9 selected");
  await button("Deselect all").click();
  await button("Next").click();
  await page.getByRole("checkbox", { name: "stop 5" }).check();
  await importDialog.getByLabel("Destination topic").last().selectOption("");
  assert(await button("Import 1 selected").isDisabled());
  await page.getByLabel("Set topic for unassigned cards").selectOption({ label: "Travel phrases" });
  await button("Previous").click();
  const importedFare = page.locator(".ai-import li").filter({ hasText: "fare" }).first();
  const fareTopic = importedFare.getByLabel("Destination topic");
  assert.equal(await fareTopic.locator("option:checked").innerText(), "New topic: Transport costs");
  await fareTopic.selectOption({ label: "Travel references" });
  await fareTopic.selectOption({ label: "New topic: Transport costs" });
  await importedFare.getByRole("checkbox").check();
  await importedFare.getByRole("button", { name: "Edit card" }).click();
  await importedFare.getByLabel("Word or phrase").fill("edited fare");
  await importedFare.getByLabel("Translation", { exact: true }).fill("precio");
  await importedFare.getByLabel("Example", { exact: true }).fill("A lower fare.");
  await button("Add meaning").click();
  await importedFare.getByLabel("Translation", { exact: true }).last().fill("tarifa");
  await narrowDialog("import-review");
  assert.deepEqual(await markdown("Flashcards/Cards/"), beforeImport);
  assert.deepEqual(await markdown("Flashcards/Decks/"), topicsBeforeImport);
  await page.evaluate(() => (window.failImport = true));
  await button("Import 2 selected").click();
  await text("1 imported · 10 skipped · 1 failed");
  await button("Review failed cards").click();
  assert.equal(await page.getByLabel("Word or phrase").inputValue(), "edited fare");
  assert.equal(
    await page.getByLabel("Destination topic").locator("option:checked").innerText(),
    "Transport costs",
  );
  await button("Import 1 selected").click();
  await text("2 imported · 10 skipped · 0 failed");
  await button("Open Travel phrases").waitFor();
  await button("Open Transport costs").click();
  await button("Edit edited fare").waitFor();
  const afterImport = await markdown("Flashcards/Cards/");
  assert.equal(afterImport.length, beforeImport.length + 1);
  const travelPack = beforeImport.find(({ raw }) => raw.includes("front: cab"));
  assert.match(afterImport.find(({ path }) => path === travelPack.path).raw, /front: stop 5/);
  assert(
    afterImport.some(({ raw }) =>
      ["edited fare", "precio", "tarifa", "A lower fare."].every((v) => raw.includes(v)),
    ),
  );
  await openLanguage("English");
  await button("Import words").click();
  assert.equal(await translationLanguage.inputValue(), "es");
  await automatic.press("ArrowDown");
  assert(await manual.isChecked());
  assert(await targetTopic.isVisible());
  assert.equal(await topicDisclosure.count(), 0);
  await privacy.press("Enter");
  assert(await importDialog.getByText(/Your chosen topic name stays local/).isVisible());
  await targetTopic.selectOption({ label: "Travel references" });
  await targetTopic.selectOption({ label: "Create new topic…" });
  await page.getByLabel("Topic name").fill("Discarded topic");
  await button("Cancel").click();
  assert.equal(await targetTopic.locator("option:checked").innerText(), "Travel references");
  assert(await targetTopic.evaluate((el) => el === document.activeElement));
  assert.equal(await targetTopic.getByRole("option", { name: "Discarded topic" }).count(), 0);
  await targetTopic.selectOption({ label: "Create new topic…" });
  await page.getByLabel("Topic name").fill("Imported on the road");
  await button("Create topic").click();
  assert.equal(await targetTopic.locator("option:checked").innerText(), "Imported on the road");
  assert(await targetTopic.evaluate((el) => el === document.activeElement));
  assert.equal(await translationLanguage.inputValue(), "es");
  await page.evaluate(async () => {
    window.invalidAI = true;
    const canvas = document.createElement("canvas");
    const image = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
    const dataTransfer = new DataTransfer();
    dataTransfer.items.add(new File([image], "notes.png", { type: "image/png" }));
    document
      .querySelector(".import-source")
      .dispatchEvent(new DragEvent("drop", { dataTransfer, bubbles: true }));
  });
  await button("Extract words").click();
  await text("ChatGPT returned incomplete or invalid vocabulary. Try a smaller source.");
  assert(await dropZone.getByText("notes.png", { exact: true }).isVisible());
  assert(await manual.isChecked());
  assert.equal(await targetTopic.locator("option:checked").innerText(), "Imported on the road");
  assert.equal(await translationLanguage.inputValue(), "es");
  assert(await importDialog.getByText(/Your chosen topic name stays local/).isVisible());
  await page.evaluate(() => (window.invalidAI = false));
  for (const name of [
    "Fill in missing translations",
    "Check existing translations",
    "Fill in missing examples",
    "Fill in missing hints",
  ]) {
    await importDialog.getByRole("checkbox", { name }).check();
  }
  await button("Extract words").click();
  await heading("Review extracted cards");
  const manualRequest = await page.evaluate(() => window.importRequests.at(-1));
  assert.equal("topicNames" in manualRequest, false);
  assert.equal(manualRequest.translationLanguage, "es");
  assert.equal(manualRequest.suggestMissing, true);
  assert.equal(manualRequest.checkTranslations, true);
  assert.equal(manualRequest.fillExamples, true);
  assert.equal(manualRequest.fillHints, true);
  const checkedFare = importDialog
    .locator(".suggestion-list li")
    .filter({ hasText: "tarif" })
    .first();
  assert(!(await checkedFare.getByRole("checkbox").isChecked()));
  await checkedFare.getByText("tarfia", { exact: true }).waitFor();
  await checkedFare.getByText("Suggested translation: tarifa").waitFor();
  await checkedFare.getByText("AI-generated example").waitFor();
  await checkedFare.getByText("Hint: Lo que cuesta un viaje").waitFor();
  await checkedFare.getByRole("button", { name: "Apply correction" }).click();
  await checkedFare.getByText("tarifa", { exact: true }).waitFor();
  assert.equal(await checkedFare.getByRole("button", { name: "Apply correction" }).count(), 0);
  assert.deepEqual(
    [...new Set(await page.locator(".ai-import select option:checked").allTextContents())],
    ["Imported on the road"],
  );
  await button("Cancel").click();
  await button("Leave").click();
  assert.deepEqual(await markdown("Flashcards/Cards/"), afterImport);
  await openTopic("Travel phrases");
  await button("Edit stop 5").waitFor();
  await page.getByLabel("Topic options: Travel phrases").click();
  await button("Study limits").waitFor();
  const topicPanel = page.locator(".library-header .context-panel");
  await checkMenuLayout(topicPanel, 44);
  assert.deepEqual(
    (await topicPanel.locator("button").allTextContents()).map((label) => label.trim()),
    ["Rename topic", "Study limits", "Delete topic"],
  );
  const eligibleNew = () => studySummary.locator("dd").nth(1).textContent();
  assert.equal(await eligibleNew(), "3");
  await capture("context");
  await button("Study limits").click();
  const limits = page.getByRole("dialog", { name: "Study limits" });
  const newLimit = limits.getByRole("combobox", { name: "New words per day" });
  const practiceLimit = limits.getByRole("combobox", { name: "Practice answers per day" });
  const customNew = limits.getByRole("spinbutton", { name: "Custom new words per day" });
  const customPractice = limits.getByRole("spinbutton", {
    name: "Custom practice answers per day",
  });
  const saveLimits = limits.getByRole("button", { name: "Save limits" });
  const topicOptions = page.getByLabel("Topic options: Travel phrases");
  const saveAndReopenLimits = async (expectedNew) => {
    await saveLimits.click();
    await limits.waitFor({ state: "hidden" });
    assert.equal(await eligibleNew(), expectedNew);
    await topicOptions.click();
    await button("Study limits").click();
  };
  assert.equal(await limits.getByRole("spinbutton").count(), 0);
  for (const [selector, inherited] of [
    [newLimit, 3],
    [practiceLimit, 8],
  ]) {
    assert.deepEqual(await selector.getByRole("option").allTextContents(), [
      `Default (${inherited})`,
      "Unlimited",
      "Custom",
      "Paused",
    ]);
    assert.equal(await selector.inputValue(), "default");
    await selector.selectOption("custom");
  }
  assert.equal(await customNew.inputValue(), "3");
  assert.equal(await customPractice.inputValue(), "8");
  for (const [selector, input] of [
    [newLimit, customNew],
    [practiceLimit, customPractice],
  ]) {
    const selectBox = await selector.boundingBox();
    const inputBox = await input.boundingBox();
    assert.equal(inputBox.x, selectBox.x);
    assert(inputBox.y >= selectBox.y + selectBox.height);
  }
  await narrowDialog("study-limits");
  await customNew.fill("0");
  assert(await saveLimits.isDisabled());
  await customNew.fill("2");
  const largeLimit = String(Number.MAX_SAFE_INTEGER);
  await customPractice.fill(largeLimit);
  await saveAndReopenLimits("2");
  assert.equal(await newLimit.inputValue(), "custom");
  assert.equal(await practiceLimit.inputValue(), "custom");
  assert.equal(await customNew.inputValue(), "2");
  assert.equal(await customPractice.inputValue(), largeLimit);

  await newLimit.selectOption("paused");
  await practiceLimit.selectOption("unlimited");
  assert.equal(await limits.getByRole("spinbutton").count(), 0);
  await saveAndReopenLimits("0");
  assert.equal(await newLimit.inputValue(), "paused");
  assert.equal(await practiceLimit.inputValue(), "unlimited");
  assert.equal(await limits.getByRole("spinbutton").count(), 0);

  await newLimit.selectOption("default");
  await practiceLimit.selectOption("default");
  assert.equal(await limits.getByRole("spinbutton").count(), 0);
  await saveAndReopenLimits("3");
  assert.equal(await newLimit.inputValue(), "default");
  assert.equal(await practiceLimit.inputValue(), "default");
  await limits.getByRole("button", { name: "Cancel" }).click();
  await topicOptions.click();
  await button("Rename topic").click();
  const longName = "Long".repeat(34);
  await page.getByLabel("Name", { exact: true }).fill(longName);
  await button("Save name").click();
  await heading(longName);
  await resizePane(320);
  const longTitle = await page.locator(".page-title").boundingBox();
  const longTitleMenu = await page.getByLabel(`Topic options: ${longName}`).boundingBox();
  assert(
    Math.abs(longTitle.y + longTitle.height / 2 - (longTitleMenu.y + longTitleMenu.height / 2)) < 1,
  );
  await addWord(longName + "Phrase", longName + "Translation");
  await fit();
  await button("English").click();
  await fit();
  await page.evaluate(async () => {
    const id = crypto.randomUUID();
    await window.vault.create(
      `Flashcards/Languages/${id}.md`,
      `---\npf_schema: 1\npf_type: language\nid: ${id}\ncode: en\nname: ${"Legacy".repeat(22)}\n---\n`,
    );
  });
  await refresh();
  await heading("Legacy".repeat(22));
  await fit();
  await openTopic(longName);
  await text(longName + "Phrase");
  await fit();

  const legacyCard = await page.evaluate(async () => {
    const deck = crypto.randomUUID();
    const card = crypto.randomUUID();
    await window.vault.create(
      `Flashcards/Decks/${deck}.md`,
      `---\npf_schema: 1\npf_type: deck\nid: ${deck}\nname: Transport\nfront_language: zh-Hans\ncefr_level: A2\n---\n`,
    );
    const path = `Flashcards/Cards/${deck}/${card}.md`;
    await window.vault.create(
      path,
      `---\npf_schema: 1\npf_type: flashcard\nid: ${card}\ndeck_id: ${deck}\nkind: basic\nfront: 车\nback: car\ncreated_at: "2026-01-15T12:00:00.000Z"\npf_meanings:\n  - id: ${card}\n    translations: [car]\n    examples: []\n    level: A2\n---\n`,
    );
    return path;
  });
  await refresh();
  await openLanguage("Chinese");
  await openTopic("Transport");
  const hskOptions = [
    "HSK 1 (3.0)",
    "HSK 2 (3.0)",
    "HSK 3 (3.0)",
    "HSK 4 (3.0)",
    "HSK 5 (3.0)",
    "HSK 6 (3.0)",
    "HSK 7–9 (3.0)",
  ];
  await button("Generate").click();
  assert.deepEqual(await level.locator("option").allTextContents(), ["Any level", ...hskOptions]);
  assert.equal(await level.locator("option:checked").innerText(), "Any level");
  await button("Cancel").click();
  await button("Edit 车").click();
  assert.deepEqual(await level.locator("option").allTextContents(), [
    "Not specified",
    "CEFR A2 (saved)",
    ...hskOptions,
  ]);
  assert.equal(await level.inputValue(), "A2");
  await meaningField().fill("vehicle");
  await button("Save changes").click();
  await button("Edit 车").click();
  assert.equal(await level.inputValue(), "A2");
  assert.match((await markdown(legacyCard))[0].raw, /level: A2/);
  await level.selectOption({ label: "HSK 1 (3.0)" });
  await button("Save changes").click();
  await button("Edit 车").click();
  assert.equal(await level.inputValue(), "HSK 1");
  assert.match((await markdown(legacyCard))[0].raw, /level: HSK 1/);
  await button("Close dialog").click();

  assert.deepEqual(errors, []);
  console.log(
    "WebKit: catalog, study, activity, recovery, responsive dialogs, mocked generation and AI import passed",
  );
} finally {
  await browser.close();
}
