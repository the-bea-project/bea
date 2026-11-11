// Checks that package.json, the files it points to and extension.js agree.
// Run with `npm test`.
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const root = path.join(__dirname, "..");
const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
const source = fs.readFileSync(path.join(root, "extension.js"), "utf8");
const contributes = pkg.contributes;
const exists = (file) => assert.ok(fs.existsSync(path.join(root, file)), `${file} is missing`);
const json = (file) => JSON.parse(fs.readFileSync(path.join(root, file), "utf8"));

// Every contributed file exists and parses.
exists(pkg.icon);
for (const language of contributes.languages) {
  json(language.configuration);
  exists(language.icon.light);
  exists(language.icon.dark);
}
for (const grammar of contributes.grammars) assert.strictEqual(json(grammar.path).scopeName, grammar.scopeName);
for (const snippets of contributes.snippets) {
  for (const [name, snippet] of Object.entries(json(snippets.path))) {
    assert.ok(snippet.prefix && snippet.body && snippet.description, `snippet ${name} is incomplete`);
  }
}

// Every command is registered, and the other way round.
const declared = contributes.commands.map((c) => c.command).sort();
const registered = [...source.matchAll(/registerCommand\("([^"]+)"/g)].map((m) => m[1]).sort();
assert.deepStrictEqual(registered, declared, "commands in package.json and extension.js differ");
for (const menu of Object.values(contributes.menus)) {
  for (const item of menu) assert.ok(declared.includes(item.command), `menu item ${item.command} is not a command`);
}

// Every setting the client reads is declared.
const settings = Object.keys(contributes.configuration.properties);
for (const match of source.matchAll(/config\(\)\.get\("([^"]+)"/g)) {
  assert.ok(settings.includes("bea." + match[1]), `setting bea.${match[1]} is not declared`);
}

// The task type and the problem matcher the tasks use.
assert.ok(contributes.taskDefinitions.some((t) => t.type === "bea"));
assert.ok(source.includes('registerTaskProvider("bea"'));
assert.ok(contributes.problemMatchers.some((m) => m.name === "bea") && source.includes('"$bea"'));
const [head, location] = contributes.problemMatchers[0].pattern.map((p) => new RegExp(p.regexp));
assert.deepStrictEqual("error: Type mismatch".match(head).slice(1, 3), ["error", "Type mismatch"]);
assert.deepStrictEqual("   ┌─ src/demo.bea:16:22".match(location).slice(1, 4), ["src/demo.bea", "16", "22"]);
assert.deepStrictEqual("  ┌─ src/a.bea:4:3".match(location).slice(1, 4), ["src/a.bea", "4", "3"]);

// The bundle is what is loaded, and it is what gets packaged.
assert.strictEqual(pkg.main, "./dist/extension.js");
assert.ok(pkg.scripts["vscode:prepublish"].includes("build"));

// The version follows the compiler's.
const toml = fs.readFileSync(path.join(root, "..", "..", "bea.toml"), "utf8");
assert.strictEqual(pkg.version, toml.match(/^version = "([^"]+)"/m)[1], "package.json and bea.toml versions differ");

// `moduleName`, used by "Run This Module".
const Module = require("module");
const load = Module._load;
Module._load = (request, ...rest) => (request === "vscode" ? { TaskGroup: {} } : request.startsWith("vscode-languageclient") ? {} : load(request, ...rest));
const { moduleName } = require("../extension.js");
Module._load = load;
const project = path.join(path.sep, "work", "app");
assert.strictEqual(moduleName(project, path.join(project, "src", "app", "tasks", "seed.bea")), "app/tasks/seed");
assert.strictEqual(moduleName(project, path.join(project, "src", "app.bea")), "app");
assert.strictEqual(moduleName(project, path.join(project, "test", "x.bea")), undefined);
assert.strictEqual(moduleName(project, path.join(project, "src", "helper.gleam")), undefined);

console.log("All manifest checks passed");
