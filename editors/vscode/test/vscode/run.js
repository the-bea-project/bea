// End-to-end test of the packaged extension in a real VS Code.
//
//   npm run package && npm run test:vscode
//
// Downloads VS Code (once, into .vscode-test/), installs the .vsix into a
// throwaway profile, opens a Bea project and runs test/vscode/suite.js in
// the Extension Host. Needs `bea` and `gleam` on the PATH, and a display
// (on a headless Linux machine: `xvfb-run -a npm run test:vscode`).
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const { downloadAndUnzipVSCode, resolveCliArgsFromVSCodeExecutablePath, runTests } = require("@vscode/test-electron");

const root = path.join(__dirname, "..", "..");
const pkg = require(path.join(root, "package.json"));
const vsix = path.join(root, `${pkg.name}-${pkg.version}.vsix`);

function write(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
}

function makeProject(dir) {
  const made = spawnSync("bea", ["new", "app"], { cwd: dir, encoding: "utf8", shell: process.platform === "win32" });
  if (made.status !== 0) throw new Error("`bea new app` failed: " + (made.stderr || made.error));
  const project = path.join(dir, "app");
  write(
    path.join(project, "src", "app", "describe.bea"),
    `//// A deriver: derived functions describe the record.

pub def record(name: String, fields: fn() -> String) -> String {
  name <> "(" <> fields() <> ")"
}

pub def field(
  label: String,
  of: String,
  _get: fn(r) -> a,
  _next: fn(a) -> String,
) -> String {
  label <> ": " <> of
}

pub def done(_record: r) -> String {
  ""
}

pub def string() -> String {
  "String"
}

pub def int() -> String {
  "Int"
}
`
  );
  write(
    path.join(project, "src", "app", "accounts.bea"),
    `import app/describe

/// An account.
@derive(describe)
pub type Account { name: String, age: Int }

/// A guest account.
pub def account_guest() -> Account {
  Account(name: "guest", age: 0)
}

pub def older(0, account) { account }
pub def older(_, Account(name:, age:)) { Account(name:, age: age + 1) }
`
  );
  write(
    path.join(project, "src", "app", "bank.bea"),
    `import app/accounts.{type Account, Account}

pub def open() -> Account {
  guest = Account.guest()
  accounts.older(1, guest)
}

pub def label(account: Account) -> String {
  Account(name:, age:) = account
  name <> " " <> int.to_string(age)
}
`
  );
  return project;
}

(async () => {
  if (!fs.existsSync(vsix)) throw new Error(`${vsix} not found: run \`npm run package\` first`);
  const work = fs.mkdtempSync(path.join(os.tmpdir(), "bea-vscode-"));
  const project = makeProject(work);
  const extensionsDir = path.join(work, "extensions");
  const userDataDir = path.join(work, "user-data");
  const profile = ["--extensions-dir", extensionsDir, "--user-data-dir", userDataDir, "--no-sandbox"];

  const cachePath = process.env.VSCODE_TEST_CACHE || path.join(root, ".vscode-test");
  const vscodeExecutablePath = await downloadAndUnzipVSCode({ version: process.env.VSCODE_VERSION || "stable", cachePath });
  const [cli, ...cliArgs] = resolveCliArgsFromVSCodeExecutablePath(vscodeExecutablePath);
  const installed = spawnSync(cli, [...cliArgs, ...profile, "--install-extension", vsix, "--force"], {
    encoding: "utf8",
    shell: process.platform === "win32",
  });
  process.stdout.write(installed.stdout || "");
  if (installed.status !== 0) throw new Error("Installing the .vsix failed: " + installed.stderr);

  await runTests({
    vscodeExecutablePath,
    extensionDevelopmentPath: path.join(__dirname, "harness"),
    extensionTestsPath: path.join(__dirname, "suite.js"),
    launchArgs: [project, ...profile, "--disable-gpu", "--disable-workspace-trust", "--skip-welcome", "--skip-release-notes"],
  });
  fs.rmSync(work, { recursive: true, force: true });
})().catch((error) => {
  console.error(error && error.message ? error.message : error);
  process.exit(1);
});
