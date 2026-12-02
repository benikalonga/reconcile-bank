-- Bank reconciliation: bank accounts, statements, cash book, matches and signed-off reconciliations.

CREATE TABLE IF NOT EXISTS companies (
  code VARCHAR(32) NOT NULL PRIMARY KEY,
  name VARCHAR(120) NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS bank_accounts (
  code VARCHAR(32) NOT NULL PRIMARY KEY,
  company_code VARCHAR(32) NOT NULL,
  name VARCHAR(120) NOT NULL,
  currency CHAR(3) NOT NULL,
  -- Masked placeholder only (e.g. BANK_ACCOUNT_NUMBER); real numbers belong in your banking system.
  account_mask VARCHAR(40) NOT NULL DEFAULT 'BANK_ACCOUNT_NUMBER',
  gl_account VARCHAR(20) NOT NULL,
  locked_until DATE NULL,
  next_statement_no INT UNSIGNED NOT NULL DEFAULT 1,
  CONSTRAINT fk_bank_company FOREIGN KEY (company_code) REFERENCES companies (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS statements (
  id CHAR(36) NOT NULL PRIMARY KEY,
  bank_account_code VARCHAR(32) NOT NULL,
  statement_no INT UNSIGNED NOT NULL,
  period_end DATE NOT NULL,
  opening BIGINT NOT NULL,
  closing BIGINT NOT NULL,
  imported_by VARCHAR(64) NOT NULL,
  imported_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_statement_no (bank_account_code, statement_no),
  UNIQUE KEY uq_statement_end (bank_account_code, period_end),
  CONSTRAINT fk_statement_bank FOREIGN KEY (bank_account_code) REFERENCES bank_accounts (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS matches (
  id CHAR(36) NOT NULL PRIMARY KEY,
  bank_account_code VARCHAR(32) NOT NULL,
  rule ENUM('EXACT_REF','AMOUNT_DATE','GROUP_SUM','MANUAL') NOT NULL,
  amount BIGINT NOT NULL,
  created_by VARCHAR(64) NOT NULL,
  created_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  KEY idx_match_bank (bank_account_code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS statement_lines (
  id CHAR(36) NOT NULL PRIMARY KEY,
  statement_id CHAR(36) NOT NULL,
  bank_account_code VARCHAR(32) NOT NULL,
  line_no INT UNSIGNED NOT NULL,
  line_date DATE NOT NULL,
  amount BIGINT NOT NULL,
  reference VARCHAR(60) NOT NULL,
  description VARCHAR(120) NOT NULL,
  match_id CHAR(36) NULL,
  KEY idx_line_open (bank_account_code, match_id),
  CONSTRAINT fk_line_statement FOREIGN KEY (statement_id) REFERENCES statements (id),
  CONSTRAINT fk_line_match FOREIGN KEY (match_id) REFERENCES matches (id),
  CONSTRAINT chk_line_amount CHECK (amount <> 0)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS book_entries (
  id CHAR(36) NOT NULL PRIMARY KEY,
  bank_account_code VARCHAR(32) NOT NULL,
  entry_date DATE NOT NULL,
  amount BIGINT NOT NULL,
  reference VARCHAR(60) NOT NULL,
  kind ENUM('RECEIPT','PAYMENT','ADJUSTMENT') NOT NULL,
  memo VARCHAR(120) NOT NULL DEFAULT '',
  match_id CHAR(36) NULL,
  created_by VARCHAR(64) NOT NULL,
  KEY idx_book_open (bank_account_code, match_id),
  CONSTRAINT fk_book_bank FOREIGN KEY (bank_account_code) REFERENCES bank_accounts (code),
  CONSTRAINT fk_book_match FOREIGN KEY (match_id) REFERENCES matches (id),
  CONSTRAINT chk_book_sign CHECK ((kind = 'RECEIPT' AND amount > 0) OR (kind = 'PAYMENT' AND amount < 0) OR (kind = 'ADJUSTMENT' AND amount <> 0))
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS reconciliations (
  id CHAR(36) NOT NULL PRIMARY KEY,
  bank_account_code VARCHAR(32) NOT NULL,
  as_of DATE NOT NULL,
  summary JSON NOT NULL,
  status ENUM('PREPARED','APPROVED') NOT NULL DEFAULT 'PREPARED',
  prepared_by VARCHAR(64) NOT NULL,
  approved_by VARCHAR(64) NULL,
  UNIQUE KEY uq_recon (bank_account_code, as_of),
  CONSTRAINT fk_recon_bank FOREIGN KEY (bank_account_code) REFERENCES bank_accounts (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
