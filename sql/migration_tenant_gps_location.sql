-- Non-destructive migration: store optional GPS coordinates alongside written street address for salons
ALTER TABLE tenants
    ADD COLUMN IF NOT EXISTS latitude DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS longitude DOUBLE PRECISION;
