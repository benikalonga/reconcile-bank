import { z } from 'zod';
import { codeSchema, idSchema, isoDateSchema } from './sync';

/**
 * Bank reconciliation rules shared by the browser (auto-match proposals, offline)
 * and the API (authoritative validation). Amounts are signed minor units:
 * positive = money into the bank account, negative = money out.
 */
export interface StatementLine {
  id: string;
  date: string;
  amount: number;
  reference: string;
  matchId?: string | null;
}

export interface BookEntry {
  id: string;
  date: string;
  amount: number;
  reference: string;
  matchId?: string | null;
}

export interface MatchProposal {
  rule: 'EXACT_REF' | 'AMOUNT_DATE' | 'GROUP_SUM';
  statementLineIds: string[];
  bookEntryIds: string[];
  score: number;
}

export interface MatchOptions {
  /** Max days between book date and bank date for amount-only matches. */
  dateWindowDays: number;
  /** Max number of book entries combined to explain a single bank line. */
  maxGroupSize: number;
}

export const DEFAULT_MATCH_OPTIONS: MatchOptions = { dateWindowDays: 5, maxGroupSize: 4 };

/** Upper-case, strip punctuation/whitespace and leading zeros of numeric tokens. */
export function normalizeRef(ref: string): string {
  return ref
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim()
    .split(' ')
    .map((t) => (/^\d+$/.test(t) ? t.replace(/^0+(?=\d)/, '') : t))
    .join('');
}

export function dayDiff(a: string, b: string): number {
  return Math.abs(Math.round((Date.parse(a + 'T00:00:00Z') - Date.parse(b + 'T00:00:00Z')) / 86_400_000));
}

/** Find up to maxSize entries whose amounts sum exactly to target (depth-first, smallest set first). */
export function findSubset(entries: BookEntry[], target: number, maxSize: number): BookEntry[] | null {
  const sorted = [...entries].sort((a, b) => Math.abs(b.amount) - Math.abs(a.amount));
  for (let size = 2; size <= Math.min(maxSize, sorted.length); size++) {
    const pick: BookEntry[] = [];
    const dfs = (start: number, remaining: number): boolean => {
      if (pick.length === size) return remaining === 0;
      for (let i = start; i < sorted.length; i++) {
        const e = sorted[i]!;
        if (Math.sign(e.amount) !== Math.sign(target)) continue;
        if (Math.abs(e.amount) > Math.abs(remaining)) continue;
        pick.push(e);
        if (dfs(i + 1, remaining - e.amount)) return true;
        pick.pop();
      }
      return false;
    };
    if (dfs(0, target)) return [...pick];
  }
  return null;
}

/**
 * Propose matches for unmatched items. Passes run from most to least certain and
 * every item is used at most once:
 *  1. EXACT_REF   - same amount and same normalised reference
 *  2. AMOUNT_DATE - same amount within the date window, and exactly one candidate on each side
 *  3. GROUP_SUM   - one bank line = several book entries (e.g. a deposit of several receipts)
 */
export function autoMatch(lines: StatementLine[], book: BookEntry[], opts: MatchOptions = DEFAULT_MATCH_OPTIONS): MatchProposal[] {
  const openLines = lines.filter((l) => !l.matchId);
  const openBook = book.filter((b) => !b.matchId);
  const usedL = new Set<string>();
  const usedB = new Set<string>();
  const out: MatchProposal[] = [];

  for (const l of openLines) {
    const ref = normalizeRef(l.reference);
    if (!ref) continue;
    const hit = openBook.find((b) => !usedB.has(b.id) && b.amount === l.amount && normalizeRef(b.reference) === ref);
    if (hit) {
      usedL.add(l.id);
      usedB.add(hit.id);
      out.push({ rule: 'EXACT_REF', statementLineIds: [l.id], bookEntryIds: [hit.id], score: 100 - Math.min(20, dayDiff(l.date, hit.date)) });
    }
  }

  for (const l of openLines) {
    if (usedL.has(l.id)) continue;
    const cands = openBook.filter((b) => !usedB.has(b.id) && b.amount === l.amount && dayDiff(b.date, l.date) <= opts.dateWindowDays);
    if (cands.length !== 1) continue;
    const b = cands[0]!;
    const rivals = openLines.filter((x) => !usedL.has(x.id) && x.amount === l.amount && dayDiff(b.date, x.date) <= opts.dateWindowDays);
    if (rivals.length !== 1) continue;
    usedL.add(l.id);
    usedB.add(b.id);
    out.push({ rule: 'AMOUNT_DATE', statementLineIds: [l.id], bookEntryIds: [b.id], score: 80 - dayDiff(l.date, b.date) * 5 });
  }

  for (const l of openLines) {
    if (usedL.has(l.id)) continue;
    const pool = openBook.filter((b) => !usedB.has(b.id) && b.date <= l.date && dayDiff(b.date, l.date) <= opts.dateWindowDays);
    const subset = findSubset(pool, l.amount, opts.maxGroupSize);
    if (!subset) continue;
    usedL.add(l.id);
    subset.forEach((b) => usedB.add(b.id));
    out.push({ rule: 'GROUP_SUM', statementLineIds: [l.id], bookEntryIds: subset.map((b) => b.id), score: 60 - subset.length * 5 });
  }
  return out;
}

/** Opening + movements must equal closing, and opening must continue the previous statement. */
export function validateStatement(previousClosing: number | null, opening: number, amounts: number[], closing: number): string | null {
  if (previousClosing !== null && previousClosing !== opening) return `Opening balance ${opening} does not continue previous closing ${previousClosing}`;
  const sum = amounts.reduce((a, b) => a + b, 0);
  if (opening + sum !== closing) return `Opening ${opening} + movements ${sum} ≠ closing ${closing}`;
  return null;
}

export interface ReconciliationSummary {
  bankBalance: number;
  bookBalance: number;
  /** Book receipts not yet on the statement (deposits in transit). */
  depositsInTransit: number;
  /** Book payments not yet on the statement (unpresented cheques/transfers). */
  unpresentedPayments: number;
  /** Bank lines with no book entry (charges, interest, unidentified receipts). */
  unrecordedBankItems: number;
  adjustedBank: number;
  adjustedBook: number;
  difference: number;
}

/** Classic two-sided reconciliation as of a date. */
export function reconcile(bankClosing: number, book: BookEntry[], lines: StatementLine[], asOf: string): ReconciliationSummary {
  const bookToDate = book.filter((b) => b.date <= asOf);
  const bookBalance = bookToDate.reduce((a, b) => a + b.amount, 0);
  const openBook = bookToDate.filter((b) => !b.matchId);
  const depositsInTransit = openBook.filter((b) => b.amount > 0).reduce((a, b) => a + b.amount, 0);
  const unpresentedPayments = openBook.filter((b) => b.amount < 0).reduce((a, b) => a + b.amount, 0);
  const unrecordedBankItems = lines.filter((l) => l.date <= asOf && !l.matchId).reduce((a, l) => a + l.amount, 0);
  const adjustedBank = bankClosing + depositsInTransit + unpresentedPayments;
  const adjustedBook = bookBalance + unrecordedBankItems;
  return { bankBalance: bankClosing, bookBalance, depositsInTransit, unpresentedPayments, unrecordedBankItems, adjustedBank, adjustedBook, difference: adjustedBank - adjustedBook };
}

/** Parse "date,amount,reference[,description]" CSV rows pasted from an e-banking export. */
export function parseStatementCsv(text: string, toMinor: (s: string) => number): Array<{ date: string; amount: number; reference: string; description: string }> {
  return text
    .split(/\r?\n/)
    .map((r) => r.trim())
    .filter((r) => r && !/^date[,;]/i.test(r))
    .map((row, i) => {
      const [date = '', amount = '', reference = '', ...rest] = row.split(/[,;]/).map((s) => s.trim());
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error(`Row ${i + 1}: date must be YYYY-MM-DD`);
      return { date, amount: toMinor(amount), reference: reference.slice(0, 60), description: rest.join(' ').slice(0, 120) };
    });
}

const refSchema = z.string().max(60);
export const statementImportSchema = z.object({
  id: idSchema,
  bankAccountCode: codeSchema,
  periodEnd: isoDateSchema,
  opening: z.number().int(),
  closing: z.number().int(),
  lines: z
    .array(z.object({ id: idSchema, date: isoDateSchema, amount: z.number().int().refine((n) => n !== 0, 'zero amount'), reference: refSchema, description: z.string().max(120) }))
    .min(1)
    .max(2000),
});

export const bookEntrySchema = z.object({
  id: idSchema,
  bankAccountCode: codeSchema,
  date: isoDateSchema,
  amount: z.number().int().refine((n) => n !== 0, 'zero amount'),
  reference: refSchema,
  kind: z.enum(['RECEIPT', 'PAYMENT', 'ADJUSTMENT']),
  memo: z.string().max(120).default(''),
}).refine((e) => e.kind === 'ADJUSTMENT' || (e.kind === 'RECEIPT') === e.amount > 0, {
  message: 'Receipts must be positive and payments negative',
  path: ['amount'],
});

export const matchCreateSchema = z.object({
  id: idSchema,
  bankAccountCode: codeSchema,
  rule: z.enum(['EXACT_REF', 'AMOUNT_DATE', 'GROUP_SUM', 'MANUAL']),
  statementLineIds: z.array(idSchema).min(1).max(20),
  bookEntryIds: z.array(idSchema).min(1).max(20),
});
