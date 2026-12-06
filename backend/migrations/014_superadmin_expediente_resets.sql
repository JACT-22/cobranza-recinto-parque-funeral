-- Appends the new role without changing existing ENUM ordinals.
-- No accounts, credentials, payments or contracts are created or modified.
USE recinto_cobranza;

ALTER TABLE users MODIFY COLUMN role ENUM('COBRADOR','ASISTENTE','ADMIN','SUPERADMIN') NOT NULL;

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
