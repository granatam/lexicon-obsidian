import { Plugin, ItemView, TFolder, type Vault, type WorkspaceLeaf } from "obsidian";
import { mount, unmount } from "svelte";
import App from "./App.svelte";
import { LibraryService } from "./library-service";
import type { Store } from "./library";
import { check, Problem, profilePath } from "./codec";
import { byteLength, fileByteLimit } from "./card-packs";
import { defaultSessionOptions, sessionSizes, type StudyPreferences } from "./study-session";
import { desktopChatGPT } from "./ai/desktop";

const type = "personal-flashcards";
function id() {
  if (crypto.randomUUID) return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  return Array.from(
    bytes,
    (v, i) => ([4, 6, 8, 10].includes(i) ? "-" : "") + v.toString(16).padStart(2, "0"),
  ).join("");
}
function safe(path: string) {
  check(
    path.startsWith("Flashcards/") &&
      !/[\\\0]/.test(path) &&
      path.split("/").every((s) => s && s !== "." && s !== ".."),
  );
  return path;
}
function vaultStore(vault: Vault): Store {
  function file(path: string) {
    const f = vault.getFileByPath(safe(path));
    check(f && f.path === path && f.stat.size <= fileByteLimit(path));
    return f;
  }
  return {
    paths: () =>
      vault
        .getMarkdownFiles()
        .map((f) => f.path)
        .filter((p) => p.startsWith("Flashcards/") && !/^Flashcards\/(Exports|Media)\//.test(p)),
    empty() {
      const root = vault.getAbstractFileByPath("Flashcards");
      return !root || (root instanceof TFolder && root.children.length === 0);
    },
    read: (path) => vault.read(file(path)),
    async create(path, raw) {
      check(byteLength(raw) <= fileByteLimit(path));
      const parts = safe(path).split("/");
      for (let i = 1; i < parts.length; i++) {
        const dir = parts.slice(0, i).join("/");
        if (!vault.getAbstractFileByPath(dir)) {
          try {
            await vault.createFolder(dir);
          } catch {
            check(vault.getAbstractFileByPath(dir) instanceof TFolder);
          }
        }
        check(vault.getAbstractFileByPath(dir) instanceof TFolder);
      }
      await vault.create(path, raw);
    },
    async replace(path, expected, next) {
      check(
        (safe(path) === profilePath || /^Flashcards\/(Cards|Decks|Languages)\//.test(path)) &&
          byteLength(next) <= fileByteLimit(path),
      );
      const f = file(path);
      await vault.process(f, (current) => {
        if (f.path !== path || current !== expected) throw new Problem("changed");
        return next;
      });
    },
    async trash(path, expected) {
      check(/^Flashcards\/(Languages|Cards|Decks)\//.test(safe(path)));
      const f = file(path);
      if ((await vault.read(f)) !== expected || f.path !== path || vault.getFileByPath(path) !== f)
        throw new Problem("changed");
      await vault.trash(f, false);
    },
  };
}
class FlashView extends ItemView {
  private ui?: ReturnType<typeof mount>;
  constructor(
    leaf: WorkspaceLeaf,
    private service: LibraryService,
    private studyPreferences: StudyPreferences,
    private chatGPT: ReturnType<typeof desktopChatGPT>,
  ) {
    super(leaf);
  }
  getViewType() {
    return type;
  }
  getDisplayText() {
    return "Lexicon";
  }
  getIcon() {
    return "layers";
  }
  async onOpen() {
    const target = this.contentEl;
    target.classList.add("pf-host");
    this.app.workspace.onLayoutReady(() => {
      if (!this.live) return;
      const refresh = () => target.dispatchEvent(new CustomEvent("pf-refresh"));
      const changed = (path: string) => {
        if (path === "Flashcards" || path.startsWith("Flashcards/")) refresh();
      };
      const v = this.app.vault;
      this.registerEvent(v.on("create", (f) => changed(f.path)));
      this.registerEvent(v.on("modify", (f) => changed(f.path)));
      this.registerEvent(v.on("delete", (f) => changed(f.path)));
      this.registerEvent(
        v.on("rename", (f, old) => {
          changed(old);
          changed(f.path);
        }),
      );
      this.registerDomEvent(window, "focus", refresh);
      this.ui = mount(App, {
        target,
        props: {
          service: this.service,
          app: this.app,
          chatGPT: this.chatGPT,
          studyPreferences: this.studyPreferences,
          target,
        },
      });
    });
  }
  private live = true;
  async onClose() {
    this.live = false;
    if (this.ui) await unmount(this.ui);
    this.ui = undefined;
    this.contentEl.classList.remove("pf-host");
  }
}
export default class Flashcards extends Plugin {
  onload() {
    const service = new LibraryService(vaultStore(this.app.vault), () => Date.now(), id);
    const chatGPT = desktopChatGPT();
    this.register(() => chatGPT?.connection.dispose());
    const settings = async () => {
      const stored: unknown = await this.loadData();
      return stored && typeof stored === "object" && !Array.isArray(stored) ? stored : {};
    };
    const studyPreferences: StudyPreferences = {
      read: async () => {
        const data = await settings();
        const mode = "studyPresentation" in data ? data.studyPresentation : undefined;
        const direction = "studyDirection" in data ? data.studyDirection : undefined;
        const vocabulary = "studyVocabulary" in data ? data.studyVocabulary : undefined;
        const size = "studySize" in data ? data.studySize : undefined;
        return {
          vocabulary:
            vocabulary === "scheduled" || vocabulary === "new"
              ? vocabulary
              : defaultSessionOptions.vocabulary,
          size: sessionSizes.find((preset) => preset === size) ?? defaultSessionOptions.size,
          mode: mode === "type" ? mode : defaultSessionOptions.mode,
          direction:
            direction === "reverse" || direction === "mixed"
              ? direction
              : defaultSessionOptions.direction,
        };
      },
      write: async ({ mode, direction, vocabulary, size }) =>
        this.saveData({
          ...(await settings()),
          studyPresentation: mode,
          studyDirection: direction,
          studyVocabulary: vocabulary,
          studySize: size,
        }),
    };
    this.registerView(type, (leaf) => new FlashView(leaf, service, studyPreferences, chatGPT));
    this.register(() => this.app.workspace.detachLeavesOfType(type));
    const open = async () => {
      const ws = this.app.workspace;
      let leaf = ws.getLeavesOfType(type)[0];
      if (!leaf) {
        leaf = ws.getLeaf("tab");
        await leaf.setViewState({ type, active: true });
      }
      await ws.revealLeaf(leaf);
    };
    this.addRibbonIcon("layers", "Lexicon", open);
    this.addCommand({
      id: "open-flashcards",
      name: "Open Lexicon",
      callback: open,
    });
  }
}
