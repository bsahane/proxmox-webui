import { useState, useEffect, FormEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { Server, User, Lock, Shield, AlertCircle } from 'lucide-react';
import { useAuthStore } from '@/stores/auth-store';
import { proxmoxApi } from '@/services/proxmox-api';
import type { RealmData } from '@/types/proxmox';

export default function Login() {
  const navigate = useNavigate();
  const { login, isAuthenticated, isLoading, error, clearError } = useAuthStore();

  // Form state
  const [server, setServer] = useState('');
  const [port, setPort] = useState('8006');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [realm, setRealm] = useState('');
  const [otp, setOtp] = useState('');
  const [skipSSL, setSkipSSL] = useState(false);
  const [rememberCredentials, setRememberCredentials] = useState(false);
  const [showOTP, setShowOTP] = useState(false);

  // Realms state
  const [realms, setRealms] = useState<RealmData[]>([]);
  const [realmsLoading, setRealmsLoading] = useState(false);
  const [serverValid, setServerValid] = useState(false);

  // Load saved credentials
  useEffect(() => {
    const saved = localStorage.getItem('proxmox_credentials');
    if (saved) {
      try {
        const creds = JSON.parse(saved);
        setServer(creds.server || '');
        setPort(creds.port || '8006');
        setUsername(creds.username || '');
        setSkipSSL(creds.skipSSL || false);
        setRememberCredentials(true);
      } catch (e) {
        console.error('Failed to load credentials:', e);
      }
    }
  }, []);

  // Redirect if already authenticated
  useEffect(() => {
    if (isAuthenticated) {
      navigate('/dashboard');
    }
  }, [isAuthenticated, navigate]);

  // Check server and fetch realms
  const handleCheckServer = async () => {
    if (!server || !port) {
      return;
    }

    setRealmsLoading(true);
    clearError();

    try {
      proxmoxApi.initialize(server, port, skipSSL);
      const fetchedRealms = await proxmoxApi.getRealms();
      setRealms(fetchedRealms);
      setServerValid(true);
      
      // Auto-select first realm if available
      if (fetchedRealms.length > 0 && !realm) {
        setRealm(fetchedRealms[0].realm);
      }
    } catch (err: any) {
      setServerValid(false);
      setRealms([]);
    } finally {
      setRealmsLoading(false);
    }
  };

  // Handle login
  const handleLogin = async (e: FormEvent) => {
    e.preventDefault();
    clearError();

    if (!serverValid) {
      return;
    }

    try {
      await login(server, port, username, password, realm, skipSSL, otp || undefined);
      
      // Save credentials if remember is checked
      if (rememberCredentials) {
        localStorage.setItem('proxmox_credentials', JSON.stringify({
          server,
          port,
          username,
          skipSSL,
        }));
      } else {
        localStorage.removeItem('proxmox_credentials');
      }

      navigate('/dashboard');
    } catch (err: any) {
      if (err.message === 'TOTP_REQUIRED') {
        setShowOTP(true);
      }
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-proxmox-500 to-proxmox-700 px-4">
      <div className="max-w-md w-full">
        {/* Logo/Header */}
        <div className="text-center mb-8">
          <div className="inline-flex items-center justify-center w-20 h-20 bg-white rounded-full shadow-lg mb-4">
            <Server className="w-10 h-10 text-proxmox-600" />
          </div>
          <h1 className="text-3xl font-bold text-white mb-2">Proxmox Web Client</h1>
          <p className="text-proxmox-100">Manage your virtual infrastructure</p>
        </div>

        {/* Login Form */}
        <div className="card p-8">
          <form onSubmit={handleLogin} className="space-y-6">
            {/* Server Configuration */}
            <div className="space-y-4 pb-4 border-b border-gray-200 dark:border-gray-700">
              <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Server Connection</h2>
              
              <div>
                <label className="label">
                  <Server className="w-4 h-4 inline mr-1" />
                  Server Address
                </label>
                <input
                  type="text"
                  className="input"
                  placeholder="proxmox.example.com"
                  value={server}
                  onChange={(e) => {
                    setServer(e.target.value);
                    setServerValid(false);
                  }}
                  required
                />
              </div>

              <div>
                <label className="label">Port</label>
                <input
                  type="text"
                  className="input"
                  placeholder="8006"
                  value={port}
                  onChange={(e) => {
                    setPort(e.target.value);
                    setServerValid(false);
                  }}
                  required
                />
              </div>

              <div className="flex items-center">
                <input
                  type="checkbox"
                  id="skipSSL"
                  className="w-4 h-4 text-proxmox-600 border-gray-300 rounded focus:ring-proxmox-500"
                  checked={skipSSL}
                  onChange={(e) => {
                    setSkipSSL(e.target.checked);
                    setServerValid(false);
                  }}
                />
                <label htmlFor="skipSSL" className="ml-2 text-sm text-gray-700 dark:text-gray-300">
                  Skip SSL Verification (Self-signed certs)
                </label>
              </div>

              <button
                type="button"
                onClick={handleCheckServer}
                disabled={realmsLoading || !server || !port}
                className="btn btn-secondary w-full"
              >
                {realmsLoading ? 'Checking...' : serverValid ? 'Server Connected ✓' : 'Check Server Connection'}
              </button>
            </div>

            {/* Credentials */}
            {serverValid && realms.length > 0 && (
              <div className="space-y-4">
                <h2 className="text-lg font-semibold text-gray-900 dark:text-white">Credentials</h2>

                <div>
                  <label className="label">Realm</label>
                  <select
                    className="input"
                    value={realm}
                    onChange={(e) => setRealm(e.target.value)}
                    required
                  >
                    {realms.map((r) => (
                      <option key={r.realm} value={r.realm}>
                        {r.realm} {r.comment ? `- ${r.comment}` : ''}
                      </option>
                    ))}
                  </select>
                </div>

                <div>
                  <label className="label">
                    <User className="w-4 h-4 inline mr-1" />
                    Username
                  </label>
                  <input
                    type="text"
                    className="input"
                    placeholder="root"
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    required
                  />
                </div>

                <div>
                  <label className="label">
                    <Lock className="w-4 h-4 inline mr-1" />
                    Password
                  </label>
                  <input
                    type="password"
                    className="input"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    required
                  />
                </div>

                {showOTP && (
                  <div>
                    <label className="label">
                      <Shield className="w-4 h-4 inline mr-1" />
                      Two-Factor Code (TOTP)
                    </label>
                    <input
                      type="text"
                      className="input"
                      placeholder="123456"
                      value={otp}
                      onChange={(e) => setOtp(e.target.value)}
                      maxLength={6}
                      autoFocus
                    />
                  </div>
                )}

                <div className="flex items-center">
                  <input
                    type="checkbox"
                    id="remember"
                    className="w-4 h-4 text-proxmox-600 border-gray-300 rounded focus:ring-proxmox-500"
                    checked={rememberCredentials}
                    onChange={(e) => setRememberCredentials(e.target.checked)}
                  />
                  <label htmlFor="remember" className="ml-2 text-sm text-gray-700 dark:text-gray-300">
                    Remember credentials (not password)
                  </label>
                </div>

                {error && (
                  <div className="flex items-center gap-2 p-3 bg-red-50 dark:bg-red-900/20 text-red-700 dark:text-red-400 rounded-lg">
                    <AlertCircle className="w-5 h-5 flex-shrink-0" />
                    <span className="text-sm">{error}</span>
                  </div>
                )}

                <button
                  type="submit"
                  disabled={isLoading}
                  className="btn btn-primary w-full text-lg py-3"
                >
                  {isLoading ? 'Logging in...' : 'Login'}
                </button>
              </div>
            )}
          </form>
        </div>

        {/* Footer */}
        <div className="mt-6 text-center text-proxmox-100 text-sm">
          <p>Proxmox Web Client v2.0.0</p>
          <p className="mt-1">Built with React + TypeScript</p>
        </div>
      </div>
    </div>
  );
}

