import { expect, test } from "bun:test";
import { findingsToSarif, reportToSarif } from "../../../src/harnesses/code-scanning/sarif";
import type { Finding, Report, TriageMap } from "../../../src/harnesses/code-scanning/types";
import type { FindingRecord } from "../../../src/shared/contracts";

function makeFinding(overrides: Partial<Finding> = {}): Finding {
  return {
    id: "abc123def456",
    title: "SQL injection in order lookup",
    severity: "high",
    cwe: "CWE-89",
    file: "src\\routes\\orders.ts",
    line: 42,
    endLine: 45,
    summary: "User input is concatenated directly into SQL.",
    evidence: "db.query(`SELECT * FROM orders WHERE id = ${req.params.id}`)",
    dataFlow: "req.params.id -> db.query",
    impact: "Attackers can read or modify database records.",
    remediation: "Use parameterized queries.",
    validation: "validated",
    validationReason: "Confirmed by advocate, validator, and judge.",
    ...overrides,
  };
}

function makeReport(findings: Finding[]): Report {
  return {
    version: 1,
    id: "scan-1",
    project: "demo",
    root: "/repo/demo",
    model: "gpt-test",
    startedAt: "2026-12-22T00:00:00Z",
    state: "complete",
    phase: "Source assignments complete",
    inventory: { files: 1, bytes: 100, skipped: 0, limited: false },
    readFiles: ["src/routes/orders.ts"],
    findings,
    usage: { input: 100, output: 50, requests: 1 },
    events: [],
  };
}

test("reportToSarif emits valid SARIF 2.1.0 with deduplicated rules, CWE metadata, and POSIX URIs", () => {
  const f1 = makeFinding({ id: "f1", severity: "critical", cwe: "CWE-89" });
  const f2 = makeFinding({ id: "f2", severity: "high", cwe: "CWE-89", file: "src/routes/users.ts", line: 10, endLine: 12 });
  const f3 = makeFinding({ id: "f3", severity: "medium", cwe: "CWE-79", validation: "uncertain" });
  const f4 = makeFinding({ id: "f4", severity: "low", cwe: "CWE-200", validation: "rejected" });
  const triage: TriageMap = {
    f2: { status: "dismissed", note: "Internal admin-only route", updatedAt: "2026-12-22T01:00:00Z" },
  };

  const sarif = reportToSarif(makeReport([f1, f2, f3, f4]), { triage, toolVersion: "2.1.1" });
  expect(sarif.$schema).toBe("https://json.schemastore.org/sarif-2.1.0.json");
  expect(sarif.version).toBe("2.1.0");
  expect(sarif.runs).toHaveLength(1);

  const run = sarif.runs[0]!;
  expect(run.tool.driver.name).toBe("OpenHack");
  expect(run.tool.driver.version).toBe("2.1.1");
  // Default excludes uncertain and rejected findings.
  expect(run.results.map(r => r.partialFingerprints.primaryLocationLineHash)).toEqual(["f1", "f2"]);
  // Rules deduplicated by CWE.
  expect(run.tool.driver.rules).toHaveLength(1);
  expect(run.tool.driver.rules[0]).toMatchObject({
    id: "CWE-89",
    helpUri: "https://cwe.mitre.org/data/definitions/89.html",
    properties: { tags: ["security", "external/cwe/cwe-89"] },
  });

  const [r1, r2] = run.results;
  expect(r1).toMatchObject({
    ruleId: "CWE-89",
    level: "error",
    locations: [{
      physicalLocation: {
        artifactLocation: { uri: "src/routes/orders.ts" },
        region: { startLine: 42, endLine: 45, snippet: { text: f1.evidence } },
      },
    }],
    properties: {
      openhackId: "f1",
      severity: "critical",
      validation: "validated",
      "security-severity": "9.5",
      dataFlow: f1.dataFlow,
      triageStatus: "open",
    },
  });
  expect(r1!.suppressions).toBeUndefined();
  expect(r1!.message.text).toContain(f1.title);
  expect(r1!.message.text).toContain(f1.summary);
  expect(r1!.message.text).toContain(f1.impact);
  expect(r1!.message.text).toContain(f1.remediation);

  expect(r2!.properties["security-severity"]).toBe("8.0");
  expect(r2!.properties.triageStatus).toBe("dismissed");
  expect(r2!.suppressions).toEqual([
    { kind: "external", status: "accepted", justification: "Internal admin-only route" },
  ]);
});

test("reportToSarif includes uncertain and pending findings when includeUncertain is true", () => {
  const sarif = reportToSarif(
    makeReport([
      makeFinding({ id: "u1", severity: "medium", cwe: "CWE-79", validation: "uncertain" }),
      makeFinding({ id: "p1", severity: "low", cwe: "CWE-200", validation: "pending" }),
      makeFinding({ id: "r1", severity: "high", cwe: "CWE-89", validation: "rejected" }),
    ]),
    { includeUncertain: true },
  );
  const results = sarif.runs[0]!.results;
  expect(results.map(r => [r.partialFingerprints.primaryLocationLineHash, r.level, r.properties["security-severity"]])).toEqual([
    ["u1", "warning", "5.5"],
    ["p1", "note", "3.0"],
  ]);
});

test("findingsToSarif converts FindingRecords and maps resolved status to suppressions", () => {
  const records: FindingRecord[] = [
    {
      ...makeFinding({ id: "rec1", severity: "high", cwe: "CWE-639" }),
      key: "scan-1:rec1",
      scanId: "scan-1",
      project: "demo",
      root: "/repo/demo",
      status: "resolved",
      note: "Fixed in commit abc",
      updatedAt: "2026-12-22T02:00:00Z",
    },
    {
      ...makeFinding({ id: "rec2", validation: "rejected" }),
      key: "scan-1:rec2",
      scanId: "scan-1",
      project: "demo",
      root: "/repo/demo",
      status: "open",
      note: "",
      updatedAt: "",
    },
  ];
  const sarif = findingsToSarif(records, { toolVersion: "2.1.1" });
  expect(sarif.runs[0]!.results).toHaveLength(1);
  expect(sarif.runs[0]!.results[0]).toMatchObject({
    ruleId: "CWE-639",
    suppressions: [{ kind: "external", status: "accepted", justification: "Fixed in commit abc" }],
    properties: { triageStatus: "resolved", "security-severity": "8.0" },
  });
});
