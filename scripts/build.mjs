import { build, context } from "esbuild";
import { compile } from "svelte/compiler";
import ts from "typescript";
import { readFile, copyFile, mkdir, writeFile, readdir } from "node:fs/promises";

const dir = "dist/personal-flashcards";
// Only the desktop AI adapter loads these built-ins, after Obsidian's platform check.
const desktopImports = [
  "node:http",
  "node:https",
  "node:fs/promises",
  "node:os",
  "node:path",
  "node:child_process",
  "node:process",
];
const hostImports = ["obsidian", ...desktopImports];
await mkdir(dir, { recursive: true });
const options = {
  entryPoints: ["src/main.ts"],
  bundle: true,
  format: "cjs",
  platform: "browser",
  target: "safari16",
  external: hostImports,
  outfile: `${dir}/main.js`,
  minify: true,
  metafile: true,
  define: {
    "process.env.NODE_ENV": '"production"',
    "globalThis.process.env.NODE_ENV": '"production"',
  },
  plugins: [
    {
      name: "plugin",
      setup(api) {
        api.onLoad({ filter: /\.svelte$/ }, async ({ path }) => ({
          contents: compile(await readFile(path, "utf8"), {
            filename: path,
            generate: "client",
            css: "injected",
            discloseVersion: false,
          }).js.code,
          watchFiles: ["src/styles.css", "manifest.json"],
        }));
        api.onEnd(async (result) => {
          if (!result.metafile) return;
          const imports = Object.values(result.metafile.outputs).flatMap((o) => o.imports);
          if (imports.some((i) => !hostImports.includes(i.path))) throw Error("Unexpected import");
          const js = await readFile(options.outfile, "utf8");
          const ast = ts.createSourceFile("main.js", js, ts.ScriptTarget.Latest, true);
          function inspect(node) {
            if (
              ts.isIdentifier(node) &&
              ["process", "Buffer", "__require", "eval", "require"].includes(node.text)
            ) {
              const parent = node.parent;
              const method = ts.isMethodDeclaration(parent) && parent.name === node;
              const member =
                ts.isPropertyAccessExpression(parent) &&
                parent.name === node &&
                parent.expression.getText() !== "globalThis";
              const host =
                node.text === "require" &&
                ts.isCallExpression(parent) &&
                parent.arguments.length === 1 &&
                ts.isStringLiteral(parent.arguments[0]) &&
                hostImports.includes(parent.arguments[0].text);
              if (!method && !member && !host) throw Error(`Unexpected global: ${node.text}`);
            }
            if (ts.isNewExpression(node) && node.expression.getText() === "Function")
              throw Error("Dynamic code");
            ts.forEachChild(node, inspect);
          }
          inspect(ast);
          const modules = new Set();
          for (const output of Object.values(result.metafile.outputs)) {
            for (const [path, input] of Object.entries(output.inputs)) {
              const root = path.match(/^node_modules\/(?:@[^/]+\/)?[^/]+/)?.[0];
              if (root && input.bytesInOutput) modules.add(root);
            }
          }
          const notices = [];
          for (const root of [...modules].sort()) {
            const pkg = JSON.parse(await readFile(root + "/package.json", "utf8"));
            const license = (await readdir(root)).find((f) =>
              /^license(?:-mit)?(\.txt|\.md)?$/i.test(f),
            );
            if (!license) throw Error("Missing license for " + pkg.name);
            notices.push(
              `${pkg.name}@${pkg.version} (${pkg.license})\n${await readFile(root + "/" + license, "utf8")}`,
            );
          }
          await writeFile(`${dir}/THIRD-PARTY-NOTICES.txt`, notices.join("\n\n"));
          await copyFile("manifest.json", `${dir}/manifest.json`);
          await copyFile("src/styles.css", `${dir}/styles.css`);
          console.log("Browser bundle checked:", options.outfile);
        });
      },
    },
  ],
};
if (process.argv.includes("--watch")) await (await context(options)).watch();
else await build(options);
