-- Admin-configurable physical printer mode (USB CUPS vs direct network ESC/POS)
-- and network printer target stored on the singleton station row.
-- Expand-only: nullable columns so earlier releases ignore them.
ALTER TABLE station
  ADD COLUMN printer_mode TEXT
    CHECK (printer_mode IS NULL OR printer_mode IN ('cups', 'escpos')),
  ADD COLUMN printer_host TEXT,
  ADD COLUMN printer_port INTEGER
    CHECK (printer_port IS NULL OR (printer_port >= 1 AND printer_port <= 65535));
