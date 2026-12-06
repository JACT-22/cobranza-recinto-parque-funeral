USE recinto_cobranza;

ALTER TABLE contracts
  ADD COLUMN payment_frequency ENUM('cash','monthly','biweekly') NOT NULL DEFAULT 'monthly' AFTER installment_count;

UPDATE tickets_config
   SET header_address = 'Carretera Estatal Jiménez–Camargo km 77 S/N, Col. Tierra y Libertad, Jiménez, Chihuahua, C.P. 33984',
       updated_at = NOW(6)
 WHERE series = 'A';
