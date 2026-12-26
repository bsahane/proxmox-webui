-- Proxmox Web Client Database Schema
-- Auto-generated initialization script

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Auto-stop schedules table
CREATE TABLE IF NOT EXISTS autostop_schedules (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    vmid INTEGER NOT NULL,
    node_id INTEGER,
    node_slug TEXT NOT NULL DEFAULT 'primary',
    node_name VARCHAR(255) NOT NULL,
    vm_name VARCHAR(255) NOT NULL,
    vm_type VARCHAR(10) NOT NULL CHECK (vm_type IN ('qemu', 'lxc')),
    stop_at TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    created_by VARCHAR(255),
    status VARCHAR(20) DEFAULT 'pending' CHECK (status IN ('pending', 'executed', 'cancelled', 'failed')),
    executed_at TIMESTAMP WITH TIME ZONE,
    error_message TEXT
);

-- Only one pending schedule per machine on a registered Proxmox node; history rows may repeat.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_pending_node_schedule
    ON autostop_schedules (node_slug, vmid) WHERE status = 'pending';

-- Index for faster queries
CREATE INDEX IF NOT EXISTS idx_autostop_status ON autostop_schedules(status);
CREATE INDEX IF NOT EXISTS idx_autostop_stop_at ON autostop_schedules(stop_at);
CREATE INDEX IF NOT EXISTS idx_autostop_vmid ON autostop_schedules(vmid);

-- Frozen: runs only on a brand-new volume. The schema lives in backend/database/migrations/
-- (001_baseline.sql repeats the table above), applied on boot by initDatabase(). Don't edit this file.

-- Grant permissions
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO proxmox;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO proxmox;

-- Success message
DO $$
BEGIN
    RAISE NOTICE 'Proxmox Web Client database initialized successfully!';
END $$;

