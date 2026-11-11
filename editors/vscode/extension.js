// VS Code client for Bea.
//
// Three things live here:
//
// - the language client, which starts `bea lsp` (the language server that is
//   part of the `bea` command) and speaks LSP with it over stdio. The server
//   wraps `gleam lsp`, so Gleam must be installed too. Diagnostics, hover,
//   go to definition, references, rename, completion, signature help,
//   formatting and document symbols all come from it;
// - the `bea` tasks (build, check, test, run, format), with a problem
//   matcher that puts the compiler's errors in the Problems panel;
// - commands: restart the server, show the Gleam a file compiles to, and
//   run the tasks.
//
// Syntax highlighting needs no code: it is the TextMate grammar in
// `syntaxes/bea.tmLanguage.json`, declared in `package.json`.

const vscode = require("vscode");
const path = require("path");
const fs = require("fs");
const { execFile } = require("child_process");
const { LanguageClient, TransportKind } = require("vscode-languageclient/node");

const TOOLCHAIN_URL = "https://the-bea-project.github.io/website/toolchain/";

let client;
let status;
let output;

// --- Settings --------------------------------------------------------------------

function config() {
  return vscode.workspace.getConfiguration("bea");
}

function beaCommand() {
  return config().get("path") || "bea";
}

/// The environment `bea` runs in: the user's, with `bea.gleamPath`.
function beaEnv() {
  const env = { ...process.env };
  const gleam = config().get("gleamPath");
  if (gleam) env.BEA_GLEAM = gleam;
  return env;
}

// --- The language server ---------------------------------------------------------

function serverOptions() {
  const command = beaCommand();
  const env = beaEnv();
  return {
    run: { command, args: ["lsp"], transport: TransportKind.stdio, options: { env } },
    // In the Extension Development Host the server also logs what it does.
    debug: {
      command,
      args: ["lsp"],
      transport: TransportKind.stdio,
      options: { env: { ...env, BEA_LSP_LOG: "1" } },
    },
  };
}

function clientOptions() {
  return {
    documentSelector: [{ scheme: "file", language: "bea" }],
    initializationOptions: {
      completion: { callParentheses: config().get("completion.callParentheses", true) },
      format: { organizeImports: config().get("format.organizeImports", true) },
    },
    synchronize: {
      // Changes made outside the editor (git checkout, codegen, ...) still
      // reach the server.
      fileEvents: vscode.workspace.createFileSystemWatcher(
        "**/{*.bea,bea.toml,src/**/*.gleam,src/**/*.erl,src/**/*.mjs}"
      ),
    },
    outputChannel: output,
  };
}

/// `bea --version`, or the reason it can't be run.
function beaVersion() {
  return new Promise((resolve) => {
    execFile(beaCommand(), ["--version"], { env: beaEnv(), timeout: 15000 }, (error, stdout) => {
      if (error) resolve({ error });
      else resolve({ version: stdout.trim().replace(/^bea\s+/, "") });
    });
  });
}

function setStatus(text, detail, severity) {
  if (!status) return;
  status.text = text;
  status.detail = detail;
  status.severity = severity;
}

async function missingBea(error) {
  const notFound = error && error.code === "ENOENT";
  setStatus(
    "Bea: not found",
    notFound ? `\`${beaCommand()}\` is not on the PATH` : String(error && error.message),
    vscode.LanguageStatusSeverity.Error
  );
  const install = "How to install";
  const settings = "Open settings";
  const choice = await vscode.window.showErrorMessage(
    notFound
      ? `The \`${beaCommand()}\` command was not found. Install Bea, or set \`bea.path\` to the executable. ` +
          "Highlighting and snippets work without it; everything else needs the language server."
      : `\`${beaCommand()} --version\` failed: ${error.message}`,
    install,
    settings
  );
  if (choice === install) vscode.env.openExternal(vscode.Uri.parse(TOOLCHAIN_URL));
  if (choice === settings) vscode.commands.executeCommand("workbench.action.openSettings", "bea.");
}

async function start() {
  const found = await beaVersion();
  if (found.error) {
    await missingBea(found.error);
    return;
  }
  output.appendLine(`[client] bea ${found.version} (${beaCommand()})`);
  setStatus(`Bea ${found.version}`, "starting the language server", vscode.LanguageStatusSeverity.Information);
  client = new LanguageClient("bea", "Bea Language Server", serverOptions(), clientOptions());
  try {
    await client.start();
    setStatus(`Bea ${found.version}`, "language server running", vscode.LanguageStatusSeverity.Information);
  } catch (error) {
    client = undefined;
    setStatus(`Bea ${found.version}`, "the language server did not start", vscode.LanguageStatusSeverity.Error);
    vscode.window.showErrorMessage(
      `Could not start the Bea language server (${error.message}). ` +
        "Check that `gleam` is installed (or set `bea.gleamPath`), then run “Bea: Restart Language Server”."
    );
  }
}

async function stop() {
  const running = client;
  client = undefined;
  if (running) {
    try {
      await running.stop();
    } catch (_) {
      // Already gone.
    }
  }
}

async function restart() {
  await stop();
  await start();
}

// --- Show Generated Gleam ----------------------------------------------------------

// The Gleam the current buffer compiles to (unsaved changes included) —
// handy to see what Bea does with a piece of syntax.
async function showGeneratedGleam() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.languageId !== "bea") return;
  const source = editor.document.getText();
  const result = await new Promise((resolve) => {
    const child = execFile(
      beaCommand(),
      ["transpile", "--stdin"],
      { env: { ...beaEnv(), NO_COLOR: "1" }, cwd: projectRoot(editor.document.uri), maxBuffer: 16 * 1024 * 1024 },
      (error, stdout, stderr) => resolve({ error, stdout, stderr })
    );
    child.stdin.end(source);
  });
  if (result.error && !result.stdout) {
    vscode.window.showErrorMessage(
      "Bea could not compile this file:\n" + (result.stderr || result.error.message)
    );
    return;
  }
  // Highlighted as Gleam when a Gleam extension is installed.
  const languages = await vscode.languages.getLanguages();
  const doc = await vscode.workspace.openTextDocument({
    language: languages.includes("gleam") ? "gleam" : "plaintext",
    content: result.stdout,
  });
  await vscode.window.showTextDocument(doc, { viewColumn: vscode.ViewColumn.Beside, preview: true });
}

// --- Projects ----------------------------------------------------------------------

/// The directory of the nearest `bea.toml` above a file, else its workspace
/// folder, else its own directory.
function projectRoot(uri) {
  if (uri && uri.scheme === "file") {
    let dir = path.dirname(uri.fsPath);
    for (;;) {
      if (fs.existsSync(path.join(dir, "bea.toml"))) return dir;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
    const folder = vscode.workspace.getWorkspaceFolder(uri);
    return folder ? folder.uri.fsPath : path.dirname(uri.fsPath);
  }
  const folders = vscode.workspace.workspaceFolders;
  return folders && folders.length > 0 ? folders[0].uri.fsPath : undefined;
}

function activeProject() {
  const editor = vscode.window.activeTextEditor;
  return projectRoot(editor ? editor.document.uri : undefined);
}

/// `app/tasks/seed` for `<project>/src/app/tasks/seed.bea`, as `bea run -m`
/// wants it; undefined for a file outside `src/`.
function moduleName(root, file) {
  const relative = path.relative(path.join(root, "src"), file);
  if (relative.startsWith("..") || path.isAbsolute(relative) || !relative.endsWith(".bea")) {
    return undefined;
  }
  return relative.slice(0, -".bea".length).split(path.sep).join("/");
}

// --- Tasks -------------------------------------------------------------------------

const TASKS = [
  { name: "build", args: ["build"], group: vscode.TaskGroup.Build },
  { name: "check", args: ["check"], group: vscode.TaskGroup.Build },
  { name: "test", args: ["test"], group: vscode.TaskGroup.Test },
  { name: "run", args: ["run"] },
  { name: "format", args: ["format"] },
];

function beaTask(definition, scope, cwd) {
  const args = Array.isArray(definition.args) && definition.args.length > 0 ? definition.args : [definition.command];
  const label = definition.command === args.join(" ") ? definition.command : args.join(" ");
  const task = new vscode.Task(
    definition,
    scope || vscode.TaskScope.Workspace,
    label,
    "bea",
    new vscode.ProcessExecution(beaCommand(), args, { cwd, env: beaEnv() }),
    ["$bea"]
  );
  const known = TASKS.find((t) => t.name === definition.command);
  if (known && known.group) task.group = known.group;
  task.presentationOptions = { reveal: vscode.TaskRevealKind.Always, clear: true };
  return task;
}

/// One set of tasks per Bea project in the workspace.
async function provideTasks() {
  const tasks = [];
  for (const folder of vscode.workspace.workspaceFolders || []) {
    const pattern = new vscode.RelativePattern(folder, "**/bea.toml");
    const found = await vscode.workspace.findFiles(pattern, "**/{.beabuild,build,node_modules}/**", 20);
    for (const file of found) {
      const cwd = path.dirname(file.fsPath);
      for (const t of TASKS) {
        const definition = { type: "bea", command: t.name, args: t.args };
        const relative = path.relative(folder.uri.fsPath, cwd);
        if (relative) definition.cwd = relative;
        const task = beaTask(definition, folder, cwd);
        if (relative) task.name = `${t.name} (${relative})`;
        tasks.push(task);
      }
    }
  }
  return tasks;
}

/// A task from tasks.json: `{ "type": "bea", "command": "test", "args": [...] }`.
function resolveTask(task) {
  const definition = task.definition;
  if (!definition || !definition.command) return undefined;
  const scope = task.scope && typeof task.scope === "object" ? task.scope : undefined;
  const base = scope ? scope.uri.fsPath : activeProject();
  const cwd = definition.cwd && base ? path.resolve(base, definition.cwd) : base;
  return beaTask(definition, task.scope, cwd);
}

async function runBea(command, args) {
  const cwd = activeProject();
  if (!cwd) {
    vscode.window.showWarningMessage("Open a Bea project (a folder with a bea.toml) first.");
    return;
  }
  // What is run is what is on disk.
  await vscode.workspace.saveAll(false);
  const editor = vscode.window.activeTextEditor;
  const folder = editor ? vscode.workspace.getWorkspaceFolder(editor.document.uri) : undefined;
  await vscode.tasks.executeTask(beaTask({ type: "bea", command, args }, folder, cwd));
}

/// `bea run -m <module>` for the file being edited.
async function runFile() {
  const editor = vscode.window.activeTextEditor;
  if (!editor || editor.document.languageId !== "bea") return;
  const root = projectRoot(editor.document.uri);
  const module = root && moduleName(root, editor.document.uri.fsPath);
  if (module) {
    await runBea("run", ["run", "-m", module]);
  } else {
    // A loose file: `bea run file.bea` treats its directory as the sources.
    await runBea("run", ["run", editor.document.uri.fsPath]);
  }
}

// --- Activation --------------------------------------------------------------------

async function activate(context) {
  output = vscode.window.createOutputChannel("Bea Language Server");
  status = vscode.languages.createLanguageStatusItem("bea.status", { language: "bea" });
  status.name = "Bea";
  status.command = { title: "Restart", command: "bea.restartServer" };
  setStatus("Bea", "starting", vscode.LanguageStatusSeverity.Information);

  context.subscriptions.push(
    output,
    status,
    vscode.commands.registerCommand("bea.restartServer", restart),
    vscode.commands.registerCommand("bea.showServerOutput", () => output.show(true)),
    vscode.commands.registerCommand("bea.showGeneratedGleam", showGeneratedGleam),
    vscode.commands.registerCommand("bea.build", () => runBea("build", ["build"])),
    vscode.commands.registerCommand("bea.check", () => runBea("check", ["check"])),
    vscode.commands.registerCommand("bea.test", () => runBea("test", ["test"])),
    vscode.commands.registerCommand("bea.run", () => runBea("run", ["run"])),
    vscode.commands.registerCommand("bea.runFile", runFile),
    vscode.tasks.registerTaskProvider("bea", { provideTasks, resolveTask }),
    vscode.workspace.onDidChangeConfiguration(async (event) => {
      if (
        event.affectsConfiguration("bea.path") ||
        event.affectsConfiguration("bea.gleamPath") ||
        event.affectsConfiguration("bea.completion") ||
        event.affectsConfiguration("bea.format")
      ) {
        await restart();
      }
    })
  );
  await start();
}

async function deactivate() {
  await stop();
}

module.exports = { activate, deactivate, moduleName };
