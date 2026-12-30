/**
 * Static analysis of a block's SQL: which database objects it creates, and
 * which ones it reads, modifies or calls. Used to draw dependency links
 * between blocks; it never decides anything that touches the database.
 *
 * It reads the tokens of `sqlLexer` clause by clause rather than building a
 * full syntax tree: every dialect of the three engines goes through, and a
 * statement it does not understand only yields fewer names, never an error.
 * Parentheses are walked as nested scopes, so it knows a subquery's `FROM`
 * (tables) from `EXTRACT(year FROM d)` (a column); CTE names are scoped to
 * their statement; routine bodies in dollar quotes are read as code.
 *
 * Names are compared on their last segment, lowercase: `public.users`,
 * `"Users"` and `users` are the same object to the links.
 *
 * Pure module: no React, no store, no Tauri.
 */
import { tokenizeSql, type SqlToken } from "./sqlLexer";

export interface SqlObjects {
  /** Objects created by the SQL (tables, views, indexes, triggers, routines,
   *  sequences, types), in order of appearance. */
  creates: string[];
  /** Objects the SQL reads or modifies, excluding the ones it creates itself. */
  uses: string[];
  /** Routines the SQL may call (`name(…)`, `CALL name`), excluding the ones
   *  it creates. Built-ins (`count`…) and type modifiers (`varchar(…)`) are in
   *  there too: only the names some block creates end up mattering. */
  calls: string[];
}

/** Canonical form used to match names across blocks: unquoted, last segment
 *  (schema prefix dropped), lowercase. */
export function normalizeObjectName(rawName: string): string {
  const lastSegment = rawName.split(".").pop() ?? rawName;
  return lastSegment
    .trim()
    .replace(/^["`[]|["`\]]$/g, "")
    .toLowerCase();
}

/** A table the SQL reads or writes as a query does (`FROM`, `JOIN`, `INTO`,
 *  `UPDATE`), at its place in the text. CTEs are left out. */
export interface TableReference {
  /** Last segment, normalized like `normalizeObjectName`. */
  name: string;
  /** The segment before it (`schema` of `schema.table`), lowercase, if any. */
  qualifier: string | null;
  /** Offsets of the whole name, qualifier included, in the SQL. */
  from: number;
  to: number;
}

export function findTableReferences(sql: string): TableReference[] {
  const analysis = new SqlAnalysis(tokenizeSql(sql));
  analysis.run();
  return analysis.tableReferences;
}

export function analyzeSqlObjects(sql: string): SqlObjects {
  const analysis = new SqlAnalysis(tokenizeSql(sql));
  analysis.run();
  const creates = unique(analysis.creates);
  const createdHere = new Set(creates);
  return {
    creates,
    uses: unique(analysis.uses).filter((name) => !createdHere.has(name)),
    calls: unique(analysis.calls).filter((name) => !createdHere.has(name)),
  };
}

function unique(names: string[]): string[] {
  return [...new Set(names.filter((name) => name !== ""))];
}

/** A set of words, written as one space-separated list. */
function wordSet(words: string): Set<string> {
  return new Set(words.split(" "));
}

/** Words that are never an object name, an alias or a routine. */
const RESERVED_WORDS = wordSet(
  "all and any as asc between by case cross default desc distinct do else end except exists fetch for " +
    "force from full group having ignore in inner intersect into is join lateral left like limit natural " +
    "not null offset on only or order outer partition qualify returning right select set straight_join " +
    "tablesample then union use using values when where window with",
);

/** Names a `FROM` can reach that are not objects of the database. */
const NOT_AN_OBJECT = new Set(["dual"]);

/** Object kinds after `CREATE`, `ALTER` or `DROP`; a two-word kind is
 *  recognized by its first word (`MATERIALIZED VIEW`). */
const OBJECT_KINDS = wordSet("table view materialized index trigger procedure function sequence type event");
/** What may stand between `DROP` / `TRUNCATE` and the first name. */
const DROPPED_OBJECT_PREFIX = [...OBJECT_KINDS, "if", "exists", "only", "concurrently"];
/** What `GRANT … ON` may name instead of a table. */
const GRANT_TARGET_KINDS = wordSet(
  "all schema sequence database function procedure routine type domain language foreign tablespace parameter large",
);
/** What may stand between `INTO` and the table (or PL/pgSQL variable). */
const INTO_MODIFIERS = ["only", "strict", "temp", "temporary", "unlogged", "table"];
/** Verbs whose `INTO` names a table, and what MySQL allows between them. */
const INSERT_VERBS = wordSet("insert replace merge");
const INSERT_MODIFIERS = wordSet("ignore low_priority delayed high_priority");
/** At most this many modifiers between `CREATE` and the object kind
 *  (`CREATE OR REPLACE TEMPORARY RECURSIVE VIEW`, MySQL `DEFINER = …`). */
const MAX_CREATE_MODIFIERS = 12;

/** Words before `UPDATE` that make it a trigger event or a lock clause
 *  (`BEFORE UPDATE ON t`, `FOR UPDATE`, `ON CONFLICT DO UPDATE`), not a
 *  statement on a table. */
const NOT_A_STATEMENT_BEFORE_UPDATE = new Set(["for", "key", "do", "on", "before", "after", "or", "of"]);
/** Words opening a query inside parentheses: a `FROM` there names tables. */
const QUERY_VERBS = new Set(["select", "delete"]);
/** Sequence functions name their sequence in a string: `nextval('seq')`. */
const SEQUENCE_FUNCTIONS = new Set(["nextval", "currval", "setval", "lastval"]);

interface QualifiedName {
  /** The last segment, normalized. */
  name: string;
  /** The segment before the last one, lowercase, if any. */
  qualifier: string | null;
  from: number;
  to: number;
  /** Index of the first token after the name. */
  next: number;
}

/** Where in the SQL a token sits: the whole text, or inside parentheses. */
interface Scope {
  isTopLevel: boolean;
  hasQuery: boolean;
}

class SqlAnalysis {
  readonly creates: string[] = [];
  readonly uses: string[] = [];
  readonly calls: string[] = [];
  readonly tableReferences: TableReference[] = [];
  private readonly closingParenthesis: number[];
  /** Uses of the statement being read, kept until its CTE names are known. */
  private statementUses: string[] = [];
  private statementTableReferences: TableReference[] = [];
  private statementCteNames = new Set<string>();

  constructor(private readonly tokens: readonly SqlToken[]) {
    this.closingParenthesis = matchParentheses(tokens);
  }

  run(): void {
    this.walk(0, this.tokens.length, { isTopLevel: true, hasQuery: false });
    this.endStatement();
  }

  /** Reads tokens `[start, end)`, one clause at a time. */
  private walk(start: number, end: number, scope: Scope): void {
    let index = start;
    while (index < end) index = this.readAt(index, end, scope);
  }

  /** Reads what starts at `index` and returns where the next read starts. */
  private readAt(index: number, end: number, scope: Scope): number {
    const token = this.tokens[index];
    if (isPunctuation(token, "(")) {
      const closing = Math.min(this.closingParenthesis[index], end);
      this.walk(index + 1, closing, { isTopLevel: false, hasQuery: false });
      return closing + 1;
    }
    if (isPunctuation(token, ";")) {
      if (scope.isTopLevel) this.endStatement();
      return index + 1;
    }
    if (token.kind === "word") return this.readKeyword(index, end, scope);
    if (token.kind === "quotedIdentifier") return this.readExpressionName(index);
    return index + 1;
  }

  private readKeyword(index: number, end: number, scope: Scope): number {
    const word = this.tokens[index].value;
    if (QUERY_VERBS.has(word)) scope.hasQuery = true;
    switch (word) {
      case "create":
        return this.readCreate(index + 1, end);
      case "alter":
        return this.readAlter(index + 1, end);
      case "drop":
      case "truncate":
        return this.readNameList(this.skipWords(index + 1, DROPPED_OBJECT_PREFIX));
      case "grant":
      case "revoke":
        return this.readGrant(index, end);
      case "refresh":
        return this.readUse(this.skipWords(index + 1, ["materialized", "view", "concurrently"]));
      case "from":
        return this.readFrom(index, scope);
      case "join":
        return this.readTableReference(index + 1);
      case "into":
        return this.readInto(index);
      case "references":
      case "copy":
        return this.readUse(this.skipWords(index + 1, ["only"]));
      case "lock":
        return this.readUse(this.skipWords(index + 1, ["table", "tables", "only"]));
      case "update":
        return this.readUpdate(index);
      case "call":
        return this.readCall(index + 1);
      case "as":
        this.noteCteName(index);
        return index + 1;
      default:
        return RESERVED_WORDS.has(word) ? index + 1 : this.readExpressionName(index);
    }
  }

  /** `CREATE [modifiers] kind [IF NOT EXISTS] name`, then the `ON table` of
   *  an index or a trigger. */
  private readCreate(start: number, end: number): number {
    const kindIndex = this.findObjectKind(start, end);
    if (kindIndex === -1) return start;
    const kind = this.tokens[kindIndex].value;
    let index = this.skipWords(kindIndex + 1, ["view", "concurrently", "if", "not", "exists"]);
    if (!this.isWordAt(index, "on")) {
      const created = this.readQualifiedName(index);
      if (!created) return index;
      this.creates.push(created.name);
      index = created.next;
    }
    if (kind !== "index" && kind !== "trigger") return index;
    const onIndex = this.findWord(index, end, "on");
    return onIndex === -1 ? index : this.readUse(this.skipWords(onIndex + 1, ["only"]));
  }

  /** `GRANT … ON a, b TO role`: past the tables, the names are roles, those
   *  after the `FROM` of a `REVOKE` included. */
  private readGrant(index: number, end: number): number {
    const previous = this.tokens[index - 1];
    if (previous && !isPunctuation(previous, ";")) return index + 1;
    const onIndex = this.findWord(index, end, "on");
    if (onIndex !== -1) {
      const target = this.skipWords(onIndex + 1, ["table"]);
      if (!this.isGrantOnOtherKind(target)) this.readNameList(target);
    }
    return this.statementEnd(index, end);
  }

  /** `ON SCHEMA s`, `ON ALL TABLES IN SCHEMA s`: no table is named. */
  private isGrantOnOtherKind(index: number): boolean {
    const token = this.tokens[index];
    return token?.kind === "word" && GRANT_TARGET_KINDS.has(token.value);
  }

  private statementEnd(start: number, end: number): number {
    let index = start;
    while (index < end && !isPunctuation(this.tokens[index], ";")) index += 1;
    return index;
  }

  private findObjectKind(start: number, end: number): number {
    const limit = Math.min(end, start + MAX_CREATE_MODIFIERS);
    for (let index = start; index < limit; index += 1) {
      const token = this.tokens[index];
      if (isPunctuation(token, ";") || isPunctuation(token, "(")) return -1;
      if (token.kind === "word" && OBJECT_KINDS.has(token.value)) return index;
    }
    return -1;
  }

  /** `ALTER kind [IF EXISTS] [ONLY] name`; `RENAME TO other` creates `other`. */
  private readAlter(start: number, end: number): number {
    if (!this.isObjectKindAt(start)) return start;
    const index = this.skipWords(start + 1, ["view", "if", "exists", "only"]);
    const altered = this.readQualifiedName(index);
    if (!altered) return index;
    this.statementUses.push(altered.name);
    const renameIndex = this.findWord(altered.next, end, "rename");
    if (renameIndex !== -1 && this.isWordAt(renameIndex + 1, "to")) {
      const renamed = this.readQualifiedName(renameIndex + 2);
      if (renamed) this.creates.push(renamed.name);
    }
    return altered.next;
  }

  /** `FROM a x, b AS y, (subquery) z` — unless it is the `FROM` of
   *  `EXTRACT(… FROM …)` or `IS DISTINCT FROM`. */
  private readFrom(index: number, scope: Scope): number {
    const isTableList = (scope.isTopLevel || scope.hasQuery) && !this.isWordAt(index - 1, "distinct");
    if (!isTableList) return index + 1;
    let next = this.readTableReference(index + 1);
    while (isPunctuation(this.tokens[next], ",")) next = this.readTableReference(next + 1);
    return next;
  }

  /** One table of a `FROM` or a `JOIN`, with its alias. A subquery is walked;
   *  a table function (`generate_series(…)`) counts as a call. */
  private readTableReference(start: number): number {
    const index = this.skipWords(start, ["only", "lateral"]);
    const token = this.tokens[index];
    if (!token) return index;
    if (isPunctuation(token, "(")) {
      const closing = this.closingParenthesis[index];
      this.walk(index + 1, closing, { isTopLevel: false, hasQuery: false });
      return this.skipAlias(closing + 1);
    }
    const table = this.readQualifiedName(index);
    if (!table) return index;
    if (isPunctuation(this.tokens[table.next], "(")) {
      this.calls.push(table.name);
      return table.next;
    }
    if (!NOT_AN_OBJECT.has(table.name)) this.noteQueryTable(table);
    const afterInheritanceStar = isPunctuation(this.tokens[table.next], "*") ? table.next + 1 : table.next;
    return this.skipAlias(afterInheritanceStar);
  }

  /** `[AS] alias [(column, …)]`. */
  private skipAlias(start: number): number {
    const index = this.skipWords(start, ["as"]);
    if (!this.isNameStartAt(index)) return start;
    const afterAlias = index + 1;
    const hasColumnAliases = isPunctuation(this.tokens[afterAlias], "(");
    return hasColumnAliases ? this.closingParenthesis[afterAlias] + 1 : afterAlias;
  }

  private readUpdate(index: number): number {
    const previous = this.tokens[index - 1];
    const isLockOrTriggerEvent = previous?.kind === "word" && NOT_A_STATEMENT_BEFORE_UPDATE.has(previous.value);
    if (isLockOrTriggerEvent) return index + 1;
    return this.readQueryTable(this.skipWords(index + 1, ["only", "low_priority", "ignore"]));
  }

  private readCall(index: number): number {
    const routine = this.readQualifiedName(index);
    if (!routine) return index;
    this.calls.push(routine.name);
    return routine.next;
  }

  /** `name AS (`, right after `WITH`, `RECURSIVE` or `,`: a CTE, which the
   *  statement then reads like a table that no block creates. */
  private noteCteName(asIndex: number): void {
    if (!this.opensCteBody(asIndex + 1)) return;
    let nameIndex = asIndex - 1;
    if (isPunctuation(this.tokens[nameIndex], ")")) nameIndex = this.openingParenthesisOf(nameIndex) - 1;
    const name = this.tokens[nameIndex];
    const before = this.tokens[nameIndex - 1];
    if (!name || !isIdentifier(name) || !before) return;
    const isAfterWithOrComma =
      isPunctuation(before, ",") ||
      (before.kind === "word" && (before.value === "with" || before.value === "recursive"));
    if (isAfterWithOrComma) this.statementCteNames.add(name.value.toLowerCase());
  }

  /** `(`, `MATERIALIZED (` or `NOT MATERIALIZED (`. */
  private opensCteBody(index: number): boolean {
    const afterHints = this.skipWords(index, ["not", "materialized"]);
    return isPunctuation(this.tokens[afterHints], "(");
  }

  /** A name met in an expression: a call when `(` follows; `nextval('seq')`
   *  also names its sequence. Columns and aliases are skipped. */
  private readExpressionName(index: number): number {
    const reference = this.readQualifiedName(index);
    if (!reference) return index + 1;
    if (!isPunctuation(this.tokens[reference.next], "(")) return reference.next;
    this.calls.push(reference.name);
    const argument = this.tokens[reference.next + 1];
    if (SEQUENCE_FUNCTIONS.has(reference.name) && argument?.kind === "string") {
      this.statementUses.push(normalizeObjectName(argument.value));
    }
    return reference.next;
  }

  /** `name, name, …` (DROP, TRUNCATE). */
  private readNameList(start: number): number {
    let index = this.readUse(start);
    while (isPunctuation(this.tokens[index], ",")) index = this.readUse(index + 1);
    return index;
  }

  /** `INSERT INTO t` names a table; `SELECT … INTO x` names a PL/pgSQL
   *  variable or a table it creates, which only the links care about. */
  private readInto(index: number): number {
    const target = this.skipWords(index + 1, INTO_MODIFIERS);
    return this.isInsertInto(index) ? this.readQueryTable(target) : this.readUse(target);
  }

  private isInsertInto(intoIndex: number): boolean {
    let index = intoIndex - 1;
    while (this.tokens[index]?.kind === "word" && INSERT_MODIFIERS.has(this.tokens[index].value)) index -= 1;
    return this.tokens[index]?.kind === "word" && INSERT_VERBS.has(this.tokens[index].value);
  }

  /** The table of an `INSERT INTO` or an `UPDATE`. */
  private readQueryTable(index: number): number {
    const table = this.readQualifiedName(index);
    if (!table) return index;
    this.noteQueryTable(table);
    return table.next;
  }

  private noteQueryTable(table: QualifiedName): void {
    this.statementUses.push(table.name);
    const { name, qualifier, from, to } = table;
    this.statementTableReferences.push({ name, qualifier, from, to });
  }

  private readUse(index: number): number {
    const used = this.readQualifiedName(index);
    if (!used) return index;
    this.statementUses.push(used.name);
    return used.next;
  }

  /** `a`, `a.b`, `"A"."b"`…: the name starting at `index`, if any. */
  private readQualifiedName(index: number): QualifiedName | null {
    if (!this.isNameStartAt(index)) return null;
    let last = index;
    while (isPunctuation(this.tokens[last + 1], ".") && this.tokens[last + 2] && isIdentifier(this.tokens[last + 2])) {
      last += 2;
    }
    return {
      name: this.tokens[last].value.toLowerCase(),
      qualifier: last > index ? this.tokens[last - 2].value.toLowerCase() : null,
      from: this.tokens[index].from,
      to: this.tokens[last].to,
      next: last + 1,
    };
  }

  private endStatement(): void {
    for (const name of this.statementUses) {
      if (!this.statementCteNames.has(name)) this.uses.push(name);
    }
    for (const reference of this.statementTableReferences) {
      if (!this.statementCteNames.has(reference.name)) this.tableReferences.push(reference);
    }
    this.statementUses = [];
    this.statementTableReferences = [];
    this.statementCteNames = new Set();
  }

  private skipWords(start: number, words: readonly string[]): number {
    let index = start;
    while (this.tokens[index]?.kind === "word" && words.includes(this.tokens[index].value)) index += 1;
    return index;
  }

  /** The first `word` in `[start, end)` before the statement ends. */
  private findWord(start: number, end: number, word: string): number {
    for (let index = start; index < end; index += 1) {
      if (isPunctuation(this.tokens[index], ";")) return -1;
      if (this.isWordAt(index, word)) return index;
    }
    return -1;
  }

  private isWordAt(index: number, word: string): boolean {
    const token = this.tokens[index];
    return token?.kind === "word" && token.value === word;
  }

  private isObjectKindAt(index: number): boolean {
    const token = this.tokens[index];
    return token?.kind === "word" && OBJECT_KINDS.has(token.value);
  }

  private isNameStartAt(index: number): boolean {
    const token = this.tokens[index];
    return token !== undefined && isIdentifier(token) && !(token.kind === "word" && RESERVED_WORDS.has(token.value));
  }

  private openingParenthesisOf(closingIndex: number): number {
    return this.closingParenthesis.findIndex((closing, index) => closing === closingIndex && index < closingIndex);
  }
}

function isPunctuation(token: SqlToken | undefined, character: string): boolean {
  return token?.kind === "punctuation" && token.value === character;
}

function isIdentifier(token: SqlToken): boolean {
  return token.kind === "word" || token.kind === "quotedIdentifier";
}

/** For each `(`, the index of its `)` (the token count when unclosed). */
function matchParentheses(tokens: readonly SqlToken[]): number[] {
  const closing = new Array<number>(tokens.length).fill(tokens.length);
  const openIndexes: number[] = [];
  tokens.forEach((token, index) => {
    if (isPunctuation(token, "(")) openIndexes.push(index);
    if (isPunctuation(token, ")") && openIndexes.length > 0) closing[openIndexes.pop()!] = index;
  });
  return closing;
}
