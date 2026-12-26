CREATE TABLE IF NOT EXISTS service_provider_types (
    id SERIAL PRIMARY KEY,
    name VARCHAR(120) NOT NULL,
    slug VARCHAR(140) NOT NULL UNIQUE,
    behavior VARCHAR(40) NOT NULL DEFAULT 'standard',
    is_active BOOLEAN NOT NULL DEFAULT TRUE,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

INSERT INTO service_provider_types (name, slug, behavior, is_active, sort_order)
VALUES
    ('Hair Dresser', 'hair-dresser', 'standard', TRUE, 1),
    ('Barber', 'barber', 'barber_variations', TRUE, 2)
ON CONFLICT (slug) DO NOTHING;

ALTER TABLE tenants
    ADD COLUMN IF NOT EXISTS service_provider_type_id INTEGER
    REFERENCES service_provider_types(id) ON DELETE SET NULL;

ALTER TABLE services
    ADD COLUMN IF NOT EXISTS service_group VARCHAR(255),
    ADD COLUMN IF NOT EXISTS variation_name VARCHAR(255);

CREATE INDEX IF NOT EXISTS idx_tenants_service_provider_type ON tenants(service_provider_type_id);
CREATE INDEX IF NOT EXISTS idx_services_group ON services(tenant_id, service_group);
