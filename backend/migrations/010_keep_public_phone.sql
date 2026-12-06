USE recinto_cobranza;

UPDATE tickets_config
   SET header_phone = '+52 629 101 7230',
       updated_at = NOW(6)
 WHERE series = 'A';
