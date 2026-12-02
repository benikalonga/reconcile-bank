import type { Table } from 'dexie';
import type { ReconciliationSummary } from '@reconcile/shared';
import { BASE_STORES, BaseDb, type Pending } from './base';

export type Currency = 'USD' | 'CDF' | 'EUR' | 'XAF';
export interface Company { id: string; code: string; name: string }
export interface BankAccount { id: string; code: string; companyCode: string; name: string; currency: Currency; accountMask: string; glAccount: string; lockedUntil: string | null }
export interface Statement extends Pending { id: string; bankAccountCode: string; statementNo: number | null; periodEnd: string; opening: number; closing: number; importedBy: string; lineCount: number }
export interface StatementLineRow extends Pending { id: string; statementId: string; bankAccountCode: string; lineNo: number; date: string; amount: number; reference: string; description: string; matchId: string | null }
export interface BookEntryRow extends Pending { id: string; bankAccountCode: string; date: string; amount: number; reference: string; kind: 'RECEIPT' | 'PAYMENT' | 'ADJUSTMENT'; memo: string; matchId: string | null; createdBy: string }
export interface Match extends Pending { id: string; bankAccountCode: string; rule: string; amount: number; createdBy: string }
export interface Reconciliation extends Pending { id: string; bankAccountCode: string; asOf: string; summary: ReconciliationSummary; status: 'PREPARED' | 'APPROVED'; preparedBy: string; approvedBy: string | null }

class ReconDb extends BaseDb {
  declare companies: Table<Company, string>;
  declare bankAccounts: Table<BankAccount, string>;
  declare statements: Table<Statement, string>;
  declare lines: Table<StatementLineRow, string>;
  declare book: Table<BookEntryRow, string>;
  declare matches: Table<Match, string>;
  declare reconciliations: Table<Reconciliation, string>;

  constructor() {
    super('reconcile');
    this.version(1).stores({
      ...BASE_STORES,
      companies: 'id',
      bankAccounts: 'id, companyCode',
      statements: 'id, bankAccountCode, periodEnd',
      lines: 'id, bankAccountCode, statementId, matchId, date',
      book: 'id, bankAccountCode, matchId, date',
      matches: 'id, bankAccountCode',
      reconciliations: 'id, bankAccountCode, asOf',
    });
  }
}

export const db = new ReconDb();

export const ENTITY_TABLES: Record<string, string> = {
  company: 'companies',
  bankAccount: 'bankAccounts',
  statement: 'statements',
  statementLine: 'lines',
  bookEntry: 'book',
  match: 'matches',
  reconciliation: 'reconciliations',
};
