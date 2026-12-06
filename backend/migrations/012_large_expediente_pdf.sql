-- Solo para bases existentes anteriores a este cambio. El esquema limpio ya lo incluye.
-- El PDF integrado puede superar 16 MiB al reunir los tres adjuntos permitidos.
-- Realizar respaldo previo y configurar max_allowed_packet=128M en el servidor.
ALTER TABLE contract_documents MODIFY COLUMN pdf_file LONGBLOB NOT NULL;
