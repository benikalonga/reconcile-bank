import { useLiveQuery } from 'dexie-react-hooks';
import { useState, type FormEvent } from 'react';
import { parseStatementCsv, toMinor, validateStatement } from '@reconcile/shared';
import { AccountPicker } from '../components/AccountPicker';
import { Card, Empty, Field, PendingTag } from '../components/ui';
import { db } from '../db/local';
import { useAccount } from '../hooks/useAccount';
import { syncManager } from '../sync/manager';

export function Statements() {
  const { accountCode, currency, fmt, actorId } = useAccount();
  const statements = useLiveQuery(() => db.statements.where('bankAccountCode').equals(accountCode).reverse().sortBy('periodEnd'), [accountCode], []);
  const last = statements[0];
  const [f, setF] = useState({ periodEnd: '', opening: '', closing: '', csv: '' });
  const [msg, setMsg] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setMsg('');
    try {
      const rows = parseStatementCsv(f.csv, (s) => toMinor(s, currency));
      const opening = toMinor(f.opening, currency);
      const closing = toMinor(f.closing, currency);
      const err = validateStatement(last ? last.closing : null, opening, rows.map((r) => r.amount), closing);
      if (err) return setMsg(err);
      const id = crypto.randomUUID();
      const lines = rows.map((r) => ({ id: crypto.randomUUID(), ...r }));
      const data = { id, bankAccountCode: accountCode, periodEnd: f.periodEnd, opening, closing, lines };
      await db.transaction('rw', db.statements, db.lines, db.outbox, async () => {
        await db.statements.add({ id, bankAccountCode: accountCode, statementNo: null, periodEnd: f.periodEnd, opening, closing, importedBy: actorId, lineCount: lines.length, _pending: 1 });
        await db.lines.bulkAdd(lines.map((l, i) => ({ ...l, statementId: id, bankAccountCode: accountCode, lineNo: i + 1, matchId: null, _pending: 1 as const })));
        await syncManager.enqueue('statement', 'import', data, { table: 'statements', id });
      });
      setF({ periodEnd: '', opening: '', closing: '', csv: '' });
      setMsg(`Queued ${lines.length} line(s).`);
    } catch (err) {
      setMsg((err as Error).message);
    }
  };

  return (
    <>
      <Card title="Import statement" actions={<AccountPicker />}>
        <form className="form" onSubmit={submit}>
          <div className="grid">
            <Field label="Statement end date"><input type="date" value={f.periodEnd} onChange={(e) => setF({ ...f, periodEnd: e.target.value })} required /></Field>
            <Field label={`Opening (${currency})`} hint={last ? `Previous closing ${fmt(last.closing)}` : 'First statement'}>
              <input inputMode="decimal" value={f.opening} onChange={(e) => setF({ ...f, opening: e.target.value })} required />
            </Field>
            <Field label={`Closing (${currency})`}><input inputMode="decimal" value={f.closing} onChange={(e) => setF({ ...f, closing: e.target.value })} required /></Field>
          </div>
          <Field label="Lines (CSV)" hint="date,amount,reference,description - negative amounts are debits. Paste from your e-banking export.">
            <textarea rows={6} value={f.csv} onChange={(e) => setF({ ...f, csv: e.target.value })} placeholder={'2026-03-01,1500.00,TRF INV-42,Customer transfer\n2026-03-02,-25.00,FEES,Monthly fee'} required />
          </Field>
          <button className="primary" type="submit">Import</button>
          {msg && <p className="muted">{msg}</p>}
        </form>
      </Card>
      <Card title="Statements">
        {statements.length === 0 && <Empty>No statements for this account.</Empty>}
        <table>
          <thead><tr><th>No.</th><th>End</th><th className="num">Opening</th><th className="num">Closing</th><th className="num">Lines</th><th /></tr></thead>
          <tbody>
            {statements.map((s) => (
              <tr key={s.id}><td>{s.statementNo ?? '—'}</td><td>{s.periodEnd}</td><td className="num">{fmt(s.opening)}</td><td className="num">{fmt(s.closing)}</td><td className="num">{s.lineCount}</td><td><PendingTag pending={s._pending} /></td></tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}
