-- Solo para bases existentes; el esquema limpio ya contiene esta vista.
-- Comprobar antes de aplicar que la conversión devuelve una fecha y no NULL:
-- SELECT CONVERT_TZ(UTC_TIMESTAMP(), '+00:00', 'America/Chihuahua');
-- En la instalación de nube MySQL usa UTC y tiene cargadas las tablas de zonas horarias.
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
