BEGIN;

ALTER TABLE public.orders
    ADD COLUMN total_amount NUMERIC(12,2),
    ADD COLUMN currency VARCHAR(3),
    ADD COLUMN created_at TIMESTAMPTZ;

COMMIT;
