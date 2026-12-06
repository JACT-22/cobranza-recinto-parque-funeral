USE recinto_cobranza;

ALTER TABLE clients
  ADD COLUMN email VARCHAR(255) DEFAULT NULL AFTER phone,
  ADD COLUMN identification_type VARCHAR(40) DEFAULT NULL AFTER email,
  ADD COLUMN identification_number VARCHAR(80) DEFAULT NULL AFTER identification_type;

ALTER TABLE contracts
  ADD COLUMN beneficiary_name VARCHAR(140) DEFAULT NULL AFTER product_id,
  ADD COLUMN beneficiary_relationship VARCHAR(80) DEFAULT NULL AFTER beneficiary_name,
  ADD COLUMN beneficiary_phone VARCHAR(30) DEFAULT NULL AFTER beneficiary_relationship,
  ADD COLUMN lot_type VARCHAR(120) DEFAULT NULL AFTER beneficiary_phone,
  ADD COLUMN lot_code VARCHAR(80) DEFAULT NULL AFTER lot_type,
  ADD COLUMN sales_promoter VARCHAR(140) DEFAULT NULL AFTER lot_code,
  ADD COLUMN observations TEXT DEFAULT NULL AFTER sales_promoter;

CREATE TABLE contract_documents (
  id BIGINT NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  contract_id BIGINT NOT NULL,
  pdf_file MEDIUMBLOB NOT NULL,
  document_sha256 CHAR(64) NOT NULL,
  status ENUM('pendiente_firma','firmado') NOT NULL DEFAULT 'pendiente_firma',
  created_at DATETIME(6) NOT NULL,
  updated_at DATETIME(6) NOT NULL,
  PRIMARY KEY (id),
  UNIQUE KEY uq_contract_documents_uuid (uuid),
  UNIQUE KEY uq_contract_documents_contract (contract_id),
  CONSTRAINT fk_contract_documents_contract FOREIGN KEY (contract_id) REFERENCES contracts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;

CREATE TABLE contract_signatures (
  id BIGINT NOT NULL AUTO_INCREMENT,
  uuid CHAR(36) NOT NULL,
  contract_id BIGINT NOT NULL,
  signer_role ENUM('TITULAR') NOT NULL DEFAULT 'TITULAR',
  signer_name VARCHAR(140) NOT NULL,
  signature_png MEDIUMBLOB NOT NULL,
  signature_sha256 CHAR(64) NOT NULL,
  signed_pdf_sha256 CHAR(64) NOT NULL,
  signed_at DATETIME(6) NOT NULL,
  requester_ip VARCHAR(45) DEFAULT NULL,
  accepted_terms TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (id),
  UNIQUE KEY uq_contract_signatures_uuid (uuid),
  UNIQUE KEY uq_contract_signatures_contract_role (contract_id, signer_role),
  CONSTRAINT fk_contract_signatures_contract FOREIGN KEY (contract_id) REFERENCES contracts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_0900_ai_ci;
