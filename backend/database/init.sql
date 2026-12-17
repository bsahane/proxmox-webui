-- Proxmox Web Client Database Schema
-- Auto-generated initialization script

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

-- Auto-stop schedules table
CREATE TABLE IF NOT EXISTS autostop_schedules (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    vmid INTEGER NOT NULL,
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

-- Only one pending schedule per machine; history rows may repeat.
CREATE UNIQUE INDEX IF NOT EXISTS uniq_pending_schedule
    ON autostop_schedules (vmid, node_name) WHERE status = 'pending';

-- Index for faster queries
CREATE INDEX IF NOT EXISTS idx_autostop_status ON autostop_schedules(status);
CREATE INDEX IF NOT EXISTS idx_autostop_stop_at ON autostop_schedules(stop_at);
CREATE INDEX IF NOT EXISTS idx_autostop_vmid ON autostop_schedules(vmid);

-- User sessions table (for future use)
CREATE TABLE IF NOT EXISTS user_sessions (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    user_id VARCHAR(255) NOT NULL,
    session_token VARCHAR(512) NOT NULL UNIQUE,
    expires_at TIMESTAMP WITH TIME ZONE NOT NULL,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    last_accessed_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP,
    ip_address VARCHAR(45),
    user_agent TEXT
);

CREATE INDEX IF NOT EXISTS idx_sessions_token ON user_sessions(session_token);
CREATE INDEX IF NOT EXISTS idx_sessions_expires ON user_sessions(expires_at);

-- System logs table
CREATE TABLE IF NOT EXISTS system_logs (
    id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
    level VARCHAR(20) NOT NULL,
    message TEXT NOT NULL,
    context JSONB,
    created_at TIMESTAMP WITH TIME ZONE DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX IF NOT EXISTS idx_logs_level ON system_logs(level);
CREATE INDEX IF NOT EXISTS idx_logs_created_at ON system_logs(created_at);

-- Cleanup old logs automatically (keep last 30 days)
CREATE OR REPLACE FUNCTION cleanup_old_logs()
RETURNS void AS $$
BEGIN
    DELETE FROM system_logs 
    WHERE created_at < NOW() - INTERVAL '30 days';
END;
$$ LANGUAGE plpgsql;

-- Grant permissions
GRANT ALL PRIVILEGES ON ALL TABLES IN SCHEMA public TO proxmox;
GRANT ALL PRIVILEGES ON ALL SEQUENCES IN SCHEMA public TO proxmox;

-- Insert initial log entry
INSERT INTO system_logs (level, message, context) 
VALUES ('info', 'Database initialized successfully', jsonb_build_object('version', '3.0.0', 'timestamp', NOW()));

-- Success message
DO $$
BEGIN
    RAISE NOTICE 'Proxmox Web Client database initialized successfully!';
END $$;

