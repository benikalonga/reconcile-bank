import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { reconcile } from '@reconcile/shared';
import { AccountPicker } from '../components/AccountPicker';
import { Card, Empty, Field, PendingTag, Stat } from '../components/ui';
import { db } from '../db/local';
import { useAccount } from '../hooks/useAccount';
import { syncManager } from '../sync/manager';

export function Reconciliations() {
  const { accountCode, account, fmt, hasRole, actorId } = useAccount();
  const statements = useLiveQuery(() => db.statements.where('bankAccountCode').equals(accountCode).reverse().sortBy('periodEnd'), [accountCode], []);
  const [asOf, setAsOf] = useState('');
  const effective = asOf || statements[0]?.periodEnd || '';
  const data = useLiveQuery(async () => ({
    lines: await db.lines.where('bankAccountCode').equals(accountCode).toArray(),
    book: await db.book.where('bankAccountCode').equals(accountCode).toArray(),
    recons: await db.reconciliations.where('bankAccountCode').equals(accountCode).reverse().sortBy('asOf'),
  }), [accountCode]);
  const st = statements.find((s) => s.periodEnd === effective);
  const summary = useMemo(() => (st && data ? reconcile(st.closing, data.book, data.lines, effective) : null), [st, data, effective]);

  const prepare = async () => {
    const id = crypto.randomUUID();
    await db.reconciliations.add({ id, bankAccountCode: accountCode, asOf: effective, summary: summary!, status: 'PREPARED', preparedBy: actorId, approvedBy: null, _pending: 1 });
    await syncManager.enqueue('reconciliation', 'prepare', { id, bankAccountCode: accountCode, asOf: effective }, { table: 'reconciliations', id });
  };
  const approve = async (id: string) => {
    await db.reconciliations.update(id, { status: 'APPROVED', approvedBy: actorId, _pending: 1 });
    await syncManager.enqueue('reconciliation', 'approve', { id });
  };

  return (
    <>
      <Card title="Reconcile to statement" actions={<AccountPicker />}>
        <Field label="Statement end date">
          <select value={effective} onChange={(e) => setAsOf(e.target.value)}>
            {statements.map((s) => <option key={s.id} value={s.periodEnd}>{s.periodEnd}</option>)}
          </select>
        </Field>
        {!summary && <Empty>Import a statement first.</Empty>}
        {summary && (
          <>
            <div className="grid">
              <Stat label="Balance per bank" value={fmt(summary.bankBalance)} />
              <Stat label="+ Deposits in transit" value={fmt(summary.depositsInTransit)} />
              <Stat label="+ Unpresented payments" value={fmt(summary.unpresentedPayments)} />
              <Stat label="Adjusted bank" value={fmt(summary.adjustedBank)} />
              <Stat label="Balance per book" value={fmt(summary.bookBalance)} />
              <Stat label="+ Unrecorded bank items" value={fmt(summary.unrecordedBankItems)} />
              <Stat label="Adjusted book" value={fmt(summary.adjustedBook)} />
              <Stat label="Difference" value={fmt(summary.difference)} tone={summary.difference === 0 ? 'ok' : 'danger'} />
            </div>
            <p className="muted">
              Unrecorded bank items (fees, interest, unidentified receipts) must be recorded in the cash book and matched before the
              reconciliation can be locked. {account?.lockedUntil && `Locked until ${account.lockedUntil}.`}
            </p>
            <button className="primary" disabled={summary.difference !== 0 || summary.unrecordedBankItems !== 0 || (account?.lockedUntil ?? '') >= effective} onClick={() => void prepare()}>
              Prepare reconciliation
            </button>
          </>
        )}
      </Card>
      <Card title="History">
        {(data?.recons.length ?? 0) === 0 && <Empty>No reconciliations yet.</Empty>}
        <ul className="list">
          {data?.recons.map((r) => (
            <li key={r.id}>
              <div>
                <strong>{r.asOf}</strong> <span className={`tag ${r.status === 'APPROVED' ? 'tag-ok' : 'tag-warn'}`}>{r.status}</span> <PendingTag pending={r._pending} />
                <p className="muted">Prepared by {r.preparedBy}{r.approvedBy && ` · approved by ${r.approvedBy}`} · bank {fmt(r.summary.bankBalance)}</p>
              </div>
              {r.status === 'PREPARED' && hasRole('TREASURER') && r.preparedBy !== actorId && <button className="primary" onClick={() => void approve(r.id)}>Approve & lock</button>}
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
