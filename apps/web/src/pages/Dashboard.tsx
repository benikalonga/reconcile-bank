import { useLiveQuery } from 'dexie-react-hooks';
import { formatMinor } from '@reconcile/shared';
import { Card, Empty, Stat } from '../components/ui';
import { db } from '../db/local';
import { useScope } from '../hooks/useScope';

export function Dashboard() {
  const { code } = useScope();
  const rows = useLiveQuery(async () => {
    const accounts = await db.bankAccounts.where('companyCode').equals(code).sortBy('code');
    return Promise.all(
      accounts.map(async (a) => {
        const statements = await db.statements.where('bankAccountCode').equals(a.code).sortBy('periodEnd');
        const last = statements.at(-1);
        const book = await db.book.where('bankAccountCode').equals(a.code).toArray();
        const lines = await db.lines.where('bankAccountCode').equals(a.code).toArray();
        const openBook = book.filter((b) => !b.matchId);
        return {
          a,
          bank: last?.closing ?? 0,
          asOf: last?.periodEnd ?? '-',
          bookBalance: book.reduce((s, b) => s + b.amount, 0),
          inTransit: openBook.filter((b) => b.amount > 0).reduce((s, b) => s + b.amount, 0),
          unpresented: openBook.filter((b) => b.amount < 0).reduce((s, b) => s + b.amount, 0),
          openBank: lines.filter((l) => !l.matchId).length,
          openBook: openBook.length,
        };
      }),
    );
  }, [code], []);

  return (
    <>
      {rows.length === 0 && <Card><Empty>No bank accounts synced for {code} yet.</Empty></Card>}
      {rows.map((r) => {
        const fmt = (n: number) => formatMinor(n, r.a.currency);
        return (
          <Card key={r.a.code} title={`${r.a.code} · ${r.a.name}`}>
            <div className="grid">
              <Stat label={`Bank (statement ${r.asOf})`} value={fmt(r.bank)} />
              <Stat label="Book balance" value={fmt(r.bookBalance)} />
              <Stat label="Deposits in transit" value={fmt(r.inTransit)} tone={r.inTransit ? 'warn' : undefined} />
              <Stat label="Unpresented payments" value={fmt(r.unpresented)} tone={r.unpresented ? 'warn' : undefined} />
              <Stat label="Projected cleared balance" value={fmt(r.bank + r.inTransit + r.unpresented)} tone="ok" />
              <Stat label="Open items (bank / book)" value={`${r.openBank} / ${r.openBook}`} />
            </div>
            <p className="muted">Account {r.a.accountMask} · GL {r.a.glAccount} · locked until {r.a.lockedUntil ?? 'never reconciled'}</p>
          </Card>
        );
      })}
    </>
  );
}
