-- Ejecutar una sola vez después de la versión inicial de Recinto.
CREATE TABLE IF NOT EXISTS products (
  id BIGINT NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  code VARCHAR(40) NOT NULL,
  name VARCHAR(120) NOT NULL,
  price DECIMAL(12,2) NOT NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_products_uuid (uuid),
  UNIQUE KEY uq_products_code (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

INSERT INTO products (uuid, code, name, price, active, created_at, updated_at) VALUES
  (UUID(), 'ZONA-ROSAS', 'Zona Rosas', 10000.00, 1, NOW(6), NOW(6)),
  (UUID(), 'TRADICIONAL', 'Tradicional', 12000.00, 1, NOW(6), NOW(6)),
  (UUID(), 'PREFERENCIAL-2', 'Preferencial 2', 15000.00, 1, NOW(6), NOW(6)),
  (UUID(), 'PREFERENCIAL-1', 'Preferencial 1', 18000.00, 1, NOW(6), NOW(6))
ON DUPLICATE KEY UPDATE code = VALUES(code);

CREATE TABLE IF NOT EXISTS contracts (
  id BIGINT NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  client_id BIGINT NOT NULL,
  product_id BIGINT NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  total_amount DECIMAL(12,2) NOT NULL,
  down_payment DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  installment_count SMALLINT UNSIGNED NOT NULL,
  status ENUM('active','completed','cancelled') NOT NULL DEFAULT 'active',
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_contracts_uuid (uuid),
  UNIQUE KEY uq_contracts_client (client_id),
  KEY idx_contracts_product (product_id),
  CONSTRAINT fk_contracts_client FOREIGN KEY (client_id) REFERENCES clients (id),
  CONSTRAINT fk_contracts_product FOREIGN KEY (product_id) REFERENCES products (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

ALTER TABLE receivables
  ADD COLUMN contract_id BIGINT DEFAULT NULL AFTER id,
  ADD COLUMN installment_number SMALLINT UNSIGNED DEFAULT NULL AFTER contract_id,
  ADD UNIQUE KEY uq_receivables_contract_installment (contract_id, installment_number),
  ADD CONSTRAINT fk_receivables_contract FOREIGN KEY (contract_id) REFERENCES contracts (id);

CREATE TABLE IF NOT EXISTS payment_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  payment_id BIGINT NOT NULL,
  receivable_id BIGINT UNSIGNED NOT NULL,
  amount_applied DECIMAL(12,2) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_payment_items_receivable (receivable_id),
  KEY idx_payment_items_payment (payment_id),
  CONSTRAINT fk_payment_items_receivable FOREIGN KEY (receivable_id) REFERENCES receivables (id),
  CONSTRAINT fk_payment_items_payment FOREIGN KEY (payment_id) REFERENCES payments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE OR REPLACE VIEW v_receivables_overdue AS
SELECT r.id, r.contract_id, r.installment_number, r.client_id,
       c.name AS client_name, c.contract_number, u.name AS collector_name,
       r.agreement_code, r.concept, r.product_name, r.folio, r.issue_date,
       r.due_date, r.currency, r.total, r.paid_amount,
       (r.total - r.paid_amount) AS balance,
       DATEDIFF(CURDATE(), r.due_date) AS days_past_due
FROM receivables r
JOIN clients c ON c.id = r.client_id
JOIN users u ON u.id = c.collector_id
WHERE r.due_date < CURDATE()
  AND r.total > r.paid_amount
  AND r.status <> 'cancelado';
