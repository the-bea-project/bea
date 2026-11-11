"""Integration test for `bea lsp` against a real project.

Run: python3 test/lsp/test_lsp.py <path-to-bea-project-with-src/app.bea>
The project is created by the test itself when no path is given.
"""

import json
import os
import shutil
import subprocess
import sys
import tempfile
import time

sys.path.insert(0, os.path.dirname(__file__))
from lsp_client import LspClient, uri  # noqa: E402

FAILURES = []


def check(name, condition, detail=""):
    status = "PASS" if condition else "FAIL"
    print(f"{status} {name}" + ("" if condition else f"\n     {detail}"))
    if not condition:
        FAILURES.append(name)


def position_of(text, needle, offset_in_needle=0, occurrence=0):
    index = -1
    for _ in range(occurrence + 1):
        index = text.index(needle, index + 1)
    index += offset_in_needle
    before = text[:index]
    line = before.count("\n")
    col = len(before) - (before.rfind("\n") + 1)
    return {"line": line, "character": col}


DESCRIBE = """//// A deriver: derived functions describe the record.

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
"""

ACCOUNTS = """import app/describe

/// An account.
@derive(describe)
pub type Account { name: String, age: Int }

/// A guest account.
pub def account_guest() -> Account {
  Account(name: "guest", age: 0)
}

pub def older(0, account) { account }
pub def older(_, Account(name:, age:)) { Account(name:, age: age + 1) }
"""

BANK = """import app/accounts.{type Account, Account}

pub def open() -> Account {
  guest = Account.guest()
  accounts.older(1, guest)
}

pub def label(account: Account) -> String {
  Account(name:, age:) = account
  name <> " " <> int.to_string(age)
}
"""


def apply_edits(text, edits):
    """`text` after LSP text edits (positions are in UTF-16 = characters here)."""
    lines = text.split("\n")

    def offset(p):
        return sum(len(l) + 1 for l in lines[: p["line"]]) + p["character"]

    for e in sorted(edits, key=lambda e: offset(e["range"]["start"]), reverse=True):
        text = text[: offset(e["range"]["start"])] + e["newText"] + text[offset(e["range"]["end"]) :]
    return text


def make_project(root):
    subprocess.run(["bea", "new", "app"], cwd=root, check=True, capture_output=True)
    project = os.path.join(root, "app")
    os.makedirs(os.path.join(project, "src", "app"), exist_ok=True)
    with open(os.path.join(project, "src", "app", "maths.bea"), "w") as f:
        f.write(
            """/// Squares a number.
pub def square(x: Int) -> Int {
  x * x
}

pub type Shape {
  Circle(r: Float)
  Rect(w: Float, h: Float)
}

pub def area(Circle(r)) {
  3.14 *. r *. r
}

pub def area(Rect(w, h)) {
  w *. h
}

pub def pair() -> (Int, String) {
  (1, "one")
}
"""
        )
    with open(os.path.join(project, "src", "app", "helper.gleam"), "w") as f:
        f.write("pub fn twice(x: Int) -> Int {\n  x * 2\n}\n")
    # Not imported by app.bea: completions should offer it and add the import.
    with open(os.path.join(project, "src", "app", "words.bea"), "w") as f:
        f.write(
            """/// Shouts a word.
pub def shout(word: String, times count: Int) -> String {
  string.repeat(string.uppercase(word), count)
}
"""
        )
    # A function reached through its type: `Label.new(...)`.
    with open(os.path.join(project, "src", "app", "labels.bea"), "w") as f:
        f.write(
            """pub type Label {
  Label(text: String)
}

/// Makes a label.
pub def label_new(text: String) -> Label {
  Label(text)
}
"""
        )
    # A toy deriver, a record that derives with it, and a function with
    # several clauses: what only exists in Bea.
    with open(os.path.join(project, "src", "app", "describe.bea"), "w") as f:
        f.write(DESCRIBE)
    with open(os.path.join(project, "src", "app", "accounts.bea"), "w") as f:
        f.write(ACCOUNTS)
    with open(os.path.join(project, "src", "app", "bank.bea"), "w") as f:
        f.write(BANK)
    # FFI
    with open(os.path.join(project, "src", "app", "native.bea"), "w") as f:
        f.write(
            """@external(erlang, "app_native_ffi", "double")
pub def double(x: Int) -> Int
"""
        )
    with open(os.path.join(project, "src", "app_native_ffi.erl"), "w") as f:
        f.write(
            """-module(app_native_ffi).
-export([double/1]).

%% Doubles a number, natively.
-spec double(integer()) -> integer().
double(X) ->
    X * 2.
"""
        )
    # A module whose names start with `bea_`, like Bea packages (`bea_codecs`)
    # do: completion must offer them. Lowering `?` adds `bea_try_…` variables
    # to the generated Gleam, which completion must not offer.
    with open(os.path.join(project, "src", "bea_tools.bea"), "w") as f:
        f.write(
            """pub def bea_count(xs: List(Int)) -> Int {
  list.length(xs)
}

pub def parse_sum(a: String, b: String) -> Result(Int, Nil) {
  x = int.parse(a)?
  y = int.parse(b)?
  Ok(x + y)
}
"""
        )
    return project


def main():
    tmp = tempfile.mkdtemp(prefix="bea_lsp_test_")
    project = make_project(tmp)
    main_path = os.path.join(project, "src", "app.bea")
    text = """import app/helper
import app/maths.{Circle}
import gleam/io

pub def main() {
  n = maths.square(4)
  shape = Circle(2.0)
  io.println(int.to_string(n + helper.twice(1)))
  echo maths.area(shape)
}
"""
    with open(main_path, "w") as f:
        f.write(text)

    client = LspClient(["bea", "lsp"], cwd=project)
    result = client.initialize(uri(project))
    check("initialize advertises hover", result["capabilities"].get("hoverProvider") is True)

    doc = {"uri": uri(main_path), "languageId": "bea", "version": 1, "text": text}
    client.notify("textDocument/didOpen", {"textDocument": doc})

    # Hover over `square` in `maths.square(4)`
    pos = position_of(text, "maths.square", 7)
    hover = client.request("textDocument/hover", {"textDocument": {"uri": doc["uri"]}, "position": pos})
    contents = json.dumps(hover)
    check("hover shows the signature with parameter names", "maths.square(x: Int) -> Int" in contents, contents)
    check("hover includes doc comment from Bea", "Squares a number" in contents, contents)
    if hover and "range" in hover:
        r = hover["range"]
        check("hover range is in bea coordinates", r["start"]["line"] == pos["line"], json.dumps(r))

    # Tuple types are shown in Bea syntax
    pair_text = text.replace("n = maths.square(4)", "n = maths.square(4)\n  p = maths.pair()")
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": doc["uri"], "version": 100}, "contentChanges": [{"text": pair_text}]},
    )
    hover = client.request(
        "textDocument/hover",
        {"textDocument": {"uri": doc["uri"]}, "position": position_of(pair_text, "maths.pair", 7)},
    )
    contents = json.dumps(hover)
    check("hover shows tuples in Bea syntax", "(Int, String)" in contents and "#(" not in contents, contents)
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": doc["uri"], "version": 101}, "contentChanges": [{"text": text}]},
    )

    # Non-ASCII text: Content-Length counts bytes. The server used to crash
    # reading a message whose body had any (OTP 28 hands stdin's bytes back
    # as UTF-8 encoded latin1 characters, so the count overran).
    accented = text.replace(
        "pub def main() {",
        "// caf\u00e9 \u2026 \u2192 \U0001F41D\npub def main() {\n  label = \"na\u00efve \u2603\"",
    )
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": doc["uri"], "version": 102}, "contentChanges": [{"text": accented}]},
    )
    hover = client.request(
        "textDocument/hover",
        {"textDocument": {"uri": doc["uri"]}, "position": position_of(accented, "maths.square", 7)},
    )
    contents = json.dumps(hover)
    check("non-ASCII text in a message keeps the server running", "maths.square(x: Int) -> Int" in contents, contents)
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": doc["uri"], "version": 103}, "contentChanges": [{"text": text}]},
    )

    # Go to definition of `square` -> maths.bea
    definition = client.request("textDocument/definition", {"textDocument": {"uri": doc["uri"]}, "position": pos})
    d = json.dumps(definition)
    check("definition points into maths.bea", "maths.bea" in d, d)
    if isinstance(definition, dict) or (isinstance(definition, list) and definition):
        loc = definition if isinstance(definition, dict) else definition[0]
        target = loc.get("range") or loc.get("targetRange")
        check("definition range is line 1 of maths.bea", target["start"]["line"] == 1, json.dumps(loc))

    # Definition into the hand written Gleam module maps to src/, not .beabuild
    pos2 = position_of(text, "helper.twice", 7)
    definition = client.request("textDocument/definition", {"textDocument": {"uri": doc["uri"]}, "position": pos2})
    d = json.dumps(definition)
    check("definition into .gleam module maps to src/", "/src/app/helper.gleam" in d and ".beabuild" not in d, d)

    # `Label.new` is `labels.label_new`: hover and definition follow it.
    label_text = text.replace("import app/helper\n", "import app/helper\nimport app/labels.{type Label}\n").replace(
        "  n = maths.square(4)\n", "  n = maths.square(4)\n  l = Label.new(\"x\")\n"
    )
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": doc["uri"], "version": 50}, "contentChanges": [{"text": label_text}]},
    )
    lpos = position_of(label_text, "Label.new", 6)
    hover = client.request("textDocument/hover", {"textDocument": {"uri": doc["uri"]}, "position": lpos})
    contents = json.dumps(hover)
    check("hover on Type.function shows the function", "Makes a label" in contents and "labels.label_new(text: String) -> labels.Label" in contents, contents)
    definition = client.request("textDocument/definition", {"textDocument": {"uri": doc["uri"]}, "position": lpos})
    d = json.dumps(definition)
    check("definition of Type.function points into its module", "labels.bea" in d and ".beabuild" not in d, d)
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": doc["uri"], "version": 51}, "contentChanges": [{"text": text}]},
    )

    # A type error reported by Gleam, mapped onto the Bea source.
    broken = text.replace("n = maths.square(4)", 'n = maths.square("four")')
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": doc["uri"], "version": 2}, "contentChanges": [{"text": broken}]},
    )
    params, cursor = client.wait_for_notification(
        "textDocument/publishDiagnostics",
        lambda p: p["uri"] == doc["uri"]
        and any("Type mismatch" in x.get("message", "") for x in p["diagnostics"]),
        timeout=60,
    )
    diag = [x for x in params["diagnostics"] if "Type mismatch" in x.get("message", "")][0]
    expected = position_of(broken, '"four"')
    check(
        "gleam type error mapped to bea position",
        diag["range"]["start"] == expected,
        json.dumps(diag) + " expected " + json.dumps(expected),
    )

    # A Bea syntax error
    syntax = text.replace("n = maths.square(4)", "n = maths.square(4")
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": doc["uri"], "version": 3}, "contentChanges": [{"text": syntax}]},
    )
    params, cursor = client.wait_for_notification(
        "textDocument/publishDiagnostics",
        lambda p: p["uri"] == doc["uri"] and any(x.get("source") == "bea" for x in p["diagnostics"]),
        timeout=30,
        since=cursor,
    )
    check("bea syntax error is reported", params["diagnostics"][0]["source"] == "bea", json.dumps(params))

    # Completion right after `maths.` while the line doesn't parse yet.
    partial = text.replace("n = maths.square(4)", "n = maths.")
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": doc["uri"], "version": 4}, "contentChanges": [{"text": partial}]},
    )
    cpos = position_of(partial, "n = maths.", 10)
    items = client.request("textDocument/completion", {"textDocument": {"uri": doc["uri"]}, "position": cpos})
    items = items["items"] if isinstance(items, dict) else (items or [])
    labels = [i["label"] for i in items]
    check("completion after `maths.` offers square", any("square" in l for l in labels), json.dumps(labels[:20]))
    check("completion never offers the placeholder", not any("bea_lsp_hole" in l for l in labels))
    ranges_ok = all(
        i.get("textEdit") is None or i["textEdit"]["range"]["start"]["line"] == cpos["line"] for i in items
    )
    check("completion edit ranges are in bea coordinates", ranges_ok, json.dumps(items[:2]))

    # Completion of a partially typed local name
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": doc["uri"], "version": 5}, "contentChanges": [{"text": text}]},
    )
    cpos = position_of(text, "maths.area(shape)", len("maths.area(sha"))
    items = client.request("textDocument/completion", {"textDocument": {"uri": doc["uri"]}, "position": cpos})
    items = items["items"] if isinstance(items, dict) else (items or [])
    labels = [i["label"] for i in items]
    check("completion of local variable prefix", "shape" in labels, json.dumps(labels[:30]))

    # Names starting with `bea_` that the user wrote are offered; only names
    # that exist in the generated Gleam are hidden.
    def complete(source, needle, version):
        client.notify(
            "textDocument/didChange",
            {"textDocument": {"uri": doc["uri"], "version": version}, "contentChanges": [{"text": source}]},
        )
        p = position_of(source, needle, len(needle))
        res = client.request("textDocument/completion", {"textDocument": {"uri": doc["uri"]}, "position": p})
        res = res["items"] if isinstance(res, dict) else (res or [])
        return [i["label"] for i in res]

    labels = complete("import bea_t", "import bea_t", 50)
    check("import completion offers a bea_ module", "bea_tools" in labels, json.dumps(labels[:30]))
    source = "import bea_tools\n\npub def main() {\n  bea_tools.bea_c\n}\n"
    labels = complete(source, "bea_tools.bea_c", 51)
    check(
        "completion offers a bea_ function",
        any(l.endswith("bea_count") for l in labels),
        json.dumps(labels[:30]),
    )
    tools_path = os.path.join(project, "src", "bea_tools.bea")
    with open(tools_path) as f:
        tools_text = f.read()
    tools_doc = {"uri": uri(tools_path), "languageId": "bea", "version": 1, "text": tools_text}
    client.notify("textDocument/didOpen", {"textDocument": tools_doc})
    typed = tools_text.replace("  Ok(x + y)", "  Ok(x + bea)")
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": tools_doc["uri"], "version": 2}, "contentChanges": [{"text": typed}]},
    )
    res = client.request(
        "textDocument/completion",
        {"textDocument": {"uri": tools_doc["uri"]}, "position": position_of(typed, "Ok(x + bea", len("Ok(x + bea"))},
    )
    res = res["items"] if isinstance(res, dict) else (res or [])
    labels = [i["label"] for i in res]
    check(
        "completion hides variables only the generated Gleam has",
        not any(l.startswith(("bea_try_", "bea_ok_", "bea_error_", "bea_value_")) for l in labels),
        json.dumps(labels[:30]),
    )
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": tools_doc["uri"], "version": 3}, "contentChanges": [{"text": tools_text}]},
    )
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": doc["uri"], "version": 52}, "contentChanges": [{"text": text}]},
    )

    # References of `n`
    rpos = position_of(text, "n = maths")
    refs = client.request(
        "textDocument/references",
        {"textDocument": {"uri": doc["uri"]}, "position": rpos, "context": {"includeDeclaration": True}},
    )
    check("references of n found twice", refs is not None and len(refs) == 2, json.dumps(refs))

    # Rename `shape`
    rpos = position_of(text, "shape = ")
    prep = client.request("textDocument/prepareRename", {"textDocument": {"uri": doc["uri"]}, "position": rpos})
    check("prepareRename returns a range", prep is not None, json.dumps(prep))
    edit = client.request(
        "textDocument/rename",
        {"textDocument": {"uri": doc["uri"]}, "position": rpos, "newName": "thing"},
    )
    e = json.dumps(edit)
    check("rename edits target the bea file", "app.bea" in e and ".beabuild" not in e and e.count("thing") == 2, e)

    # Formatting (native)
    messy = text.replace("  n = maths.square(4)", "      n   =   maths.square( 4 )")
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": doc["uri"], "version": 6}, "contentChanges": [{"text": messy}]},
    )
    edits = client.request(
        "textDocument/formatting",
        {"textDocument": {"uri": doc["uri"]}, "options": {"tabSize": 2, "insertSpaces": True}},
    )
    grouped = text.replace(
        "import app/helper\nimport app/maths.{Circle}\nimport gleam/io\n",
        "import gleam/io\n\nimport app/helper\nimport app/maths.{Circle}\n",
    )
    check("formatting returns an edit", edits and edits[0]["newText"] == grouped, json.dumps(edits)[:300])

    # Formatting organises imports: grouped and sorted, unused ones removed,
    # an obvious missing one (`words.shout`, only app/words has it) added.
    messy_imports = text.replace(
        "import app/helper\nimport app/maths.{Circle}\nimport gleam/io\n",
        "import gleam/io\nimport app/maths.{Circle, Rect}\nimport gleam/json\nimport app/helper\n",
    ).replace("  shape = Circle(2.0)\n", "  shape = Circle(2.0)\n  _ = words.shout(\"a\", 2)\n")
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": doc["uri"], "version": 7}, "contentChanges": [{"text": messy_imports}]},
    )
    edits = client.request(
        "textDocument/formatting",
        {"textDocument": {"uri": doc["uri"]}, "options": {"tabSize": 2, "insertSpaces": True}},
    )
    organized = edits[0]["newText"] if edits else ""
    expected_head = "import gleam/io\n\nimport app/helper\nimport app/maths.{Circle}\nimport app/words\n\npub def main"
    check("formatting organises imports", organized.startswith(expected_head), organized[:300])

    # Document symbols (native)
    client.notify(
        "textDocument/didChange",
        {"textDocument": {"uri": doc["uri"], "version": 7}, "contentChanges": [{"text": text}]},
    )
    maths_text = open(os.path.join(project, "src", "app", "maths.bea")).read()
    maths_doc = {"uri": uri(os.path.join(project, "src", "app", "maths.bea")), "languageId": "bea", "version": 1, "text": maths_text}
    client.notify("textDocument/didOpen", {"textDocument": maths_doc})
    syms = client.request("textDocument/documentSymbol", {"textDocument": {"uri": maths_doc["uri"]}})
    names = [s["name"] for s in syms]
    check("document symbols", names == ["square", "Shape", "area", "pair"], json.dumps(names))

    # Hover inside a multi-clause function (parameters become arg_N in Gleam)
    hpos = position_of(maths_text, "w *. h", 0)
    hover = client.request("textDocument/hover", {"textDocument": {"uri": maths_doc["uri"]}, "position": hpos})
    check("hover inside clause body", "Float" in json.dumps(hover), json.dumps(hover))

    # --- Completion and signature help while typing ---------------------------------
    def edit(new_text, version):
        client.notify(
            "textDocument/didChange",
            {"textDocument": {"uri": doc["uri"], "version": version}, "contentChanges": [{"text": new_text}]},
        )

    def complete(new_text, needle, version, offset=None):
        edit(new_text, version)
        p = position_of(new_text, needle, len(needle) if offset is None else offset)
        res = client.request("textDocument/completion", {"textDocument": {"uri": doc["uri"]}, "position": p})
        return p, (res["items"] if isinstance(res, dict) else (res or []))

    def signature(new_text, needle, version):
        edit(new_text, version)
        p = position_of(new_text, needle, len(needle))
        return client.request("textDocument/signatureHelp", {"textDocument": {"uri": doc["uri"]}, "position": p})

    # Inside an unfinished call (nothing after the cursor closes it).
    typing = text.replace("n = maths.square(4)", "n = int.add(maths.")
    p, items = complete(typing, "int.add(maths.", 20)
    labels = [i["label"] for i in items]
    check("completion inside an unfinished call", any("square" in l for l in labels), json.dumps(labels[:20]))

    # Every edit range is on the cursor's line and ends at the cursor.
    p, items = complete(text, "maths.area(sha", 21)
    bad = [
        i for i in items
        if i.get("textEdit")
        and not (i["textEdit"]["range"]["start"]["line"] == p["line"] == i["textEdit"]["range"]["end"]["line"]
                 and i["textEdit"]["range"]["end"]["character"] == p["character"])
    ]
    check("completion ranges end at the cursor on its line", not bad, json.dumps(bad[:2]))

    # Values of a module that isn't imported, with the import added.
    unimported = text.replace("n = maths.square(4)", "n = sho")
    p, items = complete(unimported, "n = sho", 22)
    shout = [i for i in items if i["label"] == "shout"]
    check("completion offers functions of modules that aren't imported", bool(shout), json.dumps([i["label"] for i in items][:30]))
    if shout:
        item = shout[0]
        check("unimported completion inserts the qualified name", item["textEdit"]["newText"].startswith("words.shout"), json.dumps(item))
        edits = json.dumps(item.get("additionalTextEdits"))
        check("unimported completion adds the import", "import app/words" in edits, edits)
        check("unimported completion has docs", "Shouts a word" in json.dumps(item.get("documentation")), json.dumps(item))

    # Nothing to complete in comments.
    commented = text.replace("n = maths.square(4)", "// maths.\n  n = maths.square(4)")
    p, items = complete(commented, "// maths.", 23)
    check("no completion in comments", items == [], json.dumps(items[:3]))

    # Signature help with parameter names, while the call is unfinished.
    sig = signature(text.replace("n = maths.square(4)", "n = maths.square("), "maths.square(", 24)
    label = sig and sig["signatures"][0]["label"]
    check("signature help in an unfinished call", label == "maths.square(x: Int) -> Int", json.dumps(sig))

    # The argument being typed is tracked, labels included.
    two = text.replace("n = maths.square(4)", 'n = words.shout("a", ').replace("import app/maths.{Circle}", "import app/maths.{Circle}\nimport app/words")
    sig = signature(two, 'words.shout("a", ', 25)
    check("signature help tracks the second argument", sig and sig["activeParameter"] == 1, json.dumps(sig))
    if sig:
        s0 = sig["signatures"][0]
        names = [s0["label"][a:b] for a, b in (x["label"] for x in s0["parameters"])]
        check("signature help shows names and labels", names == ["word: String", "times count: Int"], json.dumps(names))
    sig = signature(text.replace("n = maths.square(4)", 'n = words.shout(times: ').replace("import app/maths.{Circle}", "import app/maths.{Circle}\nimport app/words"), "words.shout(times: ", 26)
    check("signature help follows a labelled argument", sig and sig["activeParameter"] == 1, json.dumps(sig))
    sig = signature(text.replace("n = maths.square(4)", 'n = maths.square(maths.squ'), "maths.square(maths.squ", 27)
    check("signature help while typing an argument", sig and sig["activeParameter"] == 0, json.dumps(sig))
    # A dependency function, with its parameter names from the package source.
    sig = signature(text.replace("n = maths.square(4)", 'n = string.pad_start("a", '), 'string.pad_start("a", ', 28)
    check("signature help for a dependency has parameter names", sig and "desired_length" in sig["signatures"][0]["label"], json.dumps(sig))
    # A function reached through its type.
    sig = signature(
        text.replace("n = maths.square(4)", 'n = Label.new(').replace("import app/helper\n", "import app/helper\nimport app/labels.{type Label}\n"),
        "Label.new(",
        28,
    )
    check("signature help for Type.function", sig and sig["signatures"][0]["label"] == "labels.label_new(text: String) -> labels.Label", json.dumps(sig))
    # Locals and functions inside control flow. Bea lowers these to Gleam
    # code of a different shape (`bool.guard`, `use ... <- result.try`, case
    # on booleans), which used to send the cursor to the wrong Gleam token.
    flow_cases = [
        ("else branch", "  if n > 1 {\n    1\n  } else {\n    sha@@\n  }\n"),
        ("return inside if", "  if n > 1 {\n    return sha@@\n  }\n  0\n"),
        ("after an early return", "  if n > 1 {\n    return 0\n  }\n  sha@@\n"),
        ("after `?`", "  m = int.parse(\"1\")?\n  m + sha@@\n"),
        ("case clause body", "  case n {\n    0 -> sha@@\n    _ -> 1\n  }\n"),
        ("cond clause body", "  cond {\n    n > 1 -> sha@@\n    _ -> 1\n  }\n"),
        ("end of a use body", "  use x <- list.each([1])\n  x + sha@@\n"),
        ("map literal on its own line", "  %{\"k\": sha@@}\n"),
        # Code being typed: the keywords around the cursor are unfinished,
        # not only the brackets.
        ("case subject before its body", "  case sha@@\n"),
        ("case subject before more code", "  case @@\n  io.println(\"x\")\n"),
        ("second case subject", "  case n, sha@@\n"),
        ("case in a clause body", "  case n {\n    0 -> case sha@@\n  }\n"),
        ("clause guard before its arrow", "  case n {\n    x if sha@@\n  }\n"),
        ("cond condition before its arrow", "  cond {\n    n > sha@@ ->\n  }\n"),
        ("if condition before its block", "  if sha@@\n"),
        ("else if condition", "  if n > 1 {\n    1\n  } else if sha@@\n"),
    ]
    version = 40
    for name, body in flow_cases:
        flow = text.replace("  echo maths.area(shape)\n", body.replace("@@", ""))
        cursor = text.replace("  echo maths.area(shape)\n", body).index("@@")
        edit(flow, version)
        before = flow[:cursor]
        p = {"line": before.count("\n"), "character": len(before) - (before.rfind("\n") + 1)}
        res = client.request("textDocument/completion", {"textDocument": {"uri": doc["uri"]}, "position": p})
        items = res["items"] if isinstance(res, dict) else (res or [])
        labels = [i["label"] for i in items]
        check(f"completion {name}: locals and functions", "shape" in labels and "n" in labels and "main" in labels, json.dumps(labels[:15]))
        version += 1

    # `case` patterns: `gleam lsp` only completes expressions, so Bea asks
    # about the name as an expression and keeps the constructors.
    pattern_cases = [
        ("pattern", "  case shape {\n    Ci@@\n  }\n"),
        ("pattern on an empty line", "  case shape {\n    @@\n  }\n"),
        ("constructor argument", "  case shape {\n    Circle(@@)\n  }\n"),
        ("second subject's pattern", "  case shape, n {\n    Circle(_), 1 -> 0\n    Ci@@\n  }\n"),
        ("pattern alternative", "  case shape {\n    Circle(_) | @@\n  }\n"),
    ]
    for name, body in pattern_cases:
        flow = text.replace("  echo maths.area(shape)\n", body.replace("@@", ""))
        cursor = text.replace("  echo maths.area(shape)\n", body).index("@@")
        edit(flow, version)
        before = flow[:cursor]
        p = {"line": before.count("\n"), "character": len(before) - (before.rfind("\n") + 1)}
        res = client.request("textDocument/completion", {"textDocument": {"uri": doc["uri"]}, "position": p})
        items = res["items"] if isinstance(res, dict) else (res or [])
        labels = [i["label"] for i in items]
        check(
            f"completion in a {name}: constructors only",
            "Circle" in labels and "maths.Rect" in labels and "True" in labels and "shape" not in labels and "main" not in labels,
            json.dumps(labels[:15]),
        )
        version += 1
    edit(text, version)

    # --- What only exists in Bea: records, @derive, Type.function, clauses ---------
    accounts_path = os.path.join(project, "src", "app", "accounts.bea")
    bank_path = os.path.join(project, "src", "app", "bank.bea")
    sources = {uri(accounts_path): ACCOUNTS, uri(bank_path): BANK}
    for u, t in sources.items():
        client.notify("textDocument/didOpen", {"textDocument": {"uri": u, "languageId": "bea", "version": 1, "text": t}})
    bank = uri(bank_path)
    accounts = uri(accounts_path)
    # Up to date before asking about positions.
    client.request("textDocument/hover", {"textDocument": {"uri": bank}, "position": position_of(BANK, "open()", 1)})
    bank_version = [1]

    def edit_bank(new_text):
        bank_version[0] += 1
        client.notify(
            "textDocument/didChange",
            {"textDocument": {"uri": bank, "version": bank_version[0]}, "contentChanges": [{"text": new_text}]},
        )

    def complete_bank(new_text, needle, offset_in_needle):
        edit_bank(new_text)
        res = client.request(
            "textDocument/completion",
            {"textDocument": {"uri": bank}, "position": position_of(new_text, needle, offset_in_needle)},
        )
        return res["items"] if isinstance(res, dict) else (res or [])

    # The functions of a type: derived and written by hand, by the name they
    # have through the type.
    typed = BANK.replace("guest = Account.guest()", "guest = Account.")
    items = complete_bank(typed, "guest = Account.", len("guest = Account."))
    labels = sorted(i["label"] for i in items)
    check("completion after `Type.` offers the type's functions", labels == ["describe", "guest"], json.dumps(labels))
    guest = [i for i in items if i["label"] == "guest"]
    if guest:
        e = guest[0]["textEdit"]
        check(
            "completion after `Type.` writes the name after the dot, as a call",
            e["newText"] == "guest()" and e["range"]["start"] == position_of(typed, "guest = Account.", len("guest = Account.")),
            json.dumps(guest[0]),
        )
        check("completion after `Type.` has the doc comment", "A guest account" in json.dumps(guest[0]), json.dumps(guest[0]))
    typed = BANK.replace("guest = Account.guest()", "guest = accounts.Account.gu")
    items = complete_bank(typed, "accounts.Account.gu", len("accounts.Account.gu"))
    check("completion after `module.Type.`", sorted(i["label"] for i in items) == ["describe", "guest"], json.dumps(items)[:300])

    # Attributes, and derivers (with their import when it is missing).
    typed = BANK.replace("pub def open", "@\npub type Vault { owner: String }\n\npub def open")
    items = complete_bank(typed, "@\npub type Vault", 1)
    labels = [i["label"] for i in items]
    check("completion after `@` offers the attributes", labels[:2] == ["derive", "external"] and "target" in labels, json.dumps(labels))
    typed = typed.replace("@\npub type Vault", "@derive(\npub type Vault")
    items = complete_bank(typed, "@derive(", len("@derive("))
    labels = [i["label"] for i in items]
    check("completion in `@derive(` offers derivers only", labels == ["describe"], json.dumps(labels))
    if items:
        extra = json.dumps(items[0].get("additionalTextEdits"))
        check("completion in `@derive(` adds the deriver's import", "import app/describe" in extra, extra)
    typed = typed.replace("@derive(\npub type Vault", "@external(\npub type Vault")
    items = complete_bank(typed, "@external(", len("@external("))
    check("completion in `@external(` offers the targets", [i["label"] for i in items] == ["erlang", "javascript"], json.dumps(items)[:300])

    # Keywords: statements in a function, definitions at the top level.
    typed = BANK.replace("  accounts.older(1, guest)\n", "  ret\n  accounts.older(1, guest)\n")
    items = complete_bank(typed, "  ret\n", len("  ret"))
    labels = [i["label"] for i in items]
    check("completion offers keywords in a function", "return" in labels and "guest" in labels and "def" not in labels, json.dumps(labels[:20]))
    typed = BANK.replace("pub def label", "pu\n\npub def label")
    items = complete_bank(typed, "pu\n", 2)
    check("completion offers keywords at the top level", [i["label"] for i in items] == ["pub"], json.dumps(items)[:300])
    edit_bank(BANK)

    def rename(u, needle, offset_in_needle, new_name, occurrence=0):
        """The sources after renaming what is at `needle`: {uri: text}."""
        at = position_of(sources[u], needle, offset_in_needle, occurrence)
        prepared = client.request("textDocument/prepareRename", {"textDocument": {"uri": u}, "position": at})
        result = client.request(
            "textDocument/rename", {"textDocument": {"uri": u}, "position": at, "newName": new_name}
        )
        changes = (result or {}).get("changes") or {
            c["textDocument"]["uri"]: c["edits"] for c in (result or {}).get("documentChanges", [])
        }
        after = dict(sources)
        for changed, edits in changes.items():
            after[changed] = apply_edits(sources.get(changed, ""), edits)
        return prepared, after

    # A function with several clauses, renamed from its second clause.
    prepared, after = rename(accounts, "pub def older(_", len("pub def ol"), "senior")
    second = position_of(ACCOUNTS, "pub def older(_", len("pub def "))
    check("prepareRename on a later clause is the name under the cursor", prepared and (prepared.get("range") or prepared).get("start") == second, json.dumps(prepared))
    check(
        "rename renames every clause of a function",
        "pub def senior(0, account)" in after[accounts] and "pub def senior(_, Account" in after[accounts] and "older" not in after[accounts],
        after[accounts],
    )
    check("rename of a function reaches other modules", "accounts.senior(1, guest)" in after[bank], after[bank])

    # References and highlights name every clause too.
    refs = client.request(
        "textDocument/references",
        {"textDocument": {"uri": bank}, "position": position_of(BANK, "accounts.older", len("accounts.ol")), "context": {"includeDeclaration": True}},
    )
    lines = sorted((r["uri"] == accounts, r["range"]["start"]["line"]) for r in refs or [])
    check("references list every clause of a function", lines == [(False, 4), (True, 11), (True, 12)], json.dumps(refs))

    # Label shorthand: `Account(name:, age:)` is `name: name` in Gleam.
    _, after = rename(bank, "name <> ", 1, "who")
    check(
        "renaming a variable keeps the label of a shorthand",
        "Account(name: who, age:) = account" in after[bank] and 'who <> " "' in after[bank],
        after[bank],
    )

    # A record's field, from its declaration. Nothing `@derive` wrote is edited.
    _, after = rename(accounts, "age: Int", 1, "years")
    check(
        "renaming a field edits its declaration, not the attribute",
        "@derive(describe)\npub type Account { name: String, years: Int }" in after[accounts],
        after[accounts],
    )
    check(
        "renaming a field keeps the variables of label shorthands",
        "Account(name:, years: age)) { Account(name:, years: age + 1) }" in after[accounts]
        and "Account(name:, years: age) = account" in after[bank]
        and 'Account(name: "guest", years: 0)' in after[accounts],
        after[accounts] + after[bank],
    )

    # A function reached through its type: `Account.guest` is `account_guest`.
    prepared, after = rename(bank, "Account.guest()", len("Account.gu"), "anonymous")
    check(
        "renaming through a type renames the function",
        "pub def account_anonymous() -> Account" in after[accounts] and "guest = Account.anonymous()" in after[bank],
        after[accounts] + after[bank],
    )
    _, after = rename(accounts, "account_guest", 3, "account_visitor")
    check("renaming a type's function renames it where it is reached through the type", "guest = Account.visitor()" in after[bank], after[bank])

    # A record: the type, its constructor, and its functions, everywhere.
    _, after = rename(accounts, "pub type Account", len("pub type Acc"), "Customer")
    check(
        "renaming a record renames its type, constructor and functions",
        "@derive(describe)\npub type Customer { name: String, age: Int }" in after[accounts]
        and "pub def customer_guest() -> Customer {\n  Customer(name:" in after[accounts]
        and "Account" not in after[accounts],
        after[accounts],
    )
    check(
        "renaming a record reaches other modules",
        "import app/accounts.{type Customer, Customer}" in after[bank]
        and "guest = Customer.guest()" in after[bank]
        and "Customer(name:, age:) = account" in after[bank]
        and "Account" not in after[bank],
        after[bank],
    )

    # Hover and go to definition on a deriver.
    at_deriver = position_of(ACCOUNTS, "@derive(describe)", len("@derive(des"))
    hover = client.request("textDocument/hover", {"textDocument": {"uri": accounts}, "position": at_deriver})
    h = json.dumps(hover)
    check("hover on a deriver says what it defines", "account_describe" in h and "Account.describe" in h and "app/describe" in h, h)
    definition = client.request("textDocument/definition", {"textDocument": {"uri": accounts}, "position": at_deriver})
    check("definition of a deriver opens its module", "src/app/describe.bea" in json.dumps(definition), json.dumps(definition))

    # A record's fields are its document symbols.
    symbols = client.request("textDocument/documentSymbol", {"textDocument": {"uri": accounts}})
    account = [x for x in symbols if x["name"] == "Account"]
    fields = [(c["name"], c["detail"]) for c in account[0]["children"]] if account else []
    check("document symbols of a record are its fields", fields == [("name", "String"), ("age", "Int")], json.dumps(symbols)[:400])

    # --- FFI ------------------------------------------------------------------------
    native_path = os.path.join(project, "src", "app", "native.bea")
    native_text = open(native_path).read()
    native_doc = {"uri": uri(native_path), "languageId": "bea", "version": 1, "text": native_text}
    client.notify("textDocument/didOpen", {"textDocument": native_doc})
    at_external = position_of(native_text, '"double"', 2)
    definition = client.request("textDocument/definition", {"textDocument": {"uri": native_doc["uri"]}, "position": at_external})
    d = json.dumps(definition)
    check("definition of an @external goes to the Erlang function", "app_native_ffi.erl" in d and '"line": 5' in d, d)
    hover = client.request("textDocument/hover", {"textDocument": {"uri": native_doc["uri"]}, "position": at_external})
    h = json.dumps(hover)
    check("hover on an @external shows the Erlang source", "Doubles a number" in h and "X * 2" in h, h)

    client.shutdown()
    stderr = "".join(client.stderr_lines)
    if FAILURES:
        print("\nserver stderr:\n" + stderr[-3000:])
        print(f"\n{len(FAILURES)} check(s) failed")
        sys.exit(1)
    print("\nAll LSP checks passed")
    shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    main()
