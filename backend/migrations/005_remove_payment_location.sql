-- Ejecutar una sola vez después de 003_payment_location.sql.
-- La ubicación se conserva en la ficha del cliente, no en cada abono.
ALTER TABLE payments
  DROP COLUMN latitude,
  DROP COLUMN longitude,
  DROP COLUMN location_accuracy_m,
  DROP COLUMN location_captured_at;
