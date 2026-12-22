-- Create subscription_fees table for managing subscription pricing
CREATE TABLE IF NOT EXISTS subscription_fees (
    id SERIAL PRIMARY KEY,
    name VARCHAR(100) NOT NULL,
    duration_days INTEGER NOT NULL,
    price DECIMAL(10,2) NOT NULL,
    description TEXT,
    created_at TIMESTAMP DEFAULT NOW(),
    updated_at TIMESTAMP DEFAULT NOW()
);

-- Prevent duplicate default plans on repeated migrations
CREATE UNIQUE INDEX IF NOT EXISTS idx_subscription_fees_name ON subscription_fees(name);

-- Insert default subscription plans
INSERT INTO subscription_fees (name, duration_days, price, description) VALUES
    ('Monthly', 30, 10.00, 'Standard monthly subscription'),
    ('Quarterly', 90, 25.00, '3 months subscription (17% off)'),
    ('Semi-Annual', 180, 45.00, '6 months subscription (25% off)'),
    ('Annual', 365, 85.00, '12 months subscription (29% off)')
ON CONFLICT DO NOTHING;
