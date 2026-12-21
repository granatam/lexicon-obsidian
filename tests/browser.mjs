import { webkit } from "playwright";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
const dir = "dist/personal-flashcards/";
const bundle = await readFile(dir + "main.js", "utf8");
const browser = await webkit.launch();
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 680 } });
  page.setDefaultTimeout(4000);
  page.on("pageerror", (err) => console.error(err));
  await page.addStyleTag({ path: dir + "styles.css" });
  await page.addStyleTag({
    content: `body { margin: 0; } #host { height: 100dvh; margin-inline: auto; }
      .dark { --background-primary: #1e1e1e; --background-secondary: #252525;
        --text-normal: #e6e6e6; --text-muted: #b7b7b7; --background-modifier-border: #383838;
        --background-modifier-hover: #303030; --text-accent: #bbadff; }`,
  });
  await page.evaluate(() => {
    const host = document.createElement("div");
    host.id = "host";
    document.body.append(host);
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
        if (files.has(p)) throw Error("exists");
        files.set(p, { path: p, raw, stat: { size: raw.length } });
      },
      read: (f) => f.raw,
      process(f, fn) {
        f.raw = fn(f.raw);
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
      app = { workspace, vault };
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
    window.module = { exports: {} };
    window.require = () => ({ Plugin, ItemView, TFolder });
    window.vault = vault;
  });
  await page.addScriptTag({ content: `(function(){${bundle}\n})();` });
  await page.evaluate(async () => {
    new window.module.exports.default().onload();
    await window.openView();
  });
  const click = (name) => page.getByRole("button", { name }).first().click();
  const fit = async () =>
    assert(
      await page.evaluate(() =>
        [
          document.documentElement,
          ...document.querySelectorAll(".pf, .library, .inspector, .single-scroll"),
        ].every((el) => el.scrollWidth <= el.clientWidth),
      ),
    );
  await click("Set up Flashcards");
  await page.locator("input").fill("Español");
  await click("Create deck");
  await click("Add card");
  await page.locator("textarea").first().fill("la ventana");
  await page.locator("textarea").last().fill("окно");
  await click("Save card");
  await click("la ventana");
  await page.getByRole("heading", { name: "la ventana" }).waitFor();
  await page.locator(".card-markdown").getByText("окно").waitFor();
  assert.equal(await page.getByRole("table").isVisible(), false);
  await fit();
  await click("Edit");
  await page.locator("textarea").first().fill("ventana");
  await click("Save card");
  await page.getByRole("heading", { name: "ventana" }).waitFor();
  await click("Back to cards");
  assert.equal(
    await page
      .getByRole("button", { name: "ventana" })
      .evaluate((el) => el === document.activeElement),
    true,
  );

  await page.getByRole("combobox", { name: "Deck" }).selectOption({ label: "All cards" });
  await page.getByRole("heading", { name: "Vocabulary" }).waitFor();
  await page.setViewportSize({ width: 1100, height: 640 });
  await page.locator("#host").evaluate((el) => el.classList.add("dark"));
  await click("All cards");
  await page.getByRole("columnheader", { name: "Deck" }).waitFor();
  const search = page.getByRole("searchbox");
  await search.fill("missing");
  await page.getByText("No matching cards.").waitFor();
  await search.fill("ОКНО");
  const translation = await page.getByRole("cell", { name: "окно" }).boundingBox();
  assert(translation);
  await page.mouse.click(
    translation.x + translation.width / 2,
    translation.y + translation.height / 2,
  );
  await page.getByRole("heading", { name: "ventana" }).waitFor();
  assert.equal(await page.getByRole("table").isVisible(), true);
  await fit();
  // A narrow pane in a desktop window uses the same layout as mobile.
  await page.locator("#host").evaluate((el) => (el.style.width = "320px"));
  await page.getByRole("button", { name: "Back to cards" }).waitFor();
  assert.equal(await page.getByRole("table").isVisible(), false);
  await click("Back to cards");
  assert.equal(await search.inputValue(), "ОКНО");
  await fit();
  await page.locator("#host").evaluate((el) => (el.style.width = ""));

  assert.equal(await page.getByRole("button", { name: "Start review" }).count(), 0);
  await click("Español");
  await click("Start review");
  await page.getByText("Show answer").waitFor();
  assert.equal(await page.getByRole("navigation", { name: "Decks" }).count(), 0);
  assert.equal(await page.getByText("окно").count(), 0);
  assert.equal(await page.locator(".grades").count(), 0);
  await page.keyboard.press("Space");
  await page.getByText("окно").waitFor();
  assert.equal(await page.locator(".grades button").count(), 4);
  for (const width of [320, 390, 768, 1024]) {
    await page.setViewportSize({ width, height: 640 });
    await fit();
  }
  await page.getByRole("button", { name: /Good/ }).evaluate((el) => {
    el.click();
    el.click();
  });
  await page.getByText("Session complete").waitFor();
  assert.equal(await page.evaluate(() => window.vault.getMarkdownFiles().length), 4);
  await page.evaluate(async () => {
    await window.view.onClose();
    await window.openView();
  });
  await page.getByText("Practiced").waitFor();
  assert.match(await page.locator(".counts").innerText(), /1\s*Practiced/);
  console.log(
    "WebKit: setup, deck navigation, search, responsive inspector, editing, keyboard reveal, double rating and reopen OK",
  );
} finally {
  await browser.close();
}
