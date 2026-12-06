-- Ejecutar una sola vez. Ubicación base del cliente, separada de los puntos de cobranza.
ALTER TABLE clients
  ADD COLUMN latitude DECIMAL(10,7) DEFAULT NULL AFTER city,
  ADD COLUMN longitude DECIMAL(10,7) DEFAULT NULL AFTER latitude,
  ADD COLUMN location_accuracy_m DECIMAL(8,2) DEFAULT NULL AFTER longitude,
  ADD COLUMN location_captured_at DATETIME(6) DEFAULT NULL AFTER location_accuracy_m;
