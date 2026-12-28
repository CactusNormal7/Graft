import { describe, expect, it } from "vitest";
import { insertSql, quoteIdent, quoteTableName, sqlEquals, sqlLiteral } from "./sqlFormat";
import { basename } from "./paths";

describe("sqlFormat", () => {
  it("escapes identifiers and literals", () => {
    expect(quoteIdent('we"ird', "sqlite")).toBe('"we""ird"');
    expect(sqlLiteral("it's", "sqlite")).toBe("'it''s'");
    expect(sqlLiteral(null, "sqlite")).toBe("NULL");
    expect(sqlLiteral(Number.NaN, "sqlite")).toBe("NULL");
    expect(sqlLiteral(true, "sqlite")).toBe("1");
  });

  it("compares NULL with IS NULL", () => {
    expect(sqlEquals("a", null, "sqlite")).toBe('"a" IS NULL');
    expect(sqlEquals("a", 2, "sqlite")).toBe('"a" = 2');
  });

  it("follows the MySQL dialect", () => {
    expect(quoteIdent("we`ird", "mysql")).toBe("`we``ird`");
    expect(sqlLiteral("C:\\tmp's", "mysql")).toBe("'C:\\\\tmp''s'");
    expect(insertSql("t", [], [], "mysql")).toBe("INSERT INTO `t` () VALUES ();");
  });

  it("follows the PostgreSQL dialect", () => {
    expect(sqlLiteral(false, "postgres")).toBe("FALSE");
    expect(sqlLiteral("C:\\tmp", "postgres")).toBe("'C:\\tmp'");
    expect(insertSql("t", ["a"], ["1"], "postgres")).toBe('INSERT INTO "t" ("a") VALUES (1);');
    expect(insertSql("t", [], [], "postgres")).toBe('INSERT INTO "t" DEFAULT VALUES;');
  });

  it("spells out a carriage return, which the SQL editor would drop", () => {
    expect(sqlLiteral("a\r\nb's", "sqlite")).toBe("('a' || char(13) || '\nb''s')");
    expect(sqlLiteral("a\r\\", "mysql")).toBe("'a\\r\\\\'");
    expect(sqlLiteral("a\r\\", "postgres")).toBe("E'a\\r\\\\'");
  });

  it("quotes each part of a PostgreSQL table outside the search_path", () => {
    expect(quoteTableName("archive.orders", "postgres")).toBe('"archive"."orders"');
    expect(insertSql("archive.orders", [], [], "postgres")).toBe('INSERT INTO "archive"."orders" DEFAULT VALUES;');
    // SQLite and MySQL list only bare names: a dot is part of the name.
    expect(quoteTableName("odd.name", "sqlite")).toBe('"odd.name"');
  });
});

describe("basename", () => {
  it("handles POSIX and Windows separators", () => {
    expect(basename("/home/me/p.db")).toBe("p.db");
    expect(basename("C:\\Users\\me\\p.db")).toBe("p.db");
    expect(basename("p.db")).toBe("p.db");
  });
});
