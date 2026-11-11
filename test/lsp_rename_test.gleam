//// Renaming through the language server: Gleam's edits to the generated
//// code, as edits to the Bea code (`bea/lsp/rename`).

import bea/codegen
import bea/compiler
import bea/lsp/assist
import bea/lsp/rename.{Edit}
import bea/parser
import bea/sourcemap.{type SourceMap}
import bea/span.{type Span, Span}
import gleam/list
import gleam/option.{None, Some}
import gleam/string

fn map(source: String) -> SourceMap {
  let assert Ok(compiled) = compiler.compile(source, codegen.empty_context())
  sourcemap.new(compiled.mappings, source, compiled.gleam)
}

/// Where the name that starts `part` is, in the first `context` of `text`.
fn at(text: String, context: String, part: String) -> Span {
  let assert Ok(#(before, _)) = string.split_once(text, context)
  let assert Ok(#(inside, _)) = string.split_once(context, part)
  let start = string.byte_size(before) + string.byte_size(inside)
  let name =
    string.to_graphemes(part)
    |> list.take_while(fn(c) {
      string.contains(
        "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789_",
        c,
      )
    })
  Span(start, start + list.length(name))
}

/// Gleam renames the `part` of `context` (in the generated code) to `new`:
/// the Bea source after the edits that become of it.
fn renamed(
  source: String,
  context: String,
  part: String,
  new: String,
) -> String {
  let map = map(source)
  rename.to_bea(
    map,
    parser.parse_module(source).module,
    assist.imports(source),
    at(map.gleam_source, context, part),
    new,
  )
  |> apply(source, _)
}

fn apply(source: String, edits: List(rename.Edit)) -> String {
  rename.merge(edits)
  |> list.reverse
  |> list.fold(source, fn(text, edit) {
    let Edit(Span(start, end), new) = edit
    string.slice(text, 0, start) <> new <> string.drop_start(text, end)
  })
}

const shapes = "pub type Point { x: Int, y: Int }

def area(0, _) { 0 }
def area(_, 0) { 0 }
def area(w, h) { w * h }

pub def make(x: Int) -> Point {
  y = area(x, 2)
  Point(x:, y:)
}

pub def sum(p: Point) -> Int {
  Point(x:, y:) = p
  x + y
}
"

/// One function in Gleam, a `def` per clause in Bea: all of them carry the
/// name. (Only the first was renamed, which left two functions.)
pub fn every_clause_is_renamed_test() {
  let out = renamed(shapes, "fn area(", "area", "surface")
  assert string.contains(
    out,
    "def surface(0, _) { 0 }\ndef surface(_, 0) { 0 }\ndef surface(w, h) { w * h }",
  )
  // The call is another of Gleam's edits.
  assert renamed(shapes, "area(x, 2)", "area", "surface")
    |> string.contains("y = surface(x, 2)")
}

/// Requests on the name of a later clause are about the function, which
/// Gleam only knows where its first clause is.
pub fn later_clauses_are_aimed_at_the_first_test() {
  let module = parser.parse_module(shapes).module
  let first = at(shapes, "def area(0, _)", "area")
  let third = at(shapes, "def area(w, h)", "area")
  assert rename.target(module, third.start + 2) == first.start + 2
  assert rename.target(module, third.end) == first.end
  assert rename.target(module, first.start) == first.start
  // Anything else stays where it is.
  let call = at(shapes, "area(x, 2)", "area")
  assert rename.target(module, call.start) == call.start
}

/// `Point(x:, y:)` is `Point(x: x, y: y)` in Gleam. Renaming the variable
/// keeps the label, renaming the field keeps the variable. (Both used to
/// drop the `:`, making the argument positional.)
pub fn label_shorthand_is_written_out_test() {
  // The variable, where it is the constructor's argument.
  assert renamed(shapes, "Point(x: x, y: y)\n}", "x, y: y", "left")
    == string.replace(shapes, "Point(x:, y:)\n}", "Point(x: left, y:)\n}")
  // The label.
  assert renamed(shapes, "Point(x: x, y: y)\n}", "x: x", "left")
    == string.replace(shapes, "Point(x:, y:)\n}", "Point(left: x, y:)\n}")
  // A variable bound by a pattern.
  assert renamed(shapes, "Point(x: x, y: y) = p", "y) = p", "top")
    |> string.contains("Point(x:, y: top) = p")
}

/// A record's field is renamed where it is declared, type untouched. (The
/// edit used to replace `x: Int` whole.)
pub fn record_field_is_renamed_in_its_declaration_test() {
  assert renamed(shapes, "Point(x: Int, y: Int)", "x", "left")
    |> string.contains("pub type Point { left: Int, y: Int }")
}

const users = "import my_json/decoder

@derive(decoder)
pub type User { name: String, age: Int }

pub def user_guest() -> User {
  User(name: \"guest\", age: 0)
}

pub def main() {
  guest = User.guest()
  guest.name
}
"

/// What `@derive` writes is never edited: its tokens map onto the field
/// they are about, or onto the attribute, which a rename used to overwrite
/// (`@derive(label)` after renaming the field `name`).
pub fn derived_code_is_never_edited_test() {
  let map = map(users)
  let field = at(users, "{ name: String", "name")
  let edits = fn(context, part) {
    rename.to_bea(
      map,
      parser.parse_module(users).module,
      assist.imports(users),
      at(map.gleam_source, context, part),
      "label",
    )
  }
  // Wherever the derived function names the field, the edit is the field's
  // own, in the type: never one to the attribute.
  [
    #("value.name", "name"),
    #("use name <- decoder.field", "name"),
    #("\"name\",", "name"),
    #("decoder.done(User(name: name", "name: name"),
    #("User(name: name, age: age)", "name, age"),
  ]
  |> list.each(fn(token) {
    let found = edits(token.0, token.1)
    assert found == [] || found == [Edit(field, "label")]
  })
  assert edits("value.name", "name") == [Edit(field, "label")]
  assert edits("decoder.record(\"User\")", "decoder.record") == []
  assert edits("pub fn user_decoder", "user_decoder") == []
}

/// `User.guest` is `user_guest`: with a name that still belongs to the
/// type, the part after the type changes. (`User.user_anonymous()` before.)
pub fn function_reached_through_its_type_test() {
  assert renamed(
      users,
      "user_guest()\n  guest.name",
      "user_guest",
      "user_anonymous",
    )
    |> string.contains("guest = User.anonymous()")
  // A name that isn't the type's any more is called as it is.
  assert renamed(
      users,
      "user_guest()\n  guest.name",
      "user_guest",
      "make_guest",
    )
    |> string.contains("guest = make_guest()")
}

/// A new name typed on `User.guest` names the part after the type.
pub fn new_name_typed_through_a_type_test() {
  let imports = assist.imports(users)
  let on_guest = at(users, "User.guest()", "guest").start + 1
  assert rename.new_name(imports, users, on_guest, "anonymous")
    == "user_anonymous"
  assert rename.new_name(imports, users, on_guest, "user_anonymous")
    == "user_anonymous"
  let on_function = at(users, "def user_guest", "user_guest").start
  assert rename.new_name(imports, users, on_function, "user_anonymous")
    == "user_anonymous"
}

const app = "import app/users.{type User, User}
import app/other

pub def main() {
  guest = User.guest()
  decoder = users.User.decoder()
  copy = User(guest | name: \"copy\")
  other.User(1)
  users.user_guest()
}
"

/// A record is a type and a constructor of the same name: both are renamed,
/// with the functions reached through the type, in every module. Derived
/// functions follow by themselves; `user_guest`, written by hand and used
/// as `User.guest`, becomes `member_guest`.
pub fn renaming_a_record_test() {
  let map = map(users)
  let module = parser.parse_module(users).module
  let assert Some(renamed) =
    rename.renamed_type(
      map,
      module,
      "app/users",
      at(map.gleam_source, "pub type User {", "User"),
      "Member",
    )
  assert renamed == rename.Renamed("app/users", "User", "Member", True)
  let functions =
    rename.type_functions(renamed, module, [
      #("app/users", users),
      #("app", app),
    ])
  assert functions == ["user_guest"]

  let home =
    apply(users, rename.type_edits(renamed, functions, "app/users", users))
  assert string.contains(home, "pub type Member { name: String, age: Int }")
  assert string.contains(home, "pub def member_guest() -> Member {")
  assert string.contains(home, "Member(name: \"guest\", age: 0)")
  assert string.contains(home, "guest = Member.guest()")
  // The deriver is not the type.
  assert string.contains(home, "@derive(decoder)")

  let elsewhere = apply(app, rename.type_edits(renamed, functions, "app", app))
  assert elsewhere == "import app/users.{type Member, Member}
import app/other

pub def main() {
  guest = Member.guest()
  decoder = users.Member.decoder()
  copy = Member(guest | name: \"copy\")
  other.User(1)
  users.member_guest()
}
"
}

/// The constructor of a record is the type's name in Bea: renaming it (from
/// `User(...)`) is renaming the record.
pub fn renaming_a_record_from_its_constructor_test() {
  let map = map(users)
  let assert Some(renamed) =
    rename.renamed_type(
      map,
      parser.parse_module(users).module,
      "app/users",
      at(map.gleam_source, "  User(name: String", "User"),
      "Member",
    )
  assert renamed.record
}

/// Functions named like a type's by chance, and never used through it, are
/// not its functions.
pub fn unrelated_functions_keep_their_name_test() {
  let source =
    "pub type User { name: String }

pub def user_agent() -> String {
  \"bea\"
}

pub def main() {
  user_agent()
}
"
  let renamed = rename.Renamed("app/users", "User", "Member", True)
  let module = parser.parse_module(source).module
  assert rename.type_functions(renamed, module, [#("app/users", source)]) == []
  assert apply(source, rename.type_edits(renamed, [], "app/users", source))
    |> string.contains("pub def user_agent()")
}

/// A type with constructors of other names: only its functions' sites
/// change with it (Gleam renames the type itself).
pub fn renaming_a_union_test() {
  let source =
    "pub type Role {
  Admin
  Member
}

pub def role_label(Admin) { \"admin\" }
pub def role_label(Member) { \"member\" }

pub def main(role: Role) {
  Role.label(role)
}
"
  let map = map(source)
  let module = parser.parse_module(source).module
  let assert Some(renamed) =
    rename.renamed_type(
      map,
      module,
      "app/roles",
      at(map.gleam_source, "pub type Role {", "Role"),
      "Rank",
    )
  assert !renamed.record
  let functions =
    rename.type_functions(renamed, module, [#("app/roles", source)])
  assert functions == ["role_label"]
  let out =
    apply(source, rename.type_edits(renamed, functions, "app/roles", source))
  assert string.contains(out, "Rank.label(role)")
  assert string.contains(
    out,
    "pub def rank_label(Admin) { \"admin\" }\npub def rank_label(Member) { \"member\" }",
  )
  // The type's own mentions are Gleam's edits.
  assert string.contains(out, "pub type Role {")
  assert string.contains(out, "role: Role")
}

pub fn not_a_type_test() {
  let map = map(shapes)
  assert rename.renamed_type(
      map,
      parser.parse_module(shapes).module,
      "shapes",
      at(map.gleam_source, "fn area(", "area"),
      "surface",
    )
    == None
}
