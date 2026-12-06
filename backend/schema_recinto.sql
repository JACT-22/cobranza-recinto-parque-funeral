SET NAMES utf8mb4;

-- Esquema limpio para la copia de Recinto Parque Funeral.
-- No contiene usuarios, clientes ni pagos de otros sistemas.
CREATE DATABASE IF NOT EXISTS recinto_cobranza
  CHARACTER SET utf8mb4 COLLATE utf8mb4_0900_ai_ci;
USE recinto_cobranza;

CREATE TABLE IF NOT EXISTS users (
  id BIGINT NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  name VARCHAR(120) NOT NULL,
  username VARCHAR(60) NOT NULL,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('COBRADOR','ASISTENTE','ADMIN','SUPERADMIN') NOT NULL,
  active TINYINT(1) DEFAULT 1,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_users_uuid (uuid),
  UNIQUE KEY uq_users_username (username)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS clients (
  id BIGINT NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  name VARCHAR(140) NOT NULL,
  contract_number VARCHAR(60) NOT NULL,
  phone VARCHAR(30) DEFAULT NULL,
  email VARCHAR(255) DEFAULT NULL,
  identification_type VARCHAR(40) DEFAULT NULL,
  identification_number VARCHAR(80) DEFAULT NULL,
  address VARCHAR(255) DEFAULT NULL,
  neighborhood VARCHAR(120) DEFAULT NULL,
  city VARCHAR(120) DEFAULT NULL,
  state VARCHAR(120) DEFAULT NULL,
  postal_code VARCHAR(12) DEFAULT NULL,
  latitude DECIMAL(10,7) DEFAULT NULL,
  longitude DECIMAL(10,7) DEFAULT NULL,
  location_accuracy_m DECIMAL(8,2) DEFAULT NULL,
  location_captured_at DATETIME(6) DEFAULT NULL,
  location_source ENUM('gps','manual') DEFAULT NULL,
  current_balance DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  collector_id BIGINT NOT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_clients_uuid (uuid),
  UNIQUE KEY uq_clients_contract_number (contract_number),
  KEY idx_clients_collector (collector_id),
  CONSTRAINT fk_clients_collector FOREIGN KEY (collector_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS tickets_config (
  id BIGINT NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  series VARCHAR(10) NOT NULL,
  current_number BIGINT NOT NULL DEFAULT 0,
  header_name VARCHAR(140) NOT NULL,
  header_rfc VARCHAR(255) DEFAULT NULL,
  header_address VARCHAR(255) DEFAULT NULL,
  header_phone VARCHAR(30) DEFAULT NULL,
  footer_legend VARCHAR(255) DEFAULT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_tickets_config_uuid (uuid),
  UNIQUE KEY uq_tickets_config_series (series)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS payments (
  id BIGINT NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  client_id BIGINT NOT NULL,
  collector_id BIGINT NOT NULL,
  amount DECIMAL(12,2) NOT NULL,
  notes VARCHAR(255) DEFAULT NULL,
  device_local_ts DATETIME(6) NOT NULL,
  server_ts DATETIME(6) NOT NULL,
  ticket_series VARCHAR(10) NOT NULL,
  ticket_number BIGINT NOT NULL,
  ticket_folio VARCHAR(30) GENERATED ALWAYS AS (CONCAT(ticket_series, '-', ticket_number)) STORED,
  sync_state ENUM('PENDING','SYNCED') DEFAULT 'SYNCED',
  origin ENUM('APP','WEB') DEFAULT 'APP',
  idempotency_key VARCHAR(64) NOT NULL,
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_payments_uuid (uuid),
  UNIQUE KEY uq_payments_ticket (ticket_series, ticket_number),
  UNIQUE KEY uq_payments_idempotency (idempotency_key),
  KEY idx_payments_client (client_id),
  KEY idx_payments_collector_ts (collector_id, server_ts),
  CONSTRAINT fk_payments_client FOREIGN KEY (client_id) REFERENCES clients (id),
  CONSTRAINT fk_payments_collector FOREIGN KEY (collector_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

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
  beneficiary_name VARCHAR(140) DEFAULT NULL,
  beneficiary_relationship VARCHAR(80) DEFAULT NULL,
  beneficiary_phone VARCHAR(30) DEFAULT NULL,
  lot_type VARCHAR(120) DEFAULT NULL,
  lot_code VARCHAR(80) DEFAULT NULL,
  sales_promoter VARCHAR(140) DEFAULT NULL,
  observations TEXT DEFAULT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  total_amount DECIMAL(12,2) NOT NULL,
  down_payment DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  installment_count SMALLINT UNSIGNED NOT NULL,
  payment_frequency ENUM('cash','monthly','biweekly') NOT NULL DEFAULT 'monthly',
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

CREATE TABLE IF NOT EXISTS contract_documents (
  id BIGINT NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  contract_id BIGINT NOT NULL,
  pdf_file LONGBLOB NOT NULL,
  document_sha256 CHAR(64) NOT NULL,
  status ENUM('pendiente_firma','firmado') NOT NULL DEFAULT 'pendiente_firma',
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_contract_documents_uuid (uuid),
  UNIQUE KEY uq_contract_documents_contract (contract_id),
  CONSTRAINT fk_contract_documents_contract FOREIGN KEY (contract_id) REFERENCES contracts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS contract_signatures (
  id BIGINT NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  contract_id BIGINT NOT NULL,
  signer_role ENUM('TITULAR','PROMOTOR') NOT NULL DEFAULT 'TITULAR',
  signer_name VARCHAR(140) NOT NULL,
  signature_png MEDIUMBLOB NOT NULL,
  signature_sha256 CHAR(64) NOT NULL,
  signed_pdf_sha256 CHAR(64) NOT NULL,
  signed_at DATETIME(6) NOT NULL,
  requester_ip VARCHAR(45) DEFAULT NULL,
  accepted_terms TINYINT(1) NOT NULL DEFAULT 0,
  accepted_privacy_notice TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  UNIQUE KEY uq_contract_signatures_uuid (uuid),
  UNIQUE KEY uq_contract_signatures_contract_role (contract_id, signer_role),
  CONSTRAINT fk_contract_signatures_contract FOREIGN KEY (contract_id) REFERENCES contracts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS expediente_revisions (
  id BIGINT NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  contract_id BIGINT NOT NULL,
  actor_user_id BIGINT NOT NULL,
  reason VARCHAR(1000) NOT NULL,
  action_metadata JSON NOT NULL,
  previous_pdf LONGBLOB NOT NULL,
  previous_pdf_sha256 CHAR(64) NOT NULL,
  previous_document_status ENUM('pendiente_firma','firmado') NOT NULL,
  previous_signatures JSON NOT NULL,
  previous_location JSON NOT NULL,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_expediente_revisions_uuid (uuid),
  KEY idx_expediente_revisions_contract (contract_id, created_at, id),
  CONSTRAINT fk_expediente_revisions_contract FOREIGN KEY (contract_id) REFERENCES contracts (id),
  CONSTRAINT fk_expediente_revisions_actor FOREIGN KEY (actor_user_id) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS client_documents (
  id BIGINT NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  client_id BIGINT NOT NULL,
  document_type ENUM('ine','proof_of_address') NOT NULL,
  document_side ENUM('front','back','single') NOT NULL DEFAULT 'single',
  file_name VARCHAR(255) NOT NULL,
  mime_type VARCHAR(100) NOT NULL,
  file_data MEDIUMBLOB NOT NULL,
  file_sha256 CHAR(64) NOT NULL,
  uploaded_by BIGINT NOT NULL,
  created_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_client_documents_slot (client_id, document_type, document_side),
  UNIQUE KEY uq_client_documents_uuid (uuid),
  KEY idx_client_documents_uploaded_by (uploaded_by),
  CONSTRAINT fk_client_documents_client FOREIGN KEY (client_id) REFERENCES clients (id),
  CONSTRAINT fk_client_documents_user FOREIGN KEY (uploaded_by) REFERENCES users (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS receivables (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  contract_id BIGINT DEFAULT NULL,
  installment_number SMALLINT UNSIGNED DEFAULT NULL,
  client_id BIGINT NOT NULL,
  agreement_code VARCHAR(64) DEFAULT NULL,
  concept VARCHAR(40) NOT NULL,
  product_name VARCHAR(160) NOT NULL,
  folio VARCHAR(64) DEFAULT NULL,
  issue_date DATE NOT NULL,
  due_date DATE NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'MXN',
  subtotal DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  tax DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  total DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  paid_amount DECIMAL(12,2) NOT NULL DEFAULT 0.00,
  status ENUM('pendiente','parcial','pagado','vencido','cancelado') NOT NULL DEFAULT 'pendiente',
  notes TEXT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  UNIQUE KEY uq_receivables_folio (folio),
  UNIQUE KEY uq_receivables_contract_installment (contract_id, installment_number),
  KEY idx_receivables_client (client_id),
  KEY idx_receivables_due (due_date),
  KEY idx_receivables_status (status),
  CONSTRAINT fk_receivables_client FOREIGN KEY (client_id) REFERENCES clients (id),
  CONSTRAINT fk_receivables_contract FOREIGN KEY (contract_id) REFERENCES contracts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE IF NOT EXISTS payment_items (
  id BIGINT UNSIGNED NOT NULL AUTO_INCREMENT,
  payment_id BIGINT NOT NULL,
  receivable_id BIGINT UNSIGNED NOT NULL,
  amount_applied DECIMAL(12,2) NOT NULL,
  created_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (id),
  KEY idx_payment_items_receivable (receivable_id),
  KEY idx_payment_items_payment (payment_id),
  UNIQUE KEY uq_payment_items_payment (payment_id),
  CONSTRAINT fk_payment_items_receivable FOREIGN KEY (receivable_id) REFERENCES receivables (id),
  CONSTRAINT fk_payment_items_payment FOREIGN KEY (payment_id) REFERENCES payments (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE OR REPLACE VIEW v_receivables_overdue AS
SELECT r.id, r.client_id, c.name AS client_name, c.contract_number,
       u.name AS collector_name, r.agreement_code, r.concept, r.product_name,
       r.folio, r.issue_date, r.due_date, r.currency, r.total, r.paid_amount,
       (r.total - r.paid_amount) AS balance,
       DATEDIFF(DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', 'America/Chihuahua')), r.due_date) AS days_past_due
FROM receivables r
JOIN clients c ON c.id = r.client_id
JOIN users u ON u.id = c.collector_id
WHERE r.due_date < DATE(CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', 'America/Chihuahua'))
  AND r.total > r.paid_amount
  AND r.status <> 'cancelado';

INSERT INTO tickets_config
  (uuid, series, current_number, header_name, header_rfc, header_address, header_phone, footer_legend, created_at, updated_at)
VALUES
  (UUID(), 'A', 0, 'RECINTO PARQUE FUNERAL', 'recintoparquefuneral.com.mx',
   'Carretera Estatal Jiménez–Camargo km 77 S/N, Col. Tierra y Libertad, Jiménez, Chihuahua, C.P. 33984', '+52 629 101 7230',
   'Gracias por su preferencia', NOW(6), NOW(6))
ON DUPLICATE KEY UPDATE series = VALUES(series);
