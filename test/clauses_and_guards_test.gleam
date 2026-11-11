//// `return` as a clause body, `?`/`return`/guards in `fn { ... }` clauses,
//// clauses that aren't next to each other, and guards with nothing after
//// them.

import bea/codegen
import bea/compiler
import bea/formatter
import bea/parser
import gleam/list
import gleam/string

fn gleam(source: String) -> String {
  let assert Ok(compiled) = compiler.compile(source, codegen.empty_context())
  compiled.gleam
}

fn errors(source: String) -> List(#(String, String)) {
  let assert Error(diags) = compiler.compile(source, codegen.empty_context())
  list.map(diags, fn(d) { #(d.title, d.label) })
}

fn titles(source: String) -> List(String) {
  errors(source) |> list.map(fn(e) { e.0 })
}

// --- `pattern -> return value` ------------------------------------------------

/// A clause body can be a `return`, without the braces a statement needs
/// elsewhere: it is exactly `-> { return x }`.
pub fn return_as_a_case_clause_body_test() {
  let short =
    "pub def kind(n: Int) -> String {
  label = case n {
    0 -> return \"zero\"
    _ if n < 0 -> return \"negative\"
    _ -> \"some\"
  }
  label <> \"!\"
}
"
  let long =
    short
    |> string.replace(
      "-> return \"zero\"",
      "-> {\n      return \"zero\"\n    }",
    )
    |> string.replace(
      "-> return \"negative\"",
      "-> {\n      return \"negative\"\n    }",
    )
  assert without_generated_names(gleam(short))
    == without_generated_names(gleam(long))
  assert string.contains(gleam(short), "0 -> \"zero\"")
}

/// Generated variables are numbered by where they come from in the source,
/// which the two spellings above don't share.
fn without_generated_names(code: String) -> String {
  string.to_graphemes(code)
  |> list.filter(fn(c) { !string.contains("0123456789", c) })
  |> string.concat
}

pub fn return_as_a_cond_clause_body_test() {
  let out =
    gleam(
      "pub def size(n: Int) -> Result(String, String) {
  size = cond {
    n > 100 -> return Error(\"too big\")
    n > 10 -> \"large\"
    _ -> \"small\"
  }
  Ok(size)
}
",
    )
  assert string.contains(out, "Error(\"too big\")")
  assert string.contains(out, "Ok(size)")
}

/// A bare `return` is `return Nil`, also right before the next clause.
pub fn bare_return_as_a_clause_body_test() {
  let out =
    gleam(
      "pub def log(n: Int) -> Nil {
  case n {
    0 -> return
    _ -> io.println(\"n\")
  }
}
",
    )
  assert string.contains(out, "0 -> Nil")
}

/// The formatter keeps the form that was written: no braces are added
/// around a `return`, and none are removed.
pub fn formatter_keeps_return_clause_bodies_test() {
  let source =
    "pub def kind(n: Int) -> String {
  case n {
    0 -> return \"zero\"
    1 -> {
      return \"one\"
    }
    _ -> \"some\"
  }
}
"
  assert formatter.format(source) == Ok(source)
}

/// Anywhere else a `return` is still a statement.
pub fn return_is_not_an_expression_test() {
  let result = parser.parse_module("def f(n) {\n  x = 1 + return 2\n  x\n}")
  let assert [error] = result.errors
  assert error.title == "Unexpected `return`"
}

// --- `fn { pattern -> body }` ---------------------------------------------------

/// The clauses of `fn { ... }` are the body of an anonymous function: `?`,
/// `return` and guards leave that function, as in `fn(x) { case x { ... } }`.
/// (They were reported as "Unsupported `?`" / "Unsupported return".)
pub fn try_return_and_guards_in_fn_clauses_test() {
  let out =
    gleam(
      "pub def parse_all(xs: List(String)) -> Result(List(Int), Nil) {
  list.try_map(xs, fn {
    \"\" -> return Ok(0)
    \"x\" <> rest -> {
      n = int.parse(rest)?
      Ok(n * 10)
    }
    s -> {
      n = int.parse(s)? else _ -> Error(Nil)
      n >= 0 else Error(Nil)
      Ok(n)
    }
  })
}
",
    )
  assert string.contains(out, "\"\" -> Ok(0)")
  assert string.contains(out, "result.try(int.parse(rest))")
  assert string.contains(out, "False -> Error(Nil)")
}

// --- Clauses apart ----------------------------------------------------------------

/// A clause after another definition would be a second function of that
/// name. Gleam says "Duplicate definition"; Bea says what is meant.
pub fn clauses_must_be_consecutive_test() {
  let source =
    "pub type Shape {
  Circle(r: Float)
  Rect(w: Float, h: Float)
}

def area(Circle(r)) { r }
def other() { 1 }
def area(Rect(w, h)) { w *. h }
"
  let assert [error] = parser.parse_module(source).errors
  assert error.title == "Clauses apart"
  assert string.contains(error.label, "`area` is already defined further up")
  // It is reported on the name of the stray clause.
  assert string.slice(source, error.span.start, 4) == "area"
  assert error.span.start > 80
}

pub fn consecutive_clauses_are_one_function_test() {
  let source =
    "def area(0, _) { 0 }
def area(_, 0) { 0 }
def area(w, h) { w * h }

def other() { 1 }
"
  assert parser.parse_module(source).errors == []
}

/// One definition per target is Gleam's business.
pub fn a_function_per_target_is_not_clauses_apart_test() {
  let source =
    "@target(erlang)
def now() { 1 }

def other() { 1 }

@target(javascript)
def now() { 2 }
"
  assert parser.parse_module(source).errors == []
}

// --- Guards with nothing after them ------------------------------------------------

/// A guard takes the rest of its block. As the last statement of a function
/// that returns a value, it leaves the function without one; that used to
/// come out as three type errors from Gleam about `Nil` and `case` branches.
pub fn guard_at_the_end_of_a_function_test() {
  let source =
    "def positive(xs: List(Int)) -> Result(Int, String) {
  [x, ..] = xs else Error(\"empty\")
  x > 0 else Error(\"not positive\")
}
"
  let assert [#(title, label)] = errors(source)
  assert title == "Guard without a continuation"
  assert string.contains(label, "nothing follows this guard")
}

pub fn guard_at_the_end_of_a_branch_test() {
  let source =
    "def check(n: Int) -> Result(Int, String) {
  case n {
    0 -> Ok(0)
    _ -> {
      n > 0 else Error(\"negative\")
    }
  }
}
"
  assert titles(source) == ["Guard without a continuation"]
}

/// With the value for when it passes, the same guards are fine.
pub fn guards_followed_by_a_value_test() {
  let out =
    gleam(
      "def positive(xs: List(Int)) -> Result(Int, String) {
  [x, ..] = xs else Error(\"empty\")
  x > 0 else Error(\"not positive\")
  Ok(x)
}
",
    )
  assert string.contains(out, "True -> Ok(x)")
}

/// A function that returns `Nil`, or says nothing about what it returns,
/// may end with a guard: there, the guard is all the function does.
pub fn guard_at_the_end_of_a_nil_function_test() {
  let annotated =
    gleam("def check(n: Int) -> Nil {\n  n > 0 else panic as \"no\"\n}\n")
  assert string.contains(annotated, "True -> Nil")
  let unannotated = gleam("def check(n) {\n  n > 0 else panic as \"no\"\n}\n")
  assert string.contains(unannotated, "True -> Nil")
}

// --- What follows a branch with an early return -----------------------------------

const lookup = "pub type User { name: String }

def lookup(id: Int) -> Result(User, Nil) {
  case id {
    1 -> Ok(User(\"bea\"))
    _ -> Error(Nil)
  }
}
"

/// The code after `x = case ... { ... return ... }` goes into the branch
/// that reaches it. It used to become a function called from there whenever
/// the branch bound a name (`Ok(u)`), and Gleam infers a function before
/// its calls: `user.name` in it was "Unknown type for record access".
pub fn rest_is_inlined_into_the_only_branch_that_reaches_it_test() {
  let out = gleam(lookup <> "
pub def greeting(id: Int) -> Result(String, String) {
  user = case lookup(id) {
    Ok(u) -> u
    Error(_) -> return Error(\"nobody\")
  }
  Ok(\"hello, \" <> user.name)
}
")
  assert !string.contains(out, "bea_continue")
  assert string.contains(
    out,
    "Ok(u) -> {\n      let user = u\n      Ok(\"hello, \" <> user.name)\n    }",
  )
  assert string.contains(out, "Error(_) -> Error(\"nobody\")")
}

/// Unless what follows mentions a name the branch binds: inlined, it would
/// see the branch's `u` instead of the one before.
pub fn rest_stays_apart_when_the_branch_binds_a_name_it_uses_test() {
  let out = gleam(lookup <> "
pub def shadowed(id: Int) -> Result(String, String) {
  u = \"outer\"
  user: User = case lookup(id) {
    Ok(u) -> u
    Error(_) -> return Error(\"nobody\")
  }
  Ok(u <> \"/\" <> user.name)
}
")
  assert string.contains(out, "let bea_continue_")
  // The annotation is how the function knows the value's type.
  assert string.contains(out, ": User) {")
}

/// A label shorthand reads a variable too.
pub fn label_shorthand_counts_as_a_mention_test() {
  let out = gleam(lookup <> "
pub def renamed(id: Int) -> Result(User, String) {
  name = \"outer\"
  user: User = case lookup(id) {
    Ok(User(name:)) -> User(name)
    Error(_) -> return Error(\"nobody\")
  }
  echo user
  Ok(User(name:))
}
")
  assert string.contains(out, "let bea_continue_")
}
