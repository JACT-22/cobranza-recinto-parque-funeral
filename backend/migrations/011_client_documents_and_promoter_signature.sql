USE recinto_cobranza;

ALTER TABLE contract_signatures
  MODIFY COLUMN signer_role ENUM('TITULAR','PROMOTOR') NOT NULL DEFAULT 'TITULAR',
  ADD COLUMN accepted_privacy_notice TINYINT(1) NOT NULL DEFAULT 0 AFTER accepted_terms;

CREATE TABLE client_documents (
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
