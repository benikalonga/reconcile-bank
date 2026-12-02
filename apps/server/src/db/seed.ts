import { emit } from '../sync/engine';
import { pool, withTx } from './pool';

/** Placeholder company and bank accounts. Account numbers are never stored - only a mask placeholder. */
const COMPANY = { code: 'CO_001', name: 'ORG_NAME' };
const ACCOUNTS = [
  { code: 'BANK_USD_01', name: 'Operating account (USD)', currency: 'USD', glAccount: '521' },
  { code: 'BANK_CDF_01', name: 'Collections account (CDF)', currency: 'CDF', glAccount: '522' },
];

async function main(): Promise<void> {
  await withTx(async (conn) => {
    await conn.query('INSERT IGNORE INTO companies (code, name) VALUES (?, ?)', [COMPANY.code, COMPANY.name]);
    await emit(conn, [{ entity: 'company', id: COMPANY.code, scope: COMPANY.code, data: { id: COMPANY.code, ...COMPANY } }]);
    for (const a of ACCOUNTS) {
      await conn.query('INSERT IGNORE INTO bank_accounts (code, company_code, name, currency, gl_account) VALUES (?, ?, ?, ?, ?)', [a.code, COMPANY.code, a.name, a.currency, a.glAccount]);
      await emit(conn, [{ entity: 'bankAccount', id: a.code, scope: COMPANY.code, data: { id: a.code, ...a, companyCode: COMPANY.code, accountMask: 'BANK_ACCOUNT_NUMBER', lockedUntil: null } }]);
    }
  });
  console.log('Seed complete.');
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
