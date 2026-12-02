import { useLiveQuery } from 'dexie-react-hooks';
import { useState, type FormEvent } from 'react';
import { toMinor } from '@reconcile/shared';
import { AccountPicker } from '../components/AccountPicker';
import { Card, Empty, Field, PendingTag } from '../components/ui';
import { db, type BookEntryRow } from '../db/local';
import { useAccount } from '../hooks/useAccount';
import { syncManager } from '../sync/manager';

export function Cashbook() {
  const { accountCode, account, currency, fmt, actorId } = useAccount();
  const entries = useLiveQuery(() => db.book.where('bankAccountCode').equals(accountCode).reverse().sortBy('date'), [accountCode], []);
  const [f, setF] = useState({ kind: 'RECEIPT' as BookEntryRow['kind'], date: new Date().toISOString().slice(0, 10), amount: '', reference: '', memo: '' });
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    let amount: number;
    try {
      amount = Math.abs(toMinor(f.amount, currency));
    } catch {
      return setError('Invalid amount');
    }
    if (f.kind === 'PAYMENT') amount = -amount;
    if (f.kind === 'ADJUSTMENT' && f.amount.trim().startsWith('-')) amount = -amount;
    if (account?.lockedUntil && f.date <= account.lockedUntil) return setError(`Period up to ${account.lockedUntil} is locked`);
    const id = crypto.randomUUID();
    const data = { id, bankAccountCode: accountCode, date: f.date, amount, reference: f.reference, kind: f.kind, memo: f.memo };
    await db.transaction('rw', db.book, db.outbox, async () => {
      await db.book.add({ ...data, matchId: null, createdBy: actorId, _pending: 1 });
      await syncManager.enqueue('bookEntry', 'record', data, { table: 'book', id });
    });
    setF({ ...f, amount: '', reference: '', memo: '' });
  };

  return (
    <>
      <Card title="Record cash-book entry" actions={<AccountPicker />}>
        <form className="form" onSubmit={submit}>
          <div className="grid">
            <Field label="Type">
              <select value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value as BookEntryRow['kind'] })}>
                <option value="RECEIPT">Receipt (money in)</option>
                <option value="PAYMENT">Payment (money out)</option>
                <option value="ADJUSTMENT">Adjustment (fees, interest - signed)</option>
              </select>
            </Field>
            <Field label="Date"><input type="date" value={f.date} onChange={(e) => setF({ ...f, date: e.target.value })} required /></Field>
            <Field label={`Amount (${currency})`}><input inputMode="decimal" value={f.amount} onChange={(e) => setF({ ...f, amount: e.target.value })} required /></Field>
            <Field label="Reference" hint="Cheque no., transfer ref, invoice no."><input value={f.reference} onChange={(e) => setF({ ...f, reference: e.target.value })} maxLength={60} required /></Field>
          </div>
          <Field label="Memo"><input value={f.memo} onChange={(e) => setF({ ...f, memo: e.target.value })} maxLength={120} /></Field>
          <button className="primary" type="submit">Record</button>
          {error && <p className="error">{error}</p>}
        </form>
      </Card>
      <Card title="Cash book">
        {entries.length === 0 && <Empty>No entries.</Empty>}
        <table>
          <thead><tr><th>Date</th><th>Type</th><th>Reference</th><th className="num">Amount</th><th>Status</th></tr></thead>
          <tbody>
            {entries.map((b) => (
              <tr key={b.id}>
                <td>{b.date}</td><td>{b.kind}</td><td>{b.reference}</td><td className="num">{fmt(b.amount)}</td>
                <td>{b.matchId ? <span className="tag tag-ok">matched</span> : <span className="tag">open</span>} <PendingTag pending={b._pending} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
