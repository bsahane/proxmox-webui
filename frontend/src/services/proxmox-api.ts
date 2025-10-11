import axios, { AxiosInstance } from 'axios';
import Cookies from 'js-cookie';
import type {
  RealmData,
  DataTicket,
  ServerInfo,
  NodeData,
  MachineData,
  ProxmoxApiResponse,
  LoginRequest,
  TotpChallengeRequest,
} from '@/types/proxmox';

class ProxmoxApiClient {
  private httpClient: AxiosInstance | null = null;
  private ticket: DataTicket | null = null;
  private serverInfo: ServerInfo | null = null;

  /**
   * Initialize the API client with server connection details
   */
  initialize(server: string, port: string, skipSSL: boolean = false) {
    this.serverInfo = {
      server,
      port,
      skipSSL,
    };

    // Always use relative URLs to leverage the proxy (Vite proxy in dev, Nginx proxy in production)
    // This avoids CORS issues and SSL certificate problems
    const baseURL = '/api2/json/';

    console.log('API Client initialized:', { baseURL, server, port });

    this.httpClient = axios.create({
      baseURL,
      timeout: 30000,
      withCredentials: true, // Allow sending cookies automatically
      headers: {
        'Content-Type': 'application/json',
      },
    });

    // Request interceptor to add authentication
    this.httpClient.interceptors.request.use(
      (config) => {
        if (this.ticket) {
          // Set auth cookie using js-cookie (browser will send it automatically)
          Cookies.set('PVEAuthCookie', this.ticket.ticket, { 
            path: '/',
            sameSite: 'lax'
          });
          // CSRF token for non-GET requests
          if (config.method !== 'get') {
            config.headers['CSRFPreventionToken'] = this.ticket.CSRFPreventionToken;
          }
        }
        return config;
      },
      (error) => Promise.reject(error)
    );

    // Response interceptor for error handling
    this.httpClient.interceptors.response.use(
      (response) => response,
      (error) => {
        if (error.response?.status === 401) {
          // Token expired - clear session
          this.clearSession();
        }
        return Promise.reject(error);
      }
    );
  }

  /**
   * Get available authentication realms
   */
  async getRealms(): Promise<RealmData[]> {
    if (!this.httpClient) {
      throw new Error('API client not initialized');
    }

    try {
      const response = await this.httpClient.get<ProxmoxApiResponse<RealmData[]>>(
        'access/domains'
      );
      return response.data.data;
    } catch (error) {
      console.error('Failed to fetch realms:', error);
      throw new Error('Unable to connect to Proxmox server. Please check your settings.');
    }
  }

  /**
   * Login to Proxmox with username/password
   */
  async login(username: string, password: string, realm: string, otp?: string): Promise<boolean> {
    if (!this.httpClient) {
      throw new Error('API client not initialized');
    }

    try {
      const loginData: LoginRequest = {
        username,
        password,
        realm,
      };

      const response = await this.httpClient.post<ProxmoxApiResponse<DataTicket>>(
        'access/ticket',
        loginData
      );

      const ticketData = response.data.data;

      // Check if TOTP is required
      if (ticketData.ticket.includes('PVE:!tfa!')) {
        if (!otp) {
          throw new Error('TOTP_REQUIRED');
        }
        // Perform TOTP challenge
        return await this.totpChallenge(ticketData.username, otp, ticketData.ticket);
      }

      // Store ticket
      this.ticket = ticketData;
      this.saveSession();
      return true;
    } catch (error: any) {
      if (error.message === 'TOTP_REQUIRED') {
        throw error;
      }
      console.error('Login failed:', error);
      throw new Error('Login failed. Please check your credentials.');
    }
  }

  /**
   * Handle TOTP challenge for 2FA
   */
  private async totpChallenge(username: string, otpCode: string, tfaChallenge: string): Promise<boolean> {
    if (!this.httpClient) {
      throw new Error('API client not initialized');
    }

    try {
      const otpData: TotpChallengeRequest = {
        username,
        password: `totp:${otpCode}`,
        'tfa-challenge': tfaChallenge,
      };

      const response = await this.httpClient.post<ProxmoxApiResponse<DataTicket>>(
        'access/ticket',
        otpData
      );

      this.ticket = response.data.data;
      this.saveSession();
      return true;
    } catch (error) {
      console.error('TOTP challenge failed:', error);
      throw new Error('Invalid TOTP code. Please try again.');
    }
  }

  /**
   * Renew authentication ticket
   */
  async renewTicket(): Promise<void> {
    if (!this.ticket || !this.httpClient) {
      throw new Error('No active session');
    }

    try {
      const response = await this.httpClient.post<ProxmoxApiResponse<DataTicket>>(
        'access/ticket',
        {
          username: this.ticket.username,
          password: this.ticket.ticket,
        }
      );

      this.ticket = response.data.data;
      this.saveSession();
    } catch (error) {
      console.error('Failed to renew ticket:', error);
      this.clearSession();
      throw error;
    }
  }

  /**
   * Get all nodes in the cluster
   */
  async getNodes(): Promise<NodeData[]> {
    if (!this.httpClient) {
      throw new Error('API client not initialized');
    }

    const response = await this.httpClient.get<ProxmoxApiResponse<NodeData[]>>('nodes');
    return response.data.data;
  }

  /**
   * Get all VMs and LXC containers for a specific node
   */
  async getMachines(node: string, type: 'qemu' | 'lxc'): Promise<MachineData[]> {
    if (!this.httpClient) {
      throw new Error('API client not initialized');
    }

    try {
      const response = await this.httpClient.get<ProxmoxApiResponse<MachineData[]>>(
        `nodes/${node}/${type}`
      );
      return response.data.data.map(machine => ({
        ...machine,
        nodename: node,
        type,
      }));
    } catch (error: any) {
      if (error.response?.status === 403) {
        return []; // No permission to access this type
      }
      throw error;
    }
  }

  /**
   * Get all VMs and LXC containers across all nodes
   */
  async getAllMachines(): Promise<MachineData[]> {
    const nodes = await this.getNodes();
    const allMachines: MachineData[] = [];

    for (const node of nodes) {
      try {
        const [qemuVMs, lxcContainers] = await Promise.all([
          this.getMachines(node.node, 'qemu'),
          this.getMachines(node.node, 'lxc'),
        ]);
        allMachines.push(...qemuVMs, ...lxcContainers);
      } catch (error) {
        console.error(`Failed to fetch machines for node ${node.node}:`, error);
      }
    }

    return allMachines;
  }

  /**
   * Perform power action on a VM/Container
   */
  async powerAction(
    node: string,
    vmid: number,
    type: 'qemu' | 'lxc',
    action: 'start' | 'stop' | 'shutdown' | 'reboot' | 'suspend' | 'resume'
  ): Promise<void> {
    if (!this.httpClient) {
      throw new Error('API client not initialized');
    }

    try {
      await this.httpClient.post(`nodes/${node}/${type}/${vmid}/status/${action}`);
    } catch (error: any) {
      if (error.response?.status === 403) {
        throw new Error('You do not have permission to perform this action');
      }
      throw new Error(`Failed to ${action} VM/Container`);
    }
  }

  /**
   * Get VNC proxy ticket for console access
   */
  async getVncProxyTicket(node: string, vmid: number, type: 'qemu' | 'lxc'): Promise<{
    user: string;
    ticket: string;
    cert: string;
    port: number;
    upid: string;
  }> {
    if (!this.httpClient) {
      throw new Error('API client not initialized');
    }

    try {
      const endpoint = type === 'qemu' ? 'vncproxy' : 'vncproxy';
      const response = await this.httpClient.post<ProxmoxApiResponse<any>>(
        `nodes/${node}/${type}/${vmid}/${endpoint}`,
        {}
      );
      return response.data.data;
    } catch (error: any) {
      console.error('Failed to get VNC proxy ticket:', error);
      throw new Error('Failed to get console ticket. Please try again.');
    }
  }

  /**
   * Get terminal proxy ticket for LXC
   */
  async getTermProxyTicket(node: string, vmid: number): Promise<{
    user: string;
    ticket: string;
    port: number;
    upid: string;
  }> {
    if (!this.httpClient) {
      throw new Error('API client not initialized');
    }

    try {
      const response = await this.httpClient.post<ProxmoxApiResponse<any>>(
        `nodes/${node}/lxc/${vmid}/termproxy`,
        {}
      );
      return response.data.data;
    } catch (error: any) {
      console.error('Failed to get terminal proxy ticket:', error);
      throw new Error('Failed to get terminal ticket. Please try again.');
    }
  }

  /**
   * Get all resource pools
   */
  async getPools(): Promise<import('@/types/proxmox').PoolData[]> {
    if (!this.httpClient) {
      throw new Error('API client not initialized');
    }

    try {
      const response = await this.httpClient.get<ProxmoxApiResponse<import('@/types/proxmox').PoolData[]>>('pools');
      return response.data.data;
    } catch (error) {
      console.error('Failed to fetch pools:', error);
      return [];
    }
  }

  /**
   * Check if current user is admin/root
   */
  isAdmin(): boolean {
    if (!this.ticket) {
      return false;
    }
    // Check if username is root@pam or has admin privileges
    const username = this.ticket.username.toLowerCase();
    return username.includes('root@') || username.includes('admin@');
  }

  /**
   * Build console URL with authentication ticket
   */
  async getConsoleUrl(
    node: string,
    vmid: number,
    type: 'qemu' | 'lxc',
    name: string,
    consoleType: 'novnc' | 'xtermjs'
  ): Promise<string> {
    if (!this.serverInfo || !this.ticket) {
      throw new Error('API client not initialized or not authenticated');
    }

    const { server, port } = this.serverInfo;
    
    // Get console-specific ticket
    let vncTicket: string;
    let vncPort: number;
    
    if (consoleType === 'novnc') {
      const proxyData = await this.getVncProxyTicket(node, vmid, type);
      vncTicket = proxyData.ticket;
      vncPort = proxyData.port;
    } else {
      const proxyData = await this.getTermProxyTicket(node, vmid);
      vncTicket = proxyData.ticket;
      vncPort = proxyData.port;
    }

    const machineType = type === 'qemu' ? 'kvm' : type;
    const consoleParam = consoleType === 'novnc' ? 'novnc' : 'xtermjs';
    
    // Build URL with embedded ticket
    const url = `https://${server}:${port}/?console=${machineType}&${consoleParam}=1&vmid=${vmid}&vmname=${encodeURIComponent(name)}&node=${node}&resize=scale&cmd=&port=${vncPort}&path=api2/json/nodes/${node}/${type}/${vmid}/${consoleParam}&ticket=${encodeURIComponent(vncTicket)}`;
    
    console.log('Console URL with ticket:', url);
    return url;
  }

  /**
   * Save session to localStorage
   */
  private saveSession(): void {
    if (this.ticket && this.serverInfo) {
      const session = {
        ticket: this.ticket,
        serverInfo: this.serverInfo,
        timestamp: Date.now(),
      };
      localStorage.setItem('proxmox_session', JSON.stringify(session));
      Cookies.set('PVEAuthCookie', this.ticket.ticket, { 
        secure: true, 
        sameSite: 'Lax' 
      });
    }
  }

  /**
   * Load session from localStorage
   */
  loadSession(): boolean {
    try {
      const sessionData = localStorage.getItem('proxmox_session');
      if (sessionData) {
        const session = JSON.parse(sessionData);
        
        // Check if session is less than 2 hours old
        const twoHours = 2 * 60 * 60 * 1000;
        if (Date.now() - session.timestamp < twoHours) {
          this.ticket = session.ticket;
          this.serverInfo = session.serverInfo;
          this.initialize(
            session.serverInfo.server,
            session.serverInfo.port,
            session.serverInfo.skipSSL
          );
          return true;
        } else {
          this.clearSession();
        }
      }
    } catch (error) {
      console.error('Failed to load session:', error);
      this.clearSession();
    }
    return false;
  }

  /**
   * Clear session and logout
   */
  clearSession(): void {
    this.ticket = null;
    localStorage.removeItem('proxmox_session');
    Cookies.remove('PVEAuthCookie');
  }

  /**
   * Check if user is authenticated
   */
  isAuthenticated(): boolean {
    return this.ticket !== null;
  }

  /**
   * Get current server info
   */
  getServerInfo(): ServerInfo | null {
    return this.serverInfo;
  }

  /**
   * Get current ticket
   */
  getTicket(): DataTicket | null {
    return this.ticket;
  }
}

// Export singleton instance
export const proxmoxApi = new ProxmoxApiClient();

