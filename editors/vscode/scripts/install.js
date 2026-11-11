// Installs the .vsix that `npm run package` built into VS Code:
//   npm run install-extension            (uses the `code` command)
//   CODE=codium npm run install-extension
const { spawnSync } = require("child_process");
const path = require("path");
const pkg = require("../package.json");

const vsix = path.join(__dirname, "..", `${pkg.name}-${pkg.version}.vsix`);
const code = process.env.CODE || "code";
// `code` is a .cmd shim on Windows, which needs a shell to run.
const result = spawnSync(code, ["--install-extension", vsix, "--force"], {
  stdio: "inherit",
  shell: process.platform === "win32",
});
if (result.error) {
  console.error(`Could not run \`${code}\`: ${result.error.message}`);
  console.error(`Install ${vsix} from VS Code instead: Extensions > ... > Install from VSIX...`);
  process.exit(1);
}
process.exit(result.status === null ? 1 : result.status);
