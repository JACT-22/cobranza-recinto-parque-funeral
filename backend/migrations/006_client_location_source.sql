-- Ejecutar una sola vez después de 004_client_location.sql.
ALTER TABLE clients
  ADD COLUMN location_source ENUM('gps','manual') DEFAULT NULL AFTER location_captured_at;
