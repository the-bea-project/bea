# Changelog

All notable changes to Bea are documented here. The format follows
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and Bea uses
[semantic versioning](https://semver.org/).

## [0.5.0]

### Added

- **`return` as a clause body.** `pattern -> return value` after the `->` of
  a `case`, `cond` or `fn` clause, short for `pattern -> { return value }`
  (it was "Unexpected `return`"). The formatter keeps whichever you wrote.
- **Language server: the functions of a type.** After `User.` (and
  `users.User.`) completion offers the type's functions, derived or written
  by hand, by their name through the type (`decoder`, `guest`), with their
  signature and documentation, also while the file doesn't compile. It used
  to list everything in the type's module, as `users.user_guest`.
- **Language server: attributes and keywords.** Completion of attributes
  after `@`; of deriver modules inside `@derive(` (adding the import of one
  that isn't imported); of the targets in `@external(` and `@target(`; of
  Bea's keywords, in functions and at the top level. Hover on a deriver says
  what it defines, go to definition opens its module. A record's fields are
  its document symbols.
- **VS Code extension** (`editors/vscode`): snippets; tasks and commands for
  `bea build`, `check`, `test` and `run` (**Bea: Run This Module** for the
  file you are in), with a `$bea` problem matcher; highlighting of
  ```` ```bea ```` blocks in Markdown; a status item with the `bea` version,
  and a message with what to do when `bea` isn't installed. The client is
  bundled, and `scripts/package_vscode.sh` (or `npm run package`) builds the
  `.vsix`. `npm test` runs the grammar on the repository's own code, and
  `npm run test:vscode` tries the packaged extension in a real VS Code.

### Changed

- A clause of a function written after another definition is reported by
  Bea as **Clauses apart**, on the stray clause. Gleam called it a
  "Duplicate definition" in "a Gleam module".
- A guard that ends a function with a return type is reported as **Guard
  without a continuation**. It used to compile to a `case` whose branches
  didn't agree, which Gleam reported as three type mismatches, none of them
  on the guard. Functions returning `Nil`, or without a return type, can
  still end with a guard.
- The TextMate grammar follows the lexer more closely: braces and strings
  inside `#{...}` no longer end the interpolation; unknown escapes are
  marked; `\u{...}` and `\#` are escapes; `pair.0.1` is two tuple indexes,
  not a float; derivers in `@derive(...)`, the targets of `@external`,
  module paths of imports, labels (`name:`, also when the name is a keyword
  such as `return:`) and discards (`_`, `_name`) have scopes of their own.

### Fixed

- `?`, `return` and `else` guards in the clauses of an anonymous function
  (`fn { pattern -> body }`) were reported as "Unsupported `?`" /
  "Unsupported return". They leave that function, as they do in
  `fn(x) { ... }`.
- `user = case find(id) { Ok(u) -> u  Error(_) -> return ... }` followed by
  `user.name` failed with Gleam's "Unknown type for record access": the code
  after the `case` was compiled as a function taking `user`, whose type
  Gleam doesn't know yet there. It now goes into the one branch that reaches
  it, as it already did for branches that bind nothing, unless it mentions a
  name that branch binds. (With several branches reaching it, it is still a
  function: see the README's known limitations.)
- **Rename** in the language server broke code that uses what Bea adds to
  Gleam:
  - only the first clause of a function with several clauses was renamed,
    and nothing could be renamed from a later clause; references and
    highlights missed the other clauses too;
  - renaming a variable or a field used as `Point(x:, y:)` dropped the
    `:`, turning the labelled argument into a positional one;
  - renaming a record's field replaced its type as well (`name: String`
    became the new name), and the deriver's name in `@derive(decoder)`;
    with a `@derive` on the type, a rename started on the field's
    declaration only renamed the declaration;
  - renaming a record's type left its constructor (and the other way
    round), and overwrote the deriver's name with the type's;
  - renaming `user_guest` to `user_anonymous` turned `User.guest()` into
    `User.user_anonymous()`, and a new name typed on `User.guest` was given
    to the function without its type's prefix.
- `bea --version` said `0.0.0` when run through `scripts/bea`.
- `test/docs_test.gleam` and `test/pack_test.gleam` weren't formatted, which
  failed CI's `gleam format --check test`.

## [0.4.0]

### Added

- **Bea projects as path dependencies.** `name = { path = "../lib" }` can
  point at a Bea project: Bea syncs it first and gives Gleam its generated
  project (`../lib/.beabuild`). Changes to its `.bea` files are picked up on
  the next build, and its errors are reported with the project's own.

### Fixed

- `bea pack --target amd64-win32-... --output dist/app.exe` wrote
  `dist/app.exe.exe`: gleepack adds `.exe` to what it builds for Windows.
  Bea now leaves the extension to it, for targets given with `--target` or
  in `[tools.gleepack]`, so the executable is where `--output` says.
- `bea publish` failed right after `Do you wish to publish this package?
  [y/n]: y` with `Standard IO failure ... An unknown error occurred`, and
  `bea hex authenticate` the same way: Gleam reads the Hex password from the
  terminal (`/dev/tty`), and Bea started it in a session of its own, without
  one. Both now leave Gleam on Bea's terminal. A `bea` running on stock
  Erlang/OTP (`scripts/bea`) can't do that, and says so.
- The language server never offered names starting with `bea_` that you
  wrote: modules such as `bea_codecs/json/encoder` in `import` completion,
  or a function called `bea_count`. It hid every `bea_` name to keep out the
  variables lowering adds to the generated Gleam; now it hides only those.
- `path` dependencies didn't resolve: `bea.toml` was copied into
  `.beabuild/gleam.toml` as it was, so Gleam read `path = "../lib"`
  relative to `.beabuild/`. Paths are now written relative to the build
  directory, and `bea add`/`bea remove` keep them as written in `bea.toml`.

- The language server crashed on the first message containing non-ASCII
  text (an accented letter or `…` in a file, a comment, a path), and the
  editor kept restarting it: on OTP 28, reading stdin in byte mode returns
  each byte above 127 as two, so the message body overran its
  `Content-Length` and `io:get_chars` was called with a negative count.

## [0.3.0] - 2026-10-24

### Added

- **Records.** A type with a single constructor named like the type can list
  its fields in braces:

  ```bea
  pub type AuthToken { sub: String, role: String }

  pub type Page(item) {
    items: List(item),
    total: Int,
  }
  ```

  Each is exactly `pub type AuthToken { AuthToken(sub: String, role: String) }`:
  the generated Gleam, `@derive`, functions through the type
  (`AuthToken.decoder()`), construction, patterns and record updates are the
  same as for the long form. Generic records declare their parameters as
  usual, so the order of `Page(Int)` never depends on the order of the
  fields. A body starting with `name:` holds a record's fields, one starting
  with an uppercase name lists constructors; the long form keeps working
  unchanged, and the formatter keeps whichever form, and layout, you wrote.
- **`bea pack`** packages the project into a single standalone executable
  with [gleepack](https://github.com/yoshi-monster/gleepack): the compiled
  project, its dependencies and an Erlang runtime in one file that runs on
  machines without Erlang. `-o/--output`, `-m/--module` and repeatable
  `-t/--target` (one executable per gleepack target), or `[tools.gleepack]`
  in `bea.toml`. gleepack is found on the PATH, in `BEA_GLEEPACK`, or as a dev
  dependency of the project. Erlang target only.
- **`bea test`** runs the project's tests: `test/<package>_test.gleam`'s
  `main` (gleeunit or any other runner), built like the rest of the project
  and run from the project root, so tests read files relative to it. It takes
  `bea run`'s options (`--target`, ...), and arguments go to the tests.
- **Bea is written in Bea.** The compiler, formatter, language server and
  CLI are now Bea code (`src/**/*.bea`), and the repository is an ordinary
  Bea project: `bea build`, `bea test` and `bea pack` build, test and package
  the compiler itself. The `bea` binary on the releases page is built that
  way.

### Changed

- Gleam test modules in `test/` are compiled with the project by
  `bea build` and `bea check`, as `gleam build` does with a Gleam project's
  tests (before, `test/` was ignored).
- Clearer diagnostics for record-like declarations Bea doesn't take:
  `type Point(x: Float)` says the fields go in braces, `type UserId(Int)`
  shows the long form for a wrapper, and malformed records point at the
  field (a missing label, a constructor among the fields, a missing comma).

### Fixed

- A constructor pattern spanning several lines with Gleam's spread and the
  trailing comma Gleam's formatter writes (`Ctor(\n  a:,\n  ..,\n)`) is
  accepted, and means the same as without the comma.

### For contributors

- The repository is a Bea project: `bea.toml`, the compiler in `src/*.bea`,
  Gleam tests in `test/`. Build with an installed `bea` (`bea build`), then
  let the new compiler rebuild and test itself (`scripts/bea build`,
  `scripts/bea test`); `bea pack` builds the `bea` binary. Building from
  source therefore needs a `bea` (a release, or one you built before), or
  the last all-Gleam revision, which builds with Gleam alone; see
  docs/self-hosting.md.
- The migration from Gleam is recorded there and in the history: every
  module was translated mechanically and checked to be the same program as
  its Gleam original, and a trusted bootstrap required the Gleam-built and
  the Bea-built compilers to generate identical code.

## [0.2.0]

The version before this changelog was started.

[0.5.0]: https://github.com/the-bea-project/bea/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/the-bea-project/bea/compare/v0.3.0...v0.4.0
[0.3.0]: https://github.com/the-bea-project/bea/compare/417b591...v0.3.0
[0.2.0]: https://github.com/the-bea-project/bea/tree/417b591
