import { describe, expect, it } from 'vitest';
import { worse } from '../../src/anchors.js';
import type { AnchorState } from '../../src/anchors.js';
import { exitTier, findingSummary, findingsOf } from '../../src/commands/status.js';
import type { Finding, FindingClass, PageReport, StatusReport } from '../../src/commands/status.js';
import type { PageType } from '../../src/manifest.js';

type Gate = readonly FindingClass[];
const ALL_CLASSES: Gate = ['broken', 'drift', 'ripple', 'missing', 'unchecked'];
const TIERS: Record<FindingClass, 1 | 2> = { broken: 2, drift: 1, ripple: 1, missing: 2, unchecked: 2 };
const SEVERITY: Record<FindingClass, AnchorState> = {
  broken: 'broken',
  missing: 'broken',
  drift: 'drift',
  ripple: 'ripple',
  unchecked: 'fresh',
};

/** Deterministic PRNG: same seed, same reports, on every run. */
function mulberry32(seed: number): () => number {
  let state = seed;
  return () => {
    state |= 0;
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Independent flatten, written against the spec — the differential oracle for findingsOf. */
function expectedFindings(pages: readonly PageReport[]): Finding[] {
  if (pages.length === 0) {
    return [{ class: 'unchecked', page: '', subject: 'manifest', reason: 'no pages declared — nothing was checked' }];
  }
  const findings: Finding[] = [];
  for (const page of pages) {
    for (const anchor of page.anchors) {
      if (anchor.state !== 'fresh') {
        findings.push({
          class: anchor.state,
          page: page.path,
          subject: anchor.symbol ?? anchor.target ?? anchor.reason,
          reason: anchor.reason,
          line: anchor.line,
        });
      }
    }
    for (const link of page.links) {
      if (link.state !== 'fresh') {
        findings.push({ class: 'broken', page: page.path, subject: link.target, reason: link.reason, line: link.line });
      }
    }
    for (const symbol of page.missing) {
      findings.push({ class: 'missing', page: page.path, subject: symbol, reason: 'no anchor on this page' });
    }
    const severed = findings.some(
      (finding) => finding.page === page.path && (finding.class === 'broken' || finding.class === 'missing'),
    );
    if (page.state === 'broken' && !severed) {
      findings.push({ class: 'broken', page: page.path, subject: page.path, reason: page.note ?? 'page state broken' });
    }
    const pageHasFindings = findings.some((finding) => finding.page === page.path);
    if (!pageHasFindings && page.anchors.length === 0 && page.links.length === 0) {
      findings.push({
        class: 'unchecked',
        page: page.path,
        subject: page.path,
        reason: 'no anchor or doc link on this page — nothing was checked',
      });
    }
  }
  return findings;
}

function worstPageState(page: PageReport, findings: readonly Finding[]): AnchorState {
  const severities = findings
    .filter((finding) => finding.page === page.path)
    .map((finding) => SEVERITY[finding.class]);
  return severities.length === 0 ? 'fresh' : severities.reduce(worse, 'fresh');
}

/** A report whose summary is computed the way runStatus computes it. */
function asReport(pages: PageReport[], findings: Finding[]): StatusReport {
  return {
    pages,
    summary: findingSummary(findings),
    checks: { anchors: 0, docLinks: 0, pages: pages.length },
    rippleBaseline: { available: false, source: 'none' },
  };
}

function gateSubsets(): Gate[] {
  const subsets: Gate[] = [];
  for (let mask = 0; mask < 1 << ALL_CLASSES.length; mask++) {
    subsets.push(ALL_CLASSES.filter((_, index) => mask & (1 << index)));
  }
  return subsets;
}

describe('the gate is a pure function of findings × gate (ADR-0009 §2)', () => {
  const random = mulberry32(0xc0de2d0c);
  const pick = <T>(items: readonly T[]): T => items[Math.floor(random() * items.length)];

  function generatedPages(): PageReport[] {
    const pages: PageReport[] = [];
    const pageCount = Math.floor(random() * 6);
    for (let pageIndex = 0; pageIndex < pageCount; pageIndex++) {
      const type: PageType = random() < 0.5 ? 'module' : 'howto';
      const path = `page-${pageIndex}.md`;
      const anchors = Array.from({ length: Math.floor(random() * 5) }, (_, anchorIndex) => {
        const roll = random();
        const symbol = `src/file-${pageIndex}.ts#symbol-${anchorIndex}`;
        if (roll < 0.5) return { symbol, state: 'fresh' as const, reason: '' as const, ripples: [], candidates: [], line: anchorIndex + 1 };
        if (roll < 0.62) return { symbol, state: 'drift' as const, reason: 'body changed' as const, ripples: [], candidates: [], line: anchorIndex + 1 };
        if (roll < 0.72) return { symbol, state: 'ripple' as const, reason: 'callee went stale' as const, ripples: [], candidates: [], line: anchorIndex + 1 };
        return random() < 0.7
          ? { symbol, state: 'broken' as const, reason: pick(['symbol gone', 'signature changed'] as const), ripples: [], candidates: [], line: anchorIndex + 1 }
          : { target: '../gone.ts', state: 'broken' as const, reason: 'invalid anchor title' as const, ripples: [], candidates: [], line: anchorIndex + 1 };
      });
      const links = Array.from({ length: Math.floor(random() * 3) }, (_, linkIndex) => ({
        target: `other-${linkIndex}.md`,
        resolved: `other-${linkIndex}.md`,
        state: (random() < 0.25 ? 'broken' : 'fresh') as 'broken' | 'fresh',
        reason: (random() < 0.25 ? 'doc link target missing' : '') as 'doc link target missing' | '',
        line: 10 + linkIndex,
      }));
      const missing = Array.from({ length: Math.floor(random() * 4) }, (_, missingIndex) => `src/file-${pageIndex}.ts#missing-${missingIndex}`);
      const structural = anchors.length === 0 && links.length === 0 && missing.length === 0 && random() < 0.4;
      const mixedStructural = anchors.length > 0 && random() < 0.08;
      const unindexed = structural || mixedStructural;
      const worst = [...anchors, ...links].map((check) => check.state).reduce(worse, 'fresh');
      const state = unindexed || missing.length > 0 ? 'broken' : worst;
      pages.push({
        path,
        type,
        state,
        anchors,
        links,
        missing,
        ...(unindexed ? { note: 'module directory not indexed: src' } : {}),
      });
    }
    return pages;
  }

  it('summary, exit tier and page state derive from the flat finding list', () => {
    for (let iteration = 0; iteration < 500; iteration++) {
      const pages = generatedPages();
      const findings = findingsOf(pages);
      const oracle = expectedFindings(pages);
      const report = asReport(pages, findings);

      expect(findings).toEqual(oracle);
      expect(report.summary).toEqual({
        broken: oracle.filter((f) => f.class === 'broken').length,
        drift: oracle.filter((f) => f.class === 'drift').length,
        ripple: oracle.filter((f) => f.class === 'ripple').length,
        missing: oracle.filter((f) => f.class === 'missing').length,
        unchecked: oracle.filter((f) => f.class === 'unchecked').length,
      });
      for (const gate of gateSubsets()) {
        const tier = gate.reduce((max, gateClass) =>
          oracle.some((finding) => finding.class === gateClass) ? Math.max(max, TIERS[gateClass]) : max, 0);
        expect(exitTier(report, gate)).toBe(tier);
      }
      for (const page of pages) {
        expect(page.state).toBe(worstPageState(page, findings));
      }
    }
  });

  it('pins the #46 shape: drift survives a broken page in summary and in the gate', () => {
    const page: PageReport = {
      path: 'module.md',
      type: 'module',
      state: 'broken',
      anchors: [{ symbol: 'src/greet.ts#greet', state: 'drift', reason: 'body changed', ripples: [], candidates: [], line: 3 }],
      links: [],
      missing: ['src/greet.ts#greeter'],
    };
    const findings = findingsOf([page]);
    const report = asReport([page], findings);
    expect(report.summary).toEqual({ broken: 0, drift: 1, ripple: 0, missing: 1, unchecked: 0 });
    expect(exitTier(report, ['drift'])).toBe(1);
    expect(exitTier(report, ['missing'])).toBe(2);
    expect(exitTier(report, ALL_CLASSES)).toBe(2);
  });

  it('pins the structural shapes: missing page file and unindexed module gate as broken', () => {
    const pages: PageReport[] = [
      { path: 'gone.md', type: 'howto', state: 'broken', anchors: [], links: [], missing: [], note: 'page file missing' },
      { path: 'empty.md', type: 'module', state: 'broken', anchors: [], links: [], missing: [], note: 'module directory not indexed: src' },
    ];
    const findings = findingsOf(pages);
    const report = asReport(pages, findings);
    expect(report.summary).toEqual({ broken: 2, drift: 0, ripple: 0, missing: 0, unchecked: 0 });
    expect(exitTier(report, ALL_CLASSES)).toBe(2);
    expect(exitTier(report, ['missing'])).toBe(0);
  });
});
