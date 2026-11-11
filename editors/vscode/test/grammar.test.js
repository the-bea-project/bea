// Tokenises Bea code with the TextMate grammar, the way VS Code does, and
// checks the scopes that matter. Run with `npm test`.
const fs = require("fs");
const path = require("path");
const assert = require("assert");
const oniguruma = require("vscode-oniguruma");
const textmate = require("vscode-textmate");

const root = path.join(__dirname, "..");
const repo = path.join(root, "..", "..");

async function loadGrammar() {
  const wasm = fs.readFileSync(require.resolve("vscode-oniguruma/release/onig.wasm")).buffer;
  await oniguruma.loadWASM(wasm);
  const registry = new textmate.Registry({
    onigLib: Promise.resolve({
      createOnigScanner: (patterns) => new oniguruma.OnigScanner(patterns),
      createOnigString: (s) => new oniguruma.OnigString(s),
    }),
    loadGrammar: async (scopeName) => {
      if (scopeName !== "source.bea") return null;
      const file = path.join(root, "syntaxes", "bea.tmLanguage.json");
      return textmate.parseRawGrammar(fs.readFileSync(file, "utf8"), file);
    },
  });
  return registry.loadGrammar("source.bea");
}

/// [text, scopes] for every token of `source`.
function tokenize(grammar, source) {
  const tokens = [];
  let stack = textmate.INITIAL;
  for (const line of source.split("\n")) {
    const result = grammar.tokenizeLine(line, stack);
    for (const t of result.tokens) {
      tokens.push([line.slice(t.startIndex, t.endIndex), t.scopes]);
    }
    stack = result.ruleStack;
  }
  return tokens;
}

function scopeOf(tokens, text, occurrence = 0) {
  const found = tokens.filter((t) => t[0] === text);
  assert.ok(found.length > occurrence, `no token ${JSON.stringify(text)} (#${occurrence}) among ${JSON.stringify(tokens.map((t) => t[0]))}`);
  return found[occurrence][1];
}

function expectScope(tokens, text, scope, occurrence = 0) {
  const scopes = scopeOf(tokens, text, occurrence);
  assert.ok(
    scopes.some((s) => s === scope || s.startsWith(scope + ".")),
    `${JSON.stringify(text)} (#${occurrence}) should be ${scope}, is ${scopes.join(" ")}`
  );
}

function refuteScope(tokens, text, scope, occurrence = 0) {
  const scopes = scopeOf(tokens, text, occurrence);
  assert.ok(!scopes.some((s) => s.startsWith(scope)), `${JSON.stringify(text)} should not be ${scope}: ${scopes.join(" ")}`);
}

const cases = [];
const test = (name, run) => cases.push([name, run]);

test("definitions and keywords", (g) => {
  const t = tokenize(g, 'pub def area(Circle(r)) -> Float {\n  return 3.14 *. r\n}\npub opaque type Email { address: String }\nconst max_players: Int = 4');
  expectScope(t, "pub", "keyword.other.declaration");
  expectScope(t, "def", "keyword.other.declaration");
  expectScope(t, "area", "entity.name.function");
  expectScope(t, "Circle", "entity.name.type");
  expectScope(t, "Float", "support.type.primitive");
  expectScope(t, "return", "keyword.control");
  expectScope(t, "3.14", "constant.numeric.float");
  expectScope(t, "*.", "keyword.operator");
  expectScope(t, "opaque", "keyword.other.declaration");
  expectScope(t, "Email", "entity.name.type.class");
  expectScope(t, "address", "variable.parameter");
  expectScope(t, "max_players", "variable.other.constant");
  expectScope(t, "4", "constant.numeric.integer");
});

test("every keyword of the lexer is highlighted", (g) => {
  const lexer = fs.readFileSync(path.join(repo, "src", "bea", "lexer.bea"), "utf8");
  const table = lexer.slice(lexer.indexOf("def keyword_or_name"), lexer.indexOf('"_" -> Underscore'));
  const keywords = [...table.matchAll(/"([a-z]+)" ->/g)].map((m) => m[1]);
  assert.ok(keywords.length >= 21, `found only ${keywords.length} keywords in the lexer`);
  for (const keyword of keywords) {
    const t = tokenize(g, `  ${keyword} x`);
    expectScope(t, keyword, "keyword");
  }
});

test("control flow, guards and ?", (g) => {
  const t = tokenize(g, 'user = auth(req)? else reason -> unauthorized(reason)\ncond {\n  n > 1 and not done -> "big"\n  _ -> todo\n}\nxs |> list.map(double)');
  expectScope(t, "?", "keyword.operator.try");
  expectScope(t, "else", "keyword.control");
  expectScope(t, "->", "keyword.operator.arrow");
  expectScope(t, "cond", "keyword.control");
  expectScope(t, "and", "keyword.operator.logical");
  expectScope(t, "not", "keyword.operator.logical");
  expectScope(t, "todo", "keyword.other.debug");
  expectScope(t, "_", "comment.unused");
  expectScope(t, "|>", "keyword.operator.pipe");
  expectScope(t, "auth", "entity.name.function.call");
  expectScope(t, "map", "entity.name.function.call");
});

test("strings, escapes and interpolation", (g) => {
  const t = tokenize(g, 'x = "Hello, #{string.uppercase(name)}! \\n \\u{1F600} \\#{no} \\q"');
  expectScope(t, "Hello, ", "string.quoted.double");
  expectScope(t, "#{", "punctuation.section.interpolation.begin");
  expectScope(t, "uppercase", "entity.name.function.call");
  expectScope(t, "uppercase", "meta.interpolation");
  expectScope(t, "\\n", "constant.character.escape");
  expectScope(t, "\\u{1F600}", "constant.character.escape.unicode");
  expectScope(t, "\\#", "constant.character.escape");
  expectScope(t, "\\q", "invalid.illegal.unknown-escape");
  // After the string, code again.
  const after = tokenize(g, 'a = "x#{y}z"\nb = 1');
  expectScope(after, "1", "constant.numeric.integer");
  refuteScope(after, "b ", "string");
});

test("braces and strings inside an interpolation don't end it", (g) => {
  const t = tokenize(g, 'a = "n: #{ %{"k": "}"} |> dict.size |> int.to_string } done"\nb = 2');
  expectScope(t, " dict.size ", "meta.interpolation");
  expectScope(t, "k", "string.quoted.double");
  expectScope(t, " done", "string.quoted.double");
  refuteScope(t, " done", "meta.interpolation");
  expectScope(t, "2", "constant.numeric.integer");
  refuteScope(t, "2", "string");
});

test("raw strings take no escapes or interpolation", (g) => {
  const t = tokenize(g, 'a = `raw \\n #{x} "quoted"`\nb = 3');
  expectScope(t, 'raw \\n #{x} "quoted"', "string.quoted.other.raw");
  expectScope(t, "3", "constant.numeric.integer");
});

test("comments", (g) => {
  const t = tokenize(g, '//// Module doc\n/// Doc "comment"\n// plain def x\nx = 1 // trailing');
  expectScope(t, "//// Module doc", "comment.line.documentation");
  expectScope(t, '/// Doc "comment"', "comment.line.documentation");
  expectScope(t, "// plain def x", "comment.line.double-slash");
  expectScope(t, "// trailing", "comment.line.double-slash");
});

test("attributes", (g) => {
  const t = tokenize(g, '@derive(decoder, encoder)\npub type User { name: String }\n@external(erlang, "gb_trees", "empty")\npub def new_tree() -> Tree(k, v)\n@deprecated("use main")\n@internal');
  expectScope(t, "@derive", "storage.modifier.attribute");
  expectScope(t, "decoder", "entity.name.namespace");
  expectScope(t, "encoder", "entity.name.namespace");
  expectScope(t, "@external", "storage.modifier.attribute");
  expectScope(t, "erlang", "constant.language.target");
  expectScope(t, "gb_trees", "string.quoted.double");
  expectScope(t, "@deprecated", "storage.modifier.attribute");
  expectScope(t, "@internal", "storage.modifier.attribute");
  // The type after the attribute is highlighted as usual.
  expectScope(t, "User", "entity.name.type.class");
});

test("imports", (g) => {
  const t = tokenize(g, "import gleam/dict.{type Dict}\nimport my_app/util as u");
  expectScope(t, "import", "keyword.other.declaration");
  expectScope(t, "gleam/dict", "entity.name.namespace");
  expectScope(t, "type", "keyword.other.declaration");
  expectScope(t, "my_app/util", "entity.name.namespace");
  expectScope(t, "as", "keyword.other.declaration");
  expectScope(t, "u", "entity.name.namespace");
});

test("numbers and tuple indexes", (g) => {
  const t = tokenize(g, "a = 0xFF + 0b1010 + 0o17 + 1_000 + 2.5e3 + 1.\nb = pair.0.1");
  expectScope(t, "0xFF", "constant.numeric.hex");
  expectScope(t, "0b1010", "constant.numeric.binary");
  expectScope(t, "0o17", "constant.numeric.octal");
  expectScope(t, "1_000", "constant.numeric.integer");
  expectScope(t, "2.5e3", "constant.numeric.float");
  expectScope(t, "1.", "constant.numeric.float");
  // `pair.0.1` is two indexes, not the float 0.1.
  expectScope(t, "0", "constant.numeric.integer");
  expectScope(t, "1", "constant.numeric.integer");
});

test("labels, records, maps and updates", (g) => {
  const t = tokenize(g, 'p = Point(p | x: 1, y:)\nm = %{scores | "bea": 11}\nuse <- bool.guard(when: x > 3, return: 0)\n[head | tail] = xs\nok = True');
  expectScope(t, "Point", "entity.name.type");
  expectScope(t, "x", "variable.parameter");
  expectScope(t, "y", "variable.parameter");
  expectScope(t, "|", "keyword.operator");
  expectScope(t, "%", "keyword.operator");
  expectScope(t, "use", "keyword.control");
  // Keywords used as labels are labels (`return:` of `bool.guard`).
  expectScope(t, "return", "variable.parameter");
  refuteScope(t, "return", "keyword");
  expectScope(t, "<-", "keyword.operator.arrow");
  expectScope(t, "True", "constant.language.boolean");
});

test("a call needs its parenthesis on the same line", (g) => {
  const t = tokenize(g, "value\n(1, 2)");
  refuteScope(t, "value", "entity.name.function");
});

test("the repository's Bea code tokenises without leaving a string open", (g) => {
  const dirs = ["test/fixtures", "beacode/src", "src/bea", "src/bea/lsp"].map((d) => path.join(repo, d));
  let files = 0;
  for (const dir of dirs) {
    for (const name of fs.readdirSync(dir).filter((f) => f.endsWith(".bea"))) {
      const source = fs.readFileSync(path.join(dir, name), "utf8");
      let stack = textmate.INITIAL;
      for (const line of source.split("\n")) stack = g.tokenizeLine(line, stack).ruleStack;
      // Back at the top level at the end of the file: every string,
      // interpolation and attribute was closed.
      assert.strictEqual(stack.depth, 1, `${name}: the grammar is still inside a construct at the end of the file`);
      files += 1;
    }
  }
  assert.ok(files > 60, `only ${files} files found`);
});

(async () => {
  const grammar = await loadGrammar();
  let failed = 0;
  for (const [name, run] of cases) {
    try {
      run(grammar);
      console.log(`PASS ${name}`);
    } catch (error) {
      failed += 1;
      console.log(`FAIL ${name}\n     ${error.message}`);
    }
  }
  if (failed) {
    console.log(`\n${failed} grammar check(s) failed`);
    process.exit(1);
  }
  console.log("\nAll grammar checks passed");
})();
