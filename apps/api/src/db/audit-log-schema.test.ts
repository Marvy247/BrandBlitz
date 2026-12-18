import { describe, expect, it } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

// #722 — audit_log must have exactly one shape across every SQL source.
const repoRoot = path.resolve(__dirname, "../../../..");
const dirs = ["migrations", "apps/api/migrations"].map((d) => path.join(repoRoot, d));

function auditLogDefinitions(): Array<{ file: string; body: string }> {
  const defs: Array<{ file: string; body: string }> = [];
  for (const dir of dirs) {
    for (const f of readdirSync(dir).filter((n) => n.endsWith(".sql") && !n.endsWith(".down.sql"))) {
      const sql = readFileSync(path.join(dir, f), "utf8");
      const re = /CREATE TABLE (?:IF NOT EXISTS )?audit_log\s*\(([\s\S]*?)\n\);/gi;
      let m: RegExpExecArray | null;
      while ((m = re.exec(sql))) defs.push({ file: `${path.basename(dir)}/${f}`, body: m[1] });
    }
  }
  return defs;
}

describe("audit_log schema definitions", () => {
  const defs = auditLogDefinitions();

  it("finds the audit_log definitions", () => {
    expect(defs.length).toBeGreaterThan(0);
  });

  it("every definition uses the live actor_id/entity/entity_key/before/after shape", () => {
    for (const { file, body } of defs) {
      for (const col of ["actor_id", "action", "entity ", "entity_key", "before", "after"]) {
        expect(body, `${file} missing ${col}`).toContain(col);
      }
      expect(body, `${file} still has legacy columns`).not.toMatch(/entity_type|entity_id|metadata/);
    }
  });

  it("init.sql does not define audit_log itself", () => {
    const init = readFileSync(path.join(repoRoot, "init.sql"), "utf8");
    expect(init).not.toMatch(/CREATE TABLE (?:IF NOT EXISTS )?audit_log/i);
  });
});
