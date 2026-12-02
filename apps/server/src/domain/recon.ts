import { z } from 'zod';
import {
  bookEntrySchema,
  codeSchema,
  idSchema,
  isoDateSchema,
  matchCreateSchema,
  reconcile,
  statementImportSchema,
  validateStatement,
} from '@reconcile/shared';
import { parseJson, type Conn } from '../db/pool';
import { DomainError, NotFoundError, invariant } from '../errors';
import type { RequestContext } from '../http/context';
import type { Change, CommandRegistry } from '../sync/engine';

const CLERK = 'TREASURY_CLERK';
const TREASURER = 'TREASURER';

function requireRole(ctx: RequestContext, ...roles: string[]): void {
  if (!roles.some((r) => ctx.roles.includes(r))) throw new DomainError(`Requires role ${roles.join(' or ')}`, 'FORBIDDEN');
}

/** Lock the bank account row and check the device may act for its company. */
async function lockAccount(conn: Conn, code: string, ctx: RequestContext) {
  const [acc] = await conn.query('SELECT * FROM bank_accounts WHERE code = ? FOR UPDATE', [code]);
  if (!acc) throw new NotFoundError(`Bank account ${code}`);
  if (!ctx.scopes.includes(acc.company_code)) throw new DomainError(`Device is not scoped to company ${acc.company_code}`, 'FORBIDDEN');
  return acc as { code: string; company_code: string; locked_until: string | null; next_statement_no: number };
}

function assertUnlocked(acc: { locked_until: string | null }, date: string): void {
  invariant(!acc.locked_until || date > acc.locked_until, `Period up to ${acc.locked_until} is reconciled and locked`);
}

const lineChange = (r: Record<string, unknown>, scope: string): Change => ({
  entity: 'statementLine', id: String(r.id), scope,
  data: { id: r.id, statementId: r.statement_id, bankAccountCode: r.bank_account_code, lineNo: Number(r.line_no), date: r.line_date, amount: Number(r.amount), reference: r.reference, description: r.description, matchId: r.match_id },
});
const bookChange = (r: Record<string, unknown>, scope: string): Change => ({
  entity: 'bookEntry', id: String(r.id), scope,
  data: { id: r.id, bankAccountCode: r.bank_account_code, date: r.entry_date, amount: Number(r.amount), reference: r.reference, kind: r.kind, memo: r.memo, matchId: r.match_id, createdBy: r.created_by },
});

async function rowsChanges(conn: Conn, table: 'statement_lines' | 'book_entries', ids: string[], scope: string): Promise<Change[]> {
  if (!ids.length) return [];
  const rows = await conn.query(`SELECT * FROM ${table} WHERE id IN (?)`, [ids]);
  return rows.map((r: Record<string, unknown>) => (table === 'statement_lines' ? lineChange(r, scope) : bookChange(r, scope)));
}

const undoSchema = z.object({ matchId: idSchema });
const prepareSchema = z.object({ id: idSchema, bankAccountCode: codeSchema, asOf: isoDateSchema });
const approveSchema = z.object({ id: idSchema });

export const reconCommands: CommandRegistry = {
  async 'bookEntry.record'(conn, raw, ctx) {
    requireRole(ctx, CLERK, TREASURER);
    const d = bookEntrySchema.parse(raw);
    const acc = await lockAccount(conn, d.bankAccountCode, ctx);
    assertUnlocked(acc, d.date);
    await conn.query(
      'INSERT INTO book_entries (id, bank_account_code, entry_date, amount, reference, kind, memo, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [d.id, d.bankAccountCode, d.date, d.amount, d.reference, d.kind, d.memo, ctx.actorId],
    );
    return rowsChanges(conn, 'book_entries', [d.id], acc.company_code);
  },

  async 'statement.import'(conn, raw, ctx) {
    requireRole(ctx, CLERK, TREASURER);
    const d = statementImportSchema.parse(raw);
    const acc = await lockAccount(conn, d.bankAccountCode, ctx);
    for (const l of d.lines) invariant(l.date <= d.periodEnd, `Line dated ${l.date} is after the statement end ${d.periodEnd}`);
    const [prev] = await conn.query('SELECT closing, period_end FROM statements WHERE bank_account_code = ? ORDER BY statement_no DESC LIMIT 1', [d.bankAccountCode]);
    if (prev) invariant(d.periodEnd > prev.period_end, `Statement must end after the previous one (${prev.period_end})`);
    const err = validateStatement(prev ? Number(prev.closing) : null, d.opening, d.lines.map((l) => l.amount), d.closing);
    if (err) throw new DomainError(err);
    const no = Number(acc.next_statement_no);
    await conn.query('UPDATE bank_accounts SET next_statement_no = next_statement_no + 1 WHERE code = ?', [d.bankAccountCode]);
    await conn.query('INSERT INTO statements (id, bank_account_code, statement_no, period_end, opening, closing, imported_by) VALUES (?, ?, ?, ?, ?, ?, ?)', [
      d.id, d.bankAccountCode, no, d.periodEnd, d.opening, d.closing, ctx.actorId,
    ]);
    let i = 1;
    for (const l of d.lines) {
      await conn.query(
        'INSERT INTO statement_lines (id, statement_id, bank_account_code, line_no, line_date, amount, reference, description) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        [l.id, d.id, d.bankAccountCode, i++, l.date, l.amount, l.reference, l.description],
      );
    }
    const statement: Change = {
      entity: 'statement', id: d.id, scope: acc.company_code,
      data: { id: d.id, bankAccountCode: d.bankAccountCode, statementNo: no, periodEnd: d.periodEnd, opening: d.opening, closing: d.closing, importedBy: ctx.actorId, lineCount: d.lines.length },
    };
    return [statement, ...(await rowsChanges(conn, 'statement_lines', d.lines.map((l) => l.id), acc.company_code))];
  },

  async 'match.create'(conn, raw, ctx) {
    requireRole(ctx, CLERK, TREASURER);
    const d = matchCreateSchema.parse(raw);
    const acc = await lockAccount(conn, d.bankAccountCode, ctx);
    const lines = await conn.query('SELECT * FROM statement_lines WHERE id IN (?) FOR UPDATE', [d.statementLineIds]);
    const book = await conn.query('SELECT * FROM book_entries WHERE id IN (?) FOR UPDATE', [d.bookEntryIds]);
    invariant(lines.length === d.statementLineIds.length && book.length === d.bookEntryIds.length, 'Some items no longer exist');
    for (const r of [...lines, ...book]) {
      invariant(r.bank_account_code === d.bankAccountCode, 'All items must belong to the same bank account');
      invariant(!r.match_id, 'An item is already matched (possibly from another device)');
    }
    const bankSum = lines.reduce((a: number, r: { amount: number }) => a + Number(r.amount), 0);
    const bookSum = book.reduce((a: number, r: { amount: number }) => a + Number(r.amount), 0);
    invariant(bankSum === bookSum, `Bank side ${bankSum} and book side ${bookSum} must be equal - record an adjustment for the difference`);
    for (const r of lines) assertUnlocked(acc, r.line_date);
    await conn.query('INSERT INTO matches (id, bank_account_code, rule, amount, created_by) VALUES (?, ?, ?, ?, ?)', [d.id, d.bankAccountCode, d.rule, bankSum, ctx.actorId]);
    await conn.query('UPDATE statement_lines SET match_id = ? WHERE id IN (?)', [d.id, d.statementLineIds]);
    await conn.query('UPDATE book_entries SET match_id = ? WHERE id IN (?)', [d.id, d.bookEntryIds]);
    const match: Change = { entity: 'match', id: d.id, scope: acc.company_code, data: { id: d.id, bankAccountCode: d.bankAccountCode, rule: d.rule, amount: bankSum, createdBy: ctx.actorId } };
    return [match, ...(await rowsChanges(conn, 'statement_lines', d.statementLineIds, acc.company_code)), ...(await rowsChanges(conn, 'book_entries', d.bookEntryIds, acc.company_code))];
  },

  async 'match.undo'(conn, raw, ctx) {
    requireRole(ctx, CLERK, TREASURER);
    const { matchId } = undoSchema.parse(raw);
    const [m] = await conn.query('SELECT * FROM matches WHERE id = ?', [matchId]);
    if (!m) throw new NotFoundError('Match');
    const acc = await lockAccount(conn, m.bank_account_code, ctx);
    const lines = await conn.query('SELECT id, line_date FROM statement_lines WHERE match_id = ? FOR UPDATE', [matchId]);
    for (const l of lines) assertUnlocked(acc, l.line_date);
    const book = await conn.query('SELECT id FROM book_entries WHERE match_id = ? FOR UPDATE', [matchId]);
    await conn.query('UPDATE statement_lines SET match_id = NULL WHERE match_id = ?', [matchId]);
    await conn.query('UPDATE book_entries SET match_id = NULL WHERE match_id = ?', [matchId]);
    await conn.query('DELETE FROM matches WHERE id = ?', [matchId]);
    return [
      { entity: 'match', id: matchId, op: 'delete', scope: acc.company_code, data: {} },
      ...(await rowsChanges(conn, 'statement_lines', lines.map((l: { id: string }) => l.id), acc.company_code)),
      ...(await rowsChanges(conn, 'book_entries', book.map((b: { id: string }) => b.id), acc.company_code)),
    ];
  },

  async 'reconciliation.prepare'(conn, raw, ctx) {
    requireRole(ctx, CLERK, TREASURER);
    const d = prepareSchema.parse(raw);
    const acc = await lockAccount(conn, d.bankAccountCode, ctx);
    assertUnlocked(acc, d.asOf);
    const [st] = await conn.query('SELECT closing FROM statements WHERE bank_account_code = ? AND period_end = ?', [d.bankAccountCode, d.asOf]);
    invariant(st, `No statement ends on ${d.asOf}; reconcile to a statement end date`);
    const book = (await conn.query('SELECT id, entry_date AS date, amount, reference, match_id AS matchId FROM book_entries WHERE bank_account_code = ?', [d.bankAccountCode]))
      .map((b: Record<string, unknown>) => ({ ...b, amount: Number(b.amount) }));
    const lines = (await conn.query('SELECT id, line_date AS date, amount, reference, match_id AS matchId FROM statement_lines WHERE bank_account_code = ?', [d.bankAccountCode]))
      .map((l: Record<string, unknown>) => ({ ...l, amount: Number(l.amount) }));
    const summary = reconcile(Number(st.closing), book, lines, d.asOf);
    invariant(summary.difference === 0, `Reconciliation does not balance (difference ${summary.difference})`);
    invariant(summary.unrecordedBankItems === 0, 'Record and match every bank-only item (fees, interest, unidentified receipts) first');
    await conn.query('DELETE FROM reconciliations WHERE bank_account_code = ? AND as_of = ? AND status = ?', [d.bankAccountCode, d.asOf, 'PREPARED']);
    await conn.query('INSERT INTO reconciliations (id, bank_account_code, as_of, summary, prepared_by) VALUES (?, ?, ?, ?, ?)', [d.id, d.bankAccountCode, d.asOf, JSON.stringify(summary), ctx.actorId]);
    return [{ entity: 'reconciliation', id: d.id, scope: acc.company_code, data: { id: d.id, bankAccountCode: d.bankAccountCode, asOf: d.asOf, summary, status: 'PREPARED', preparedBy: ctx.actorId, approvedBy: null } }];
  },

  async 'reconciliation.approve'(conn, raw, ctx) {
    requireRole(ctx, TREASURER);
    const { id } = approveSchema.parse(raw);
    const [r] = await conn.query('SELECT * FROM reconciliations WHERE id = ? FOR UPDATE', [id]);
    if (!r) throw new NotFoundError('Reconciliation');
    const acc = await lockAccount(conn, r.bank_account_code, ctx);
    invariant(r.status === 'PREPARED', 'Already approved');
    invariant(r.prepared_by !== ctx.actorId, 'Four-eyes rule: the preparer cannot approve');
    // Re-check: nothing may have changed since preparation.
    const book = (await conn.query('SELECT id, entry_date AS date, amount, reference, match_id AS matchId FROM book_entries WHERE bank_account_code = ?', [r.bank_account_code]))
      .map((b: Record<string, unknown>) => ({ ...b, amount: Number(b.amount) }));
    const lines = (await conn.query('SELECT id, line_date AS date, amount, reference, match_id AS matchId FROM statement_lines WHERE bank_account_code = ?', [r.bank_account_code]))
      .map((l: Record<string, unknown>) => ({ ...l, amount: Number(l.amount) }));
    const summary = reconcile(parseJson<{ bankBalance: number }>(r.summary).bankBalance, book, lines, r.as_of);
    const prepared = parseJson<Record<string, number>>(r.summary);
    const unchanged = (Object.keys(summary) as Array<keyof typeof summary>).every((k) => prepared[k] === summary[k]);
    invariant(unchanged, 'Items changed after preparation; prepare the reconciliation again');
    await conn.query("UPDATE reconciliations SET status = 'APPROVED', approved_by = ? WHERE id = ?", [ctx.actorId, id]);
    await conn.query('UPDATE bank_accounts SET locked_until = ? WHERE code = ?', [r.as_of, r.bank_account_code]);
    const [after] = await conn.query('SELECT * FROM bank_accounts WHERE code = ?', [r.bank_account_code]);
    return [
      { entity: 'reconciliation', id, scope: acc.company_code, data: { id, bankAccountCode: r.bank_account_code, asOf: r.as_of, summary, status: 'APPROVED', preparedBy: r.prepared_by, approvedBy: ctx.actorId } },
      { entity: 'bankAccount', id: after.code, scope: acc.company_code, data: { id: after.code, code: after.code, companyCode: after.company_code, name: after.name, currency: after.currency, accountMask: after.account_mask, glAccount: after.gl_account, lockedUntil: after.locked_until } },
    ];
  },
};
