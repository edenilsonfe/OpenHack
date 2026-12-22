import { version as defaultVersion } from "../../../package.json";
import type { FindingRecord } from "../../shared/contracts";
import { stateFor, type Finding, type Report, type Severity, type Status, type TriageMap } from "./types";

export interface SarifSuppression {
  kind: "external";
  status: "accepted";
  justification: string;
}

export interface SarifRule {
  id: string;
  name: string;
  shortDescription: { text: string };
  helpUri?: string;
  properties: {
    tags: string[];
  };
}

export interface SarifResult {
  ruleId: string;
  level: "error" | "warning" | "note";
  message: { text: string };
  locations: {
    physicalLocation: {
      artifactLocation: { uri: string };
      region: {
        startLine: number;
        endLine: number;
        snippet: { text: string };
      };
    };
  }[];
  partialFingerprints: {
    primaryLocationLineHash: string;
  };
  properties: {
    openhackId: string;
    severity: Severity;
    validation: Finding["validation"];
    "security-severity": string;
    dataFlow: string;
    triageStatus: Status;
  };
  suppressions?: SarifSuppression[];
}

export interface SarifRun {
  tool: {
    driver: {
      name: string;
      version: string;
      rules: SarifRule[];
    };
  };
  results: SarifResult[];
}

export interface SarifLog {
  $schema: "https://json.schemastore.org/sarif-2.1.0.json";
  version: "2.1.0";
  runs: SarifRun[];
}

function sarifLevel(severity: Severity): "error" | "warning" | "note" {
  if (severity === "critical" || severity === "high") return "error";
  if (severity === "medium") return "warning";
  return "note";
}

function securitySeverity(severity: Severity): string {
  switch (severity) {
    case "critical": return "9.5";
    case "high": return "8.0";
    case "medium": return "5.5";
    case "low": return "3.0";
  }
}

function normalizeUri(file: string): string {
  return file.replace(/\\/g, "/").replace(/^(?:\.\/)+/, "").replace(/^\/+/, "");
}

function ruleFor(cwe: string): SarifRule {
  const num = /\d+/.exec(cwe)?.[0];
  return {
    id: cwe,
    name: cwe,
    shortDescription: { text: cwe },
    ...(num ? { helpUri: `https://cwe.mitre.org/data/definitions/${num}.html` } : {}),
    properties: {
      tags: num ? ["security", `external/cwe/cwe-${num}`] : ["security"],
    },
  };
}

function toSarifLog(
  items: { finding: Finding; status: Status; note: string }[],
  toolVersion?: string,
): SarifLog {
  const rulesById = new Map<string, SarifRule>();
  const results: SarifResult[] = [];
  for (const { finding, status, note } of items) {
    if (!rulesById.has(finding.cwe)) rulesById.set(finding.cwe, ruleFor(finding.cwe));
    const messageText = [
      finding.title,
      finding.summary,
      finding.impact ? `Impact: ${finding.impact}` : "",
      finding.remediation ? `Remediation: ${finding.remediation}` : "",
    ].filter(Boolean).join("\n\n");
    const suppressed = status === "dismissed" || status === "resolved";
    results.push({
      ruleId: finding.cwe,
      level: sarifLevel(finding.severity),
      message: { text: messageText },
      locations: [{
        physicalLocation: {
          artifactLocation: { uri: normalizeUri(finding.file) },
          region: {
            startLine: finding.line,
            endLine: finding.endLine,
            snippet: { text: finding.evidence },
          },
        },
      }],
      partialFingerprints: {
        primaryLocationLineHash: finding.id,
      },
      properties: {
        openhackId: finding.id,
        severity: finding.severity,
        validation: finding.validation,
        "security-severity": securitySeverity(finding.severity),
        dataFlow: finding.dataFlow,
        triageStatus: status,
      },
      ...(suppressed
        ? { suppressions: [{ kind: "external" as const, status: "accepted" as const, justification: note || `Marked ${status} in OpenHack triage.` }] }
        : {}),
    });
  }
  return {
    $schema: "https://json.schemastore.org/sarif-2.1.0.json",
    version: "2.1.0",
    runs: [{
      tool: {
        driver: {
          name: "OpenHack",
          version: toolVersion ?? defaultVersion,
          rules: [...rulesById.values()],
        },
      },
      results,
    }],
  };
}

export function reportToSarif(
  report: Report,
  options: { triage?: TriageMap; includeUncertain?: boolean; toolVersion?: string } = {},
): SarifLog {
  const triage = options.triage ?? {};
  const includeUncertain = options.includeUncertain ?? false;
  const items = report.findings
    .filter(finding => finding.validation === "validated" || (includeUncertain && (finding.validation === "uncertain" || finding.validation === "pending")))
    .map(finding => {
      const state = stateFor(finding.id, triage);
      return { finding, status: state.status, note: state.note };
    });
  return toSarifLog(items, options.toolVersion);
}

export function findingsToSarif(
  findings: FindingRecord[],
  options: { toolVersion?: string } = {},
): SarifLog {
  const items = findings
    .filter(finding => finding.validation !== "rejected")
    .map(finding => ({ finding, status: finding.status, note: finding.note }));
  return toSarifLog(items, options.toolVersion);
}
