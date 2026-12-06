-- Migración histórica. La ubicación de pago se retiró en 005; la ubicación vive en clients.
ALTER TABLE payments
  ADD COLUMN latitude DECIMAL(10,7) DEFAULT NULL AFTER amount,
  ADD COLUMN longitude DECIMAL(10,7) DEFAULT NULL AFTER latitude,
  ADD COLUMN location_accuracy_m DECIMAL(8,2) DEFAULT NULL AFTER longitude,
  ADD COLUMN location_captured_at DATETIME(6) DEFAULT NULL AFTER location_accuracy_m;

ALTER TABLE payment_items
  ADD UNIQUE KEY uq_payment_items_payment (payment_id);
