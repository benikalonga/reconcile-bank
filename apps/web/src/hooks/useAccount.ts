import { useLiveQuery } from 'dexie-react-hooks';
import { useEffect, useState } from 'react';
import { formatMinor } from '@reconcile/shared';
import { db } from '../db/local';
import { useScope } from './useScope';

/** Company scope plus the bank account selected on this device (remembered locally). */
export function useAccount() {
  const scope = useScope();
  const accounts = useLiveQuery(() => db.bankAccounts.where('companyCode').equals(scope.code).sortBy('code'), [scope.code], []);
  const [code, setCode] = useState(() => localStorage.getItem('bank_account') ?? '');
  useEffect(() => {
    if (accounts.length && !accounts.some((a) => a.code === code)) setCode(accounts[0]!.code);
  }, [accounts, code]);
  const select = (c: string) => {
    localStorage.setItem('bank_account', c);
    setCode(c);
  };
  const account = accounts.find((a) => a.code === code);
  const currency = account?.currency ?? 'USD';
  return { ...scope, accounts, account, accountCode: code, select, currency, fmt: (n: number) => formatMinor(n, currency) };
}
