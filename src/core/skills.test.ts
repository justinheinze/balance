import { describe, expect, it } from "vitest";
import { unzipSync, strFromU8 } from "fflate";
import { TOOLS } from "./mcp";
import { SKILLS, skillMarkdown, skillsZip } from "./skills";

describe("skills pack", () => {
  it("gives each skill a valid name and a one-line description", () => {
    for (const s of SKILLS) {
      expect(s.name).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
      expect(s.name.length).toBeLessThanOrEqual(64);
      expect(s.description.length).toBeLessThanOrEqual(1024);
      expect(s.description).not.toMatch(/[<>\n]/);
      expect(skillMarkdown(s)).toMatch(new RegExp(`^---\\nname: ${s.name}\\ndescription: .+\\n---\\n`));
    }
    expect(new Set(SKILLS.map((s) => s.name)).size).toBe(SKILLS.length);
  });

  it("only names tools the connector has, and marks the skills that record", () => {
    const names = new Set(TOOLS.map((t) => t.name));
    for (const s of SKILLS) {
      const used = [...s.body.matchAll(/`([a-z_]+)`/g)].map((m) => m[1]!).filter((n) => n.includes("_") && n !== "request_id");
      for (const n of used) expect(names, `${s.name} uses ${n}`).toContain(n);
      const writes = used.some((n) => TOOLS.find((t) => t.name === n)?.write && n !== "undo_change");
      expect(Boolean(s.records), s.name).toBe(writes);
    }
  });

  it("zips one folder per skill with a README", () => {
    const files = unzipSync(skillsZip());
    expect(Object.keys(files).sort()).toEqual(["balance-skills/README.md", ...SKILLS.map((s) => `balance-skills/${s.name}/SKILL.md`)].sort());
    expect(strFromU8(files["balance-skills/balance-month-end-close/SKILL.md"]!)).toMatch(/get_missing_receipts/);
  });
});
