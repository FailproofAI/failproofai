// @vitest-environment jsdom
/**
 * The audit dashboard when the run could not check policies.
 *
 * Without the pinned policy pack only the guard and the audit detectors run. A
 * score — and "strengths" read off the absence of hits — would then present an
 * unchecked history as a clean one (seen live: 100/100 beside a persisted
 * `policyPack.kind = "unavailable"`). The sections are stubbed: what is pinned
 * here is which ones render.
 */
import { describe, it, expect, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import type { AuditResult } from "@/src/audit/types";

vi.mock("@/contexts/PostHogContext", () => ({ usePostHog: () => ({ capture: vi.fn() }) }));
vi.mock("@/app/actions/get-audit-result", () => ({ getAuditResultAction: vi.fn() }));
vi.mock("@/app/audit/_components/audit-poster", () => ({
  AuditPoster: ({ score }: { score: number }) => <div data-testid="poster">score {score}</div>,
}));
vi.mock("@/app/audit/_components/strengths-section", () => ({ StrengthsSection: () => <div data-testid="strengths" /> }));
vi.mock("@/app/audit/_components/quirks-section", () => ({ QuirksSection: () => <div data-testid="quirks" /> }));
vi.mock("@/app/audit/_components/how-to-improve-section", () => ({ HowToImproveSection: () => <div data-testid="improve" /> }));
vi.mock("@/app/audit/_components/come-back-better-section", () => ({ ComeBackBetterSection: () => <div data-testid="come-back" /> }));
vi.mock("@/app/audit/_components/report-footer", () => ({ ReportFooter: () => null }));
vi.mock("@/app/audit/_components/audit-progress-strip", () => ({ AuditProgressStrip: () => null }));

import { AuditDashboard } from "@/app/audit/_components/audit-dashboard";

function result(policyPack: AuditResult["policyPack"]): AuditResult {
  return {
    version: 2,
    scannedAt: "2026-12-01T00:00:00.000Z",
    scope: { cli: ["claude"], projects: "all", since: null },
    transcripts: { scanned: 1, skipped: 0, errors: 0, durationMs: 1 },
    results: [],
    totals: { hits: 0, projectsWithHits: 0 },
    projectsScanned: ["/tmp/demo"],
    eventsScanned: 3,
    enabledBuiltinNames: [],
    ...(policyPack ? { policyPack } : {}),
  } as AuditResult;
}

const show = (r: AuditResult) =>
  render(
    <AuditDashboard
      initial={{ status: "cached", cachedAt: "2026-12-01T00:00:00.000Z", params: {}, result: r }}
      totalCatalogSize={40}
    />,
  );

describe("the audit dashboard without the policy pack", () => {
  it("shows no score or strengths, and says policies were not checked and why", () => {
    show(result({ kind: "unavailable", reason: "getaddrinfo ENOTFOUND github.com" }));
    expect(screen.queryByTestId("poster")).toBeNull();
    expect(screen.queryByTestId("strengths")).toBeNull();
    expect(screen.queryByTestId("improve")).toBeNull();
    expect(screen.queryByTestId("come-back")).toBeNull();
    expect(screen.getByText("policies were not checked")).toBeTruthy();
    expect(screen.getByText(/ENOTFOUND github\.com/)).toBeTruthy();
    // Detector findings are real either way, so they still show.
    expect(screen.getByTestId("quirks")).toBeTruthy();
  });

  it("scores as before when the pack was loaded", () => {
    show(result({ kind: "loaded", version: "2.1.0" }));
    expect(screen.getByTestId("poster")).toBeTruthy();
    expect(screen.getByTestId("strengths")).toBeTruthy();
    expect(screen.queryByText("policies were not checked")).toBeNull();
  });
});
