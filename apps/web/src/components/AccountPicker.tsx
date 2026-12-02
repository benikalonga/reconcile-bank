import { useAccount } from '../hooks/useAccount';

export function AccountPicker() {
  const { accounts, accountCode, select } = useAccount();
  return (
    <select value={accountCode} onChange={(e) => select(e.target.value)} style={{ width: 'auto' }} aria-label="Bank account">
      {accounts.map((a) => (
        <option key={a.code} value={a.code}>{a.code} · {a.currency}</option>
      ))}
    </select>
  );
}
