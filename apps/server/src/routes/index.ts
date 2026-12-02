import { Router } from 'express';
import { z } from 'zod';
import { pool } from '../db/pool';
import { ah } from '../http/context';

export const domainRouter = Router();

/** Cash position per bank account: last statement balance, book balance and open items. */
domainRouter.get(
  '/reports/cash-position',
  ah(async (req, res) => {
    const { company } = z.object({ company: z.string().min(1) }).parse(req.query);
    const rows = await pool.query(
      `SELECT a.code, a.currency, a.locked_until,
              (SELECT closing FROM statements s WHERE s.bank_account_code = a.code ORDER BY statement_no DESC LIMIT 1) AS bank_balance,
              (SELECT period_end FROM statements s WHERE s.bank_account_code = a.code ORDER BY statement_no DESC LIMIT 1) AS bank_as_of,
              CAST(COALESCE((SELECT SUM(amount) FROM book_entries b WHERE b.bank_account_code = a.code), 0) AS SIGNED) AS book_balance,
              (SELECT COUNT(*) FROM book_entries b WHERE b.bank_account_code = a.code AND b.match_id IS NULL) AS open_book_items,
              (SELECT COUNT(*) FROM statement_lines l WHERE l.bank_account_code = a.code AND l.match_id IS NULL) AS open_bank_items
       FROM bank_accounts a WHERE a.company_code = ? ORDER BY a.code`,
      [company],
    );
    res.json({ company, rows });
  }),
);

/** Ageing of unmatched items: how long money has been "in transit". */
domainRouter.get(
  '/reports/open-items-ageing',
  ah(async (req, res) => {
    const { account, asOf } = z.object({ account: z.string().min(1), asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(req.query);
    const rows = await pool.query(
      `SELECT side,
              CASE WHEN age <= 7 THEN '0-7' WHEN age <= 30 THEN '8-30' WHEN age <= 90 THEN '31-90' ELSE '90+' END AS bucket,
              COUNT(*) AS items, CAST(SUM(amount) AS SIGNED) AS amount
       FROM (
         SELECT 'BOOK' AS side, DATEDIFF(?, entry_date) AS age, amount FROM book_entries WHERE bank_account_code = ? AND match_id IS NULL AND entry_date <= ?
         UNION ALL
         SELECT 'BANK', DATEDIFF(?, line_date), amount FROM statement_lines WHERE bank_account_code = ? AND match_id IS NULL AND line_date <= ?
       ) t GROUP BY side, bucket ORDER BY side, bucket`,
      [asOf, account, asOf, asOf, account, asOf],
    );
    res.json({ account, asOf, rows });
  }),
);
