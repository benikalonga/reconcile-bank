import { describe, expect, it } from 'vitest';
import { autoMatch, findSubset, normalizeRef, parseStatementCsv, reconcile, validateStatement, type BookEntry, type StatementLine } from './recon';

describe('normalizeRef', () => {
  it('ignores punctuation, case and leading zeros', () => {
    expect(normalizeRef('chq #000123')).toBe('CHQ123');
    expect(normalizeRef('INV-0042/a')).toBe('INV42A');
  });
});

describe('autoMatch', () => {
  const lines: StatementLine[] = [
    { id: 'L1', date: '2026-03-02', amount: 50_000, reference: 'TRF INV-0042' },
    { id: 'L2', date: '2026-03-03', amount: -12_500, reference: 'CHQ 000777' },
    { id: 'L3', date: '2026-03-05', amount: 30_000, reference: 'DEPOSIT' },
    { id: 'L4', date: '2026-03-06', amount: -1_500, reference: 'BANK FEES' },
  ];
  const book: BookEntry[] = [
    { id: 'B1', date: '2026-03-01', amount: 50_000, reference: 'trf inv 42' },
    { id: 'B2', date: '2026-03-01', amount: -12_500, reference: 'cheque' },
    { id: 'B3', date: '2026-03-04', amount: 10_000, reference: 'R1' },
    { id: 'B4', date: '2026-03-04', amount: 20_000, reference: 'R2' },
    { id: 'B5', date: '2026-03-04', amount: 7_000, reference: 'R3' },
  ];

  it('runs exact, amount/date and group passes without reusing items', () => {
    const p = autoMatch(lines, book);
    expect(p.map((x) => x.rule)).toEqual(['EXACT_REF', 'AMOUNT_DATE', 'GROUP_SUM']);
    expect(p[2]!.bookEntryIds.sort()).toEqual(['B3', 'B4']);
    const used = p.flatMap((x) => x.bookEntryIds);
    expect(new Set(used).size).toBe(used.length);
  });

  it('refuses ambiguous amount-only matches', () => {
    const p = autoMatch(
      [{ id: 'L', date: '2026-03-02', amount: 100, reference: '' }],
      [
        { id: 'A', date: '2026-03-01', amount: 100, reference: 'x' },
        { id: 'B', date: '2026-03-02', amount: 100, reference: 'y' },
      ],
    );
    expect(p).toEqual([]);
  });

  it('ignores already matched items', () => {
    expect(autoMatch([{ ...lines[0]!, matchId: 'M' }], book)).toEqual([]);
  });
});

describe('findSubset', () => {
  it('finds the smallest combination', () => {
    const e = [10, 20, 30, 45].map((amount, i) => ({ id: String(i), date: '2026-01-01', amount, reference: '' }));
    expect(findSubset(e, 50, 3)!.map((x) => x.amount).sort((a, b) => a - b)).toEqual([20, 30]);
    expect(findSubset(e, 1, 3)).toBeNull();
  });
});

describe('statement checks', () => {
  it('validates continuity and arithmetic', () => {
    expect(validateStatement(1000, 1000, [500, -200], 1300)).toBeNull();
    expect(validateStatement(900, 1000, [500], 1500)).toMatch(/continue/);
    expect(validateStatement(null, 1000, [500], 1400)).toMatch(/≠/);
  });
});

describe('reconcile', () => {
  it('produces a zero difference when all timing items are explained', () => {
    const book: BookEntry[] = [
      { id: 'b1', date: '2026-03-01', amount: 100_000, reference: 'open', matchId: 'm0' },
      { id: 'b2', date: '2026-03-30', amount: 5_000, reference: 'dep', matchId: null },
      { id: 'b3', date: '2026-03-30', amount: -8_000, reference: 'chq', matchId: null },
    ];
    const lines: StatementLine[] = [
      { id: 'l1', date: '2026-03-01', amount: 100_000, reference: 'open', matchId: 'm0' },
      { id: 'l2', date: '2026-03-31', amount: -300, reference: 'fees', matchId: null },
    ];
    const s = reconcile(99_700, book, lines, '2026-03-31');
    expect(s.depositsInTransit).toBe(5_000);
    expect(s.unpresentedPayments).toBe(-8_000);
    expect(s.unrecordedBankItems).toBe(-300);
    expect(s.adjustedBank).toBe(96_700);
    expect(s.adjustedBook).toBe(96_700);
    expect(s.difference).toBe(0);
  });
});

describe('parseStatementCsv', () => {
  it('parses rows and skips the header', () => {
    const rows = parseStatementCsv('date,amount,ref,desc\n2026-03-01,12.50,ABC,Fee charge\n', (s) => Math.round(Number(s) * 100));
    expect(rows).toEqual([{ date: '2026-03-01', amount: 1250, reference: 'ABC', description: 'Fee charge' }]);
    expect(() => parseStatementCsv('01/03/2026,1,x', Number)).toThrow(/YYYY-MM-DD/);
  });
});
