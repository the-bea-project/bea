// Runs inside VS Code's Extension Host (see run.js), against the installed
// .vsix and a real `bea lsp`.
const vscode = require("vscode");
const path = require("path");

const results = [];
function check(name, condition, detail) {
  results.push([name, !!condition]);
  console.log(`${condition ? "PASS" : "FAIL"} ${name}${condition ? "" : "\n     " + String(detail).slice(0, 1500)}`);
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/// Calls `f` until `done(result)`, for up to `seconds`.
async function eventually(f, done, seconds = 90) {
  let last;
  for (let waited = 0; waited < seconds * 2; waited += 1) {
    try {
      last = await f();
      if (done(last)) return last;
    } catch (error) {
      last = error;
    }
    await sleep(500);
  }
  return last;
}

function positionOf(doc, needle, offsetInNeedle = 0) {
  const index = doc.getText().indexOf(needle);
  if (index < 0) throw new Error(`no ${JSON.stringify(needle)} in ${doc.uri.fsPath}`);
  return doc.positionAt(index + offsetInNeedle);
}

async function replace(doc, needle, replacement) {
  const start = positionOf(doc, needle);
  const edit = new vscode.WorkspaceEdit();
  edit.replace(doc.uri, new vscode.Range(start, doc.positionAt(doc.offsetAt(start) + needle.length)), replacement);
  await vscode.workspace.applyEdit(edit);
}

const hoverText = (hovers) =>
  (hovers || []).flatMap((h) => h.contents.map((c) => (typeof c === "string" ? c : c.value))).join("\n");

exports.run = async () => {
  const root = vscode.workspace.workspaceFolders[0].uri.fsPath;
  const bankUri = vscode.Uri.file(path.join(root, "src", "app", "bank.bea"));
  const accountsUri = vscode.Uri.file(path.join(root, "src", "app", "accounts.bea"));

  const extension = vscode.extensions.getExtension("bea-lang.bea-vscode");
  check("the .vsix is installed", extension, vscode.extensions.all.map((e) => e.id).filter((id) => !id.startsWith("vscode.")));
  if (!extension) return finish();

  const bank = await vscode.workspace.openTextDocument(bankUri);
  await vscode.window.showTextDocument(bank);
  check("`.bea` files are Bea", bank.languageId === "bea", bank.languageId);
  await extension.activate();
  check("the extension activates", extension.isActive);

  // --- The language server ---
  const hovers = await eventually(
    () => vscode.commands.executeCommand("vscode.executeHoverProvider", bankUri, positionOf(bank, "accounts.older", 10)),
    (h) => hoverText(h).includes("older")
  );
  check("hover comes from the language server", hoverText(hovers).includes("accounts.older("), hoverText(hovers) || hovers);

  await replace(bank, "guest = Account.guest()", "guest = Account.");
  const typed = await eventually(
    () => vscode.commands.executeCommand("vscode.executeCompletionItemProvider", bankUri, positionOf(bank, "guest = Account.", "guest = Account.".length)),
    (list) => list && list.items.some((i) => (i.label.label || i.label) === "guest")
  );
  const labels = ((typed && typed.items) || []).map((i) => i.label.label || i.label);
  check("completion after `Type.` offers the type's functions", labels.includes("guest") && labels.includes("describe"), labels.slice(0, 20));
  await replace(bank, "guest = Account.", "guest = Account.guest()");

  await replace(bank, "  accounts.older(1, guest)", "  pubde\n  accounts.older(1, guest)");
  const snippets = await vscode.commands.executeCommand("vscode.executeCompletionItemProvider", bankUri, positionOf(bank, "  pubde\n", 7));
  const snippet = ((snippets && snippets.items) || []).find((i) => i.kind === vscode.CompletionItemKind.Snippet && (i.label.label || i.label) === "pubdef");
  check("snippets are offered", snippet, ((snippets && snippets.items) || []).map((i) => i.label.label || i.label).slice(0, 20));
  await replace(bank, "  pubde\n", "");

  const definition = await vscode.commands.executeCommand("vscode.executeDefinitionProvider", bankUri, positionOf(bank, "accounts.older", 10));
  const target = definition && definition[0] && (definition[0].uri || definition[0].targetUri);
  check("go to definition opens the Bea module", target && target.fsPath.endsWith(path.join("src", "app", "accounts.bea")), JSON.stringify(definition));

  // The server only knows the documents VS Code has opened.
  await vscode.workspace.openTextDocument(accountsUri);
  await vscode.commands.executeCommand("vscode.executeHoverProvider", accountsUri, new vscode.Position(7, 10));
  const rename = await eventually(
    () => vscode.commands.executeCommand("vscode.executeDocumentRenameProvider", accountsUri, new vscode.Position(4, 10), "Customer"),
    (edit) => edit && edit.size >= 2
  );
  const renamed = rename && rename.entries ? rename.entries().map(([uri, edits]) => [path.basename(uri.fsPath), edits.map((e) => e.newText)]) : rename;
  check(
    "renaming a record edits both modules, in Bea",
    rename && rename.size === 2 && rename.entries().every(([, edits]) => edits.every((e) => /^(Customer|customer_guest)$/.test(e.newText))),
    JSON.stringify(renamed)
  );

  const symbols = await vscode.commands.executeCommand("vscode.executeDocumentSymbolProvider", accountsUri);
  const names = (symbols || []).map((s) => s.name);
  check("document symbols", names.includes("Account") && names.includes("older"), names);

  // A type error shows up as a diagnostic on the Bea code.
  await replace(bank, "int.to_string(age)", "int.to_string(name)");
  const diagnostics = await eventually(
    async () => vscode.languages.getDiagnostics(bankUri),
    (found) => found.some((d) => d.message.includes("Type mismatch"))
  );
  const mismatch = (diagnostics || []).find((d) => d.message.includes("Type mismatch"));
  check("type errors are reported on the Bea source", mismatch && mismatch.range.start.line === 9, JSON.stringify(diagnostics));

  // --- Tasks and the problem matcher ---
  await bank.save();
  const tasks = await vscode.tasks.fetchTasks({ type: "bea" });
  const taskNames = tasks.map((t) => t.name).sort();
  check("tasks are provided", ["build", "check", "format", "run", "test"].every((n) => taskNames.includes(n)), taskNames);
  const build = tasks.find((t) => t.name === "check");
  if (build) {
    const ended = new Promise((resolve) => {
      const listener = vscode.tasks.onDidEndTaskProcess((event) => {
        if (event.execution.task.name === "check") {
          listener.dispose();
          resolve(event.exitCode);
        }
      });
    });
    await vscode.tasks.executeTask(build);
    const exitCode = await Promise.race([ended, sleep(120000).then(() => "timeout")]);
    check("the check task fails on the type error", exitCode !== 0 && exitCode !== "timeout", exitCode);
    const problems = await eventually(
      async () => vscode.languages.getDiagnostics(bankUri),
      (found) => found.some((d) => d.source === "bea" && d.message.includes("Type mismatch")),
      20
    );
    const fromTask = (problems || []).find((d) => d.source === "bea" && d.message.includes("Type mismatch"));
    check("the problem matcher puts the task's error on the file", fromTask && fromTask.range.start.line === 9, JSON.stringify(problems));
  }
  await replace(bank, "int.to_string(name)", "int.to_string(age)");
  await bank.save();

  // --- Commands ---
  const commands = await vscode.commands.getCommands(true);
  const expected = ["bea.restartServer", "bea.showServerOutput", "bea.showGeneratedGleam", "bea.build", "bea.check", "bea.test", "bea.run", "bea.runFile"];
  check("commands are registered", expected.every((c) => commands.includes(c)), expected.filter((c) => !commands.includes(c)));

  await vscode.window.showTextDocument(bank);
  await vscode.commands.executeCommand("bea.showGeneratedGleam");
  const shown = await eventually(
    async () => vscode.window.visibleTextEditors.map((e) => e.document.getText()).find((t) => t.includes("pub fn open()")),
    (text) => !!text,
    30
  );
  check("Show Generated Gleam opens the generated code", shown && shown.includes("accounts.account_guest()"), shown);

  await vscode.commands.executeCommand("bea.restartServer");
  const again = await eventually(
    () => vscode.commands.executeCommand("vscode.executeHoverProvider", bankUri, positionOf(bank, "accounts.older", 10)),
    (h) => hoverText(h).includes("older")
  );
  check("the server answers after a restart", hoverText(again).includes("accounts.older("), hoverText(again));

  return finish();
};

function finish() {
  const failed = results.filter((r) => !r[1]).map((r) => r[0]);
  if (failed.length > 0) throw new Error(`${failed.length} check(s) failed: ${failed.join("; ")}`);
  console.log(`\nAll ${results.length} VS Code checks passed`);
}
