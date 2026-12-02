import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState } from 'react';
import { autoMatch, type MatchProposal } from '@reconcile/shared';
import { AccountPicker } from '../components/AccountPicker';
import { Card, Empty } from '../components/ui';
import { db } from '../db/local';
import { useAccount } from '../hooks/useAccount';
import { syncManager } from '../sync/manager';

export function Matching() {
  const { accountCode, fmt, actorId } = useAccount();
  const data = useLiveQuery(async () => ({
    lines: await db.lines.where('bankAccountCode').equals(accountCode).sortBy('date'),
    book: await db.book.where('bankAccountCode').equals(accountCode).sortBy('date'),
    matches: await db.matches.where('bankAccountCode').equals(accountCode).toArray(),
  }), [accountCode]);
  const [selL, setSelL] = useState<string[]>([]);
  const [selB, setSelB] = useState<string[]>([]);

  const lines = data?.lines ?? [];
  const book = data?.book ?? [];
  const proposals = useMemo(() => autoMatch(lines, book), [lines, book]);
  const openLines = lines.filter((l) => !l.matchId);
  const openBook = book.filter((b) => !b.matchId);
  const sumL = openLines.filter((l) => selL.includes(l.id)).reduce((a, l) => a + l.amount, 0);
  const sumB = openBook.filter((b) => selB.includes(b.id)).reduce((a, b) => a + b.amount, 0);

  const commit = async (rule: MatchProposal['rule'] | 'MANUAL', statementLineIds: string[], bookEntryIds: string[]) => {
    const id = crypto.randomUUID();
    const amount = lines.filter((l) => statementLineIds.includes(l.id)).reduce((a, l) => a + l.amount, 0);
    await db.transaction('rw', db.lines, db.book, db.matches, db.outbox, async () => {
      await db.matches.add({ id, bankAccountCode: accountCode, rule, amount, createdBy: actorId, _pending: 1 });
      for (const l of statementLineIds) await db.lines.update(l, { matchId: id });
      for (const b of bookEntryIds) await db.book.update(b, { matchId: id });
      await syncManager.enqueue('match', 'create', { id, bankAccountCode: accountCode, rule, statementLineIds, bookEntryIds }, { table: 'matches', id });
    });
  };

  const acceptAll = async () => {
    for (const p of proposals) await commit(p.rule, p.statementLineIds, p.bookEntryIds);
  };

  const undo = async (matchId: string) => {
    await db.transaction('rw', db.lines, db.book, db.matches, db.outbox, async () => {
      await db.lines.where('matchId').equals(matchId).modify({ matchId: null });
      await db.book.where('matchId').equals(matchId).modify({ matchId: null });
      await db.matches.delete(matchId);
      await syncManager.enqueue('match', 'undo', { matchId });
    });
  };

  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);
  const label = (ids: string[], src: Array<{ id: string; date: string; reference: string; amount: number }>) =>
    ids.map((id) => src.find((x) => x.id === id)).filter(Boolean).map((x) => `${x!.date} ${x!.reference} ${fmt(x!.amount)}`).join(' + ');

  return (
    <>
      <Card title={`Auto-match proposals (${proposals.length})`} actions={<div className="row"><AccountPicker />{proposals.length > 0 && <button className="primary" onClick={() => void acceptAll()}>Accept all</button>}</div>}>
        {proposals.length === 0 && <Empty>No confident proposals. Use manual matching below.</Empty>}
        <ul className="list">
          {proposals.map((p, i) => (
            <li key={i}>
              <div>
                <span className="tag">{p.rule}</span> <span className="tag tag-ok">score {p.score}</span>
                <p className="muted">Bank: {label(p.statementLineIds, lines)}</p>
                <p className="muted">Book: {label(p.bookEntryIds, book)}</p>
              </div>
              <button onClick={() => void commit(p.rule, p.statementLineIds, p.bookEntryIds)}>Accept</button>
            </li>
          ))}
        </ul>
      </Card>
      <Card title="Manual match">
        <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))' }}>
          <div>
            <h2>Bank lines ({openLines.length})</h2>
            {openLines.map((l) => (
              <label key={l.id} className="row" style={{ padding: '0.3rem 0' }}>
                <input type="checkbox" style={{ width: 'auto', minHeight: 0 }} checked={selL.includes(l.id)} onChange={() => toggle(selL, setSelL, l.id)} />
                {l.date} · {l.reference} · <strong>{fmt(l.amount)}</strong>
              </label>
            ))}
          </div>
          <div>
            <h2>Book entries ({openBook.length})</h2>
            {openBook.map((b) => (
              <label key={b.id} className="row" style={{ padding: '0.3rem 0' }}>
                <input type="checkbox" style={{ width: 'auto', minHeight: 0 }} checked={selB.includes(b.id)} onChange={() => toggle(selB, setSelB, b.id)} />
                {b.date} · {b.reference} · <strong>{fmt(b.amount)}</strong>
              </label>
            ))}
          </div>
        </div>
        <div className="row">
          <span>Bank {fmt(sumL)} · Book {fmt(sumB)} · Difference <strong className={sumL === sumB ? '' : 'error'}>{fmt(sumL - sumB)}</strong></span>
          <button
            className="primary"
            disabled={!selL.length || !selB.length || sumL !== sumB}
            onClick={() => void commit('MANUAL', selL, selB).then(() => { setSelL([]); setSelB([]); })}
          >
            Match selected
          </button>
        </div>
        {sumL !== sumB && selL.length > 0 && selB.length > 0 && <p className="muted">Record an ADJUSTMENT in the cash book for bank charges or interest, then include it.</p>}
      </Card>
      <Card title="Matched">
        {(data?.matches.length ?? 0) === 0 && <Empty>Nothing matched yet.</Empty>}
        <ul className="list">
          {data?.matches.map((m) => (
            <li key={m.id}>
              <span><span className="tag">{m.rule}</span> {fmt(m.amount)} · {m.createdBy}</span>
              <button className="danger" onClick={() => void undo(m.id)}>Unmatch</button>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
