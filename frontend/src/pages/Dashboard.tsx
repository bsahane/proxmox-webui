import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { 
  LogOut, 
  RefreshCw, 
  Play, 
  Square, 
  RotateCw, 
  Power,
  Monitor,
  Terminal,
  Server,
  MonitorPlay,
  Grid3x3,
  List,
  Plus,
  Minus,
  Clock,
  Loader2,
  Shield
} from 'lucide-react';
import { useAuthStore } from '@/stores/auth-store';
import { proxmoxApi } from '@/services/proxmox-api';
import type { MachineData, PoolData, AutoStopSettings } from '@/types/proxmox';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { Switch } from '@/components/ui/switch';

type ViewMode = 'grid' | 'list';

export default function Dashboard() {
  const navigate = useNavigate();
  const { isAuthenticated, logout, serverInfo } = useAuthStore();
  const [filterText, setFilterText] = useState('');
  const [selectedStatus, setSelectedStatus] = useState<string>('all');
  const [selectedPool, setSelectedPool] = useState<string>('all');
  const [showAdminSettings, setShowAdminSettings] = useState(false);
  const [selectedVmids, setSelectedVmids] = useState<number[]>([]);
  const [viewMode, setViewMode] = useState<ViewMode>(() => {
    const saved = localStorage.getItem('dashboard-view-mode');
    return (saved as ViewMode) || 'grid';
  });
  const [autoStopSettings, setAutoStopSettings] = useState<AutoStopSettings>(() => {
    const saved = localStorage.getItem('auto-stop-settings');
    return saved ? JSON.parse(saved) : {
      enabled: true,
      allowedVmids: [],
      requireAdmin: false
    };
  });
  const isAdmin = proxmoxApi.isAdmin();

  // Select all / deselect all
  const handleSelectAll = () => {
    if (selectedVmids.length === filteredMachines.length) {
      setSelectedVmids([]);
    } else {
      setSelectedVmids(filteredMachines.map(m => m.vmid));
    }
  };

  // Toggle individual VM selection
  const toggleVmSelection = (vmid: number) => {
    setSelectedVmids(prev => 
      prev.includes(vmid) 
        ? prev.filter(id => id !== vmid)
        : [...prev, vmid]
    );
  };

  // Apply auto-stop settings to selected VMs
  const applyToSelected = (enable: boolean) => {
    if (selectedVmids.length === 0) {
      alert('Please select at least one VM/LXC');
      return;
    }
    
    setAutoStopSettings(prev => {
      if (enable) {
        // Add selected VMs to allowed list (remove duplicates)
        const newAllowed = [...new Set([...prev.allowedVmids, ...selectedVmids])];
        return { ...prev, allowedVmids: newAllowed };
      } else {
        // Remove selected VMs from allowed list
        const newAllowed = prev.allowedVmids.filter(id => !selectedVmids.includes(id));
        return { ...prev, allowedVmids: newAllowed };
      }
    });
    
    setSelectedVmids([]);
  };

  // Clear selected VMs when admin panel closes
  useEffect(() => {
    if (!showAdminSettings) {
      setSelectedVmids([]);
    }
  }, [showAdminSettings]);

  // Redirect if not authenticated
  useEffect(() => {
    if (!isAuthenticated) {
      navigate('/');
    }
  }, [isAuthenticated, navigate]);

  // Save view mode preference
  useEffect(() => {
    localStorage.setItem('dashboard-view-mode', viewMode);
  }, [viewMode]);

  // Save auto-stop settings
  useEffect(() => {
    localStorage.setItem('auto-stop-settings', JSON.stringify(autoStopSettings));
  }, [autoStopSettings]);

  // Fetch machines with auto-refresh
  const { data: machines = [], isLoading, refetch } = useQuery({
    queryKey: ['machines'],
    queryFn: () => proxmoxApi.getAllMachines(),
    refetchInterval: 60000, // Refresh every 60 seconds
    enabled: isAuthenticated,
  });

  // Fetch resource pools
  const { data: pools = [] } = useQuery<PoolData[]>({
    queryKey: ['pools'],
    queryFn: () => proxmoxApi.getPools(),
    enabled: isAuthenticated,
  });

  // Filter machines
  const filteredMachines = machines.filter((machine) => {
    const matchesText = machine.name.toLowerCase().includes(filterText.toLowerCase()) ||
                       machine.vmid.toString().includes(filterText);
    const matchesStatus = selectedStatus === 'all' || machine.status === selectedStatus;
    const matchesPool = selectedPool === 'all' || machine.pool === selectedPool || (!machine.pool && selectedPool === 'none');
    return matchesText && matchesStatus && matchesPool;
  });

  // Toggle auto-stop for a VM
  const toggleAutoStop = (vmid: number) => {
    setAutoStopSettings(prev => {
      const allowed = prev.allowedVmids.includes(vmid)
        ? prev.allowedVmids.filter(id => id !== vmid)
        : [...prev.allowedVmids, vmid];
      return { ...prev, allowedVmids: allowed };
    });
  };

  // Check if auto-stop is allowed for a VM
  const isAutoStopAllowed = (vmid: number): boolean => {
    if (!autoStopSettings.enabled) return false;
    if (autoStopSettings.requireAdmin && !isAdmin) return false;
    if (autoStopSettings.allowedVmids.length === 0) return true; // All allowed if list is empty
    return autoStopSettings.allowedVmids.includes(vmid);
  };

  // Handle logout
  const handleLogout = () => {
    logout();
    navigate('/');
  };

  return (
    <div className="min-h-screen bg-gray-50 dark:bg-gray-900">
      {/* Header */}
      <header className="bg-white dark:bg-gray-800 shadow-sm border-b border-gray-200 dark:border-gray-700">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8">
          <div className="flex items-center justify-between h-16">
            <div className="flex items-center space-x-3">
              <Server className="w-8 h-8 text-proxmox-600" />
              <div>
                <h1 className="text-xl font-bold text-gray-900 dark:text-white">
                  Proxmox Web Client
                </h1>
                <p className="text-xs text-gray-500 dark:text-gray-400">
                  {serverInfo?.server}:{serverInfo?.port}
                </p>
              </div>
            </div>

            <div className="flex items-center space-x-4">
              {isAdmin && (
                <Button
                  onClick={() => setShowAdminSettings(!showAdminSettings)}
                  variant="outline"
                  size="sm"
                  className="flex items-center gap-2"
                  title="Admin Settings"
                >
                  <Shield className="w-4 h-4" />
                  <span className="hidden sm:inline">Admin</span>
                </Button>
              )}

              <button
                onClick={() => refetch()}
                className="btn btn-secondary flex items-center space-x-2"
                title="Refresh"
              >
                <RefreshCw className="w-4 h-4" />
                <span className="hidden sm:inline">Refresh</span>
              </button>

              <button
                onClick={handleLogout}
                className="btn btn-secondary flex items-center space-x-2"
              >
                <LogOut className="w-4 h-4" />
                <span className="hidden sm:inline">Logout</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-8">
        {/* Admin Settings Panel */}
        {showAdminSettings && isAdmin && (
          <Card className="mb-6 border-proxmox-200 dark:border-proxmox-800 shadow-lg">
            <CardHeader className="pb-4">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Shield className="w-5 h-5 text-proxmox-600" />
                  <h2 className="text-lg font-semibold">Auto-Stop Admin Settings</h2>
                </div>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setShowAdminSettings(false)}
                >
                  ✕
                </Button>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-gray-800">
                <div>
                  <p className="font-medium">Enable Auto-Stop Feature</p>
                  <p className="text-sm text-gray-500 dark:text-gray-400">Allow users to set auto-stop timers</p>
                </div>
                <Switch
                  checked={autoStopSettings.enabled}
                  onCheckedChange={(checked) => setAutoStopSettings(prev => ({ ...prev, enabled: checked }))}
                />
              </div>

              <div className="flex items-center justify-between p-3 rounded-lg bg-gray-50 dark:bg-gray-800">
                <div>
                  <p className="font-medium">Require Admin for Auto-Stop</p>
                  <p className="text-sm text-gray-500 dark:text-gray-400">Only admins can set auto-stop timers</p>
                </div>
                <Switch
                  checked={autoStopSettings.requireAdmin}
                  onCheckedChange={(checked) => setAutoStopSettings(prev => ({ ...prev, requireAdmin: checked }))}
                />
              </div>

              <div className="p-3 rounded-lg bg-blue-50 dark:bg-blue-950/30 border border-blue-200 dark:border-blue-800">
                <p className="text-sm font-medium mb-2">Managed VMs ({autoStopSettings.allowedVmids.length})</p>
                <p className="text-xs text-gray-600 dark:text-gray-400 mb-3">
                  {autoStopSettings.allowedVmids.length === 0 
                    ? 'All VMs have auto-stop enabled by default'
                    : 'Click on VM cards below to toggle auto-stop permission'}
                </p>
                {autoStopSettings.allowedVmids.length > 0 && (
                  <div className="flex flex-wrap gap-2">
                    {autoStopSettings.allowedVmids.map(vmid => {
                      const vm = machines.find(m => m.vmid === vmid);
                      return (
                        <Badge key={vmid} variant="secondary" className="cursor-pointer" onClick={() => toggleAutoStop(vmid)}>
                          {vm?.name || `VM ${vmid}`} ✕
                        </Badge>
                      );
                    })}
                  </div>
                )}
              </div>

              <div className="p-3 rounded-lg bg-green-50 dark:bg-green-950/30 border border-green-200 dark:border-green-800">
                <div className="flex items-center justify-between mb-3">
                  <div className="flex items-center gap-2">
                    <input
                      type="checkbox"
                      id="select-all"
                      checked={selectedVmids.length === filteredMachines.length && filteredMachines.length > 0}
                      onChange={handleSelectAll}
                      className="w-4 h-4 text-proxmox-600 rounded border-gray-300 focus:ring-proxmox-500"
                    />
                    <label htmlFor="select-all" className="text-sm font-medium text-gray-900 dark:text-white cursor-pointer">
                      Select All ({selectedVmids.length} of {filteredMachines.length} selected)
                    </label>
                  </div>
                </div>

                {selectedVmids.length > 0 && (
                  <div className="flex gap-2">
                    <Button
                      onClick={() => applyToSelected(true)}
                      size="sm"
                      className="flex-1 bg-green-600 hover:bg-green-700"
                    >
                      ✓ Enable Auto-Stop for Selected
                    </Button>
                    <Button
                      onClick={() => applyToSelected(false)}
                      size="sm"
                      variant="destructive"
                      className="flex-1"
                    >
                      ✕ Disable Auto-Stop for Selected
                    </Button>
                  </div>
                )}
              </div>

              <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800">
                <p className="text-xs text-amber-800 dark:text-amber-200">
                  💡 <strong>Tip:</strong> Use checkboxes to select multiple VMs, or click on any VM card to toggle auto-stop permission individually. 
                  Empty "Managed VMs" list means all VMs are allowed.
                </p>
              </div>
            </CardContent>
          </Card>
        )}

        {/* Filters */}
        <div className="mb-6 flex flex-col sm:flex-row gap-4 items-stretch sm:items-center">
          <input
            type="text"
            placeholder="Search by name or VMID..."
            className="input flex-1"
            value={filterText}
            onChange={(e) => setFilterText(e.target.value)}
          />

          <select
            className="input sm:w-48"
            value={selectedStatus}
            onChange={(e) => setSelectedStatus(e.target.value)}
          >
            <option value="all">All Status</option>
            <option value="running">Running</option>
            <option value="stopped">Stopped</option>
            <option value="paused">Paused</option>
          </select>

          <select
            className="input sm:w-48"
            value={selectedPool}
            onChange={(e) => setSelectedPool(e.target.value)}
          >
            <option value="all">All Pools</option>
            <option value="none">No Pool</option>
            {pools.map(pool => (
              <option key={pool.poolid} value={pool.poolid}>
                {pool.poolid} {pool.comment ? `(${pool.comment})` : ''}
              </option>
            ))}
          </select>

          <ToggleGroup 
            type="single" 
            value={viewMode}
            onValueChange={(value) => value && setViewMode(value as ViewMode)}
            className="border rounded-lg bg-white dark:bg-gray-800"
          >
            <ToggleGroupItem value="grid" aria-label="Grid view" className="data-[state=on]:bg-proxmox-100 dark:data-[state=on]:bg-proxmox-900">
              <Grid3x3 className="h-4 w-4" />
            </ToggleGroupItem>
            <ToggleGroupItem value="list" aria-label="List view" className="data-[state=on]:bg-proxmox-100 dark:data-[state=on]:bg-proxmox-900">
              <List className="h-4 w-4" />
            </ToggleGroupItem>
          </ToggleGroup>
        </div>

        {/* Stats */}
        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 mb-6">
          <div className="card p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400">Total Machines</p>
                <p className="text-2xl font-bold text-gray-900 dark:text-white">{machines.length}</p>
              </div>
              <Server className="w-8 h-8 text-gray-400" />
            </div>
          </div>

          <div className="card p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400">Running</p>
                <p className="text-2xl font-bold text-green-600">{machines.filter(m => m.status === 'running').length}</p>
              </div>
              <Play className="w-8 h-8 text-green-400" />
            </div>
          </div>

          <div className="card p-4">
            <div className="flex items-center justify-between">
              <div>
                <p className="text-sm text-gray-600 dark:text-gray-400">Stopped</p>
                <p className="text-2xl font-bold text-gray-600">{machines.filter(m => m.status === 'stopped').length}</p>
              </div>
              <Square className="w-8 h-8 text-gray-400" />
            </div>
          </div>
        </div>

        {/* Machine List */}
        {isLoading ? (
          <div className="text-center py-12">
            <RefreshCw className="w-8 h-8 animate-spin mx-auto text-proxmox-600 mb-4" />
            <p className="text-gray-600 dark:text-gray-400">Loading machines...</p>
          </div>
        ) : filteredMachines.length === 0 ? (
          <div className="card p-12 text-center">
            <Server className="w-16 h-16 mx-auto text-gray-400 mb-4" />
            <p className="text-gray-600 dark:text-gray-400">No machines found</p>
          </div>
        ) : (
          <div className={viewMode === 'grid' 
            ? 'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4' 
            : 'flex flex-col gap-3'
          }>
            {filteredMachines.map((machine) => (
              <MachineCard 
                key={`${machine.nodename}-${machine.vmid}`} 
                machine={machine} 
                onAction={refetch}
                viewMode={viewMode}
                isAutoStopAllowed={isAutoStopAllowed(machine.vmid)}
                isAdmin={isAdmin}
                showAdminSettings={showAdminSettings}
                onToggleAutoStop={toggleAutoStop}
                isSelected={selectedVmids.includes(machine.vmid)}
                onToggleSelection={toggleVmSelection}
              />
            ))}
          </div>
        )}
      </main>
    </div>
  );
}

// Machine Card Component
function MachineCard({ 
  machine, 
  onAction, 
  viewMode,
  isAutoStopAllowed,
  isAdmin,
  showAdminSettings,
  onToggleAutoStop,
  isSelected,
  onToggleSelection
}: { 
  machine: MachineData; 
  onAction: () => void;
  viewMode: ViewMode;
  isAutoStopAllowed: boolean;
  isAdmin: boolean;
  showAdminSettings: boolean;
  onToggleAutoStop: (vmid: number) => void;
  isSelected: boolean;
  onToggleSelection: (vmid: number) => void;
}) {
  const [actionLoading, setActionLoading] = useState(false);
  const [shutdownTimer, setShutdownTimer] = useState<number>(() => {
    const saved = localStorage.getItem(`machine-${machine.vmid}-shutdown-timer`);
    return saved ? parseInt(saved, 10) : 0;
  });
  const [isStartingForConsole, setIsStartingForConsole] = useState(false);

  // Handle admin click to toggle auto-stop permission
  const handleCardClick = (e: React.MouseEvent) => {
    if (isAdmin && showAdminSettings) {
      // Don't trigger on button clicks or checkboxes
      if ((e.target as HTMLElement).closest('button') || 
          (e.target as HTMLElement).closest('input[type="checkbox"]')) {
        return;
      }
      onToggleAutoStop(machine.vmid);
    }
  };

  // Handle checkbox click
  const handleCheckboxChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    e.stopPropagation();
    onToggleSelection(machine.vmid);
  };

  const handlePowerAction = async (action: 'start' | 'stop' | 'shutdown' | 'reboot') => {
    if (!machine.nodename) return;

    const confirmMessage = action === 'stop' || action === 'shutdown' || action === 'reboot'
      ? `Are you sure you want to ${action} ${machine.name}?`
      : null;

    if (confirmMessage && !window.confirm(confirmMessage)) {
      return;
    }

    setActionLoading(true);
    try {
      await proxmoxApi.powerAction(machine.nodename, machine.vmid, machine.type, action);
      // Wait a bit then refresh
      setTimeout(() => {
        onAction();
        setActionLoading(false);
      }, 2000);
    } catch (error: any) {
      alert(error.message || `Failed to ${action} machine`);
      setActionLoading(false);
    }
  };

  // Handle console access for stopped VMs
  const handleConsoleClick = async () => {
    if (!machine.nodename) {
      alert('Machine node information is missing');
      return;
    }

    if (machine.status === 'stopped') {
      if (!window.confirm(`${machine.name} is stopped. Start it now and open console?`)) {
        return;
      }
      
      setIsStartingForConsole(true);
      try {
        await proxmoxApi.powerAction(machine.nodename, machine.vmid, machine.type, 'start');
        // Wait for VM to start
        await new Promise(resolve => setTimeout(resolve, 5000));
        openConsole();
        setIsStartingForConsole(false);
        onAction();
      } catch (error: any) {
        alert(error.message || 'Failed to start machine');
        setIsStartingForConsole(false);
      }
    } else {
      openConsole();
    }
  };

  const openConsole = () => {
    const consoleType = machine.type === 'qemu' ? 'novnc' : 'xtermjs';
    window.open(
      `/console/${machine.nodename}/${machine.type}/${machine.vmid}?name=${encodeURIComponent(machine.name)}&console=${consoleType}`,
      '_blank',
      'width=1200,height=800,toolbar=no,menubar=no,resizable=yes'
    );
  };

  // Shutdown timer controls
  const increaseTimer = () => {
    if (shutdownTimer < 6) {
      const newTimer = shutdownTimer + 1;
      setShutdownTimer(newTimer);
      localStorage.setItem(`machine-${machine.vmid}-shutdown-timer`, newTimer.toString());
    }
  };

  const decreaseTimer = () => {
    if (shutdownTimer > 0) {
      const newTimer = shutdownTimer - 1;
      setShutdownTimer(newTimer);
      localStorage.setItem(`machine-${machine.vmid}-shutdown-timer`, newTimer.toString());
    }
  };

  const formatBytes = (bytes: number): string => {
    if (bytes === 0) return '0 B';
    const k = 1024;
    const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
    const i = Math.floor(Math.log(bytes) / Math.log(k));
    return Math.round(bytes / Math.pow(k, i) * 100) / 100 + ' ' + sizes[i];
  };

  const formatUptime = (seconds: number): string => {
    const days = Math.floor(seconds / 86400);
    const hours = Math.floor((seconds % 86400) / 3600);
    const minutes = Math.floor((seconds % 3600) / 60);
    
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${minutes}m`;
    return `${minutes}m`;
  };

  const statusVariant = {
    running: 'default' as const,
    stopped: 'secondary' as const,
    paused: 'outline' as const,
  }[machine.status] || 'secondary' as const;

  // Grid view card
  if (viewMode === 'grid') {
    return (
      <Card 
        className={`group hover:shadow-xl transition-all duration-300 hover:-translate-y-1 bg-gradient-to-br from-white to-gray-50 dark:from-gray-800 dark:to-gray-900 border-gray-200 dark:border-gray-700 shadow-md ${
          isAdmin && showAdminSettings ? 'cursor-pointer ring-2 ring-proxmox-200 dark:ring-proxmox-800' : ''
        } ${isAutoStopAllowed ? '' : 'opacity-75'} ${isSelected ? 'ring-4 ring-green-400 dark:ring-green-600' : ''}`}
        onClick={handleCardClick}
      >
        <CardHeader className="pb-3">
          <div className="flex items-start justify-between">
            {isAdmin && showAdminSettings && (
              <div className="mr-2 mt-1">
                <input
                  type="checkbox"
                  checked={isSelected}
                  onChange={handleCheckboxChange}
                  className="w-5 h-5 text-proxmox-600 rounded border-gray-300 focus:ring-proxmox-500 cursor-pointer"
                  onClick={(e) => e.stopPropagation()}
                />
              </div>
            )}
            <div className="flex-1">
              <div className="flex items-center gap-2 mb-1">
                {machine.type === 'qemu' ? (
                  <div className="p-2 rounded-lg bg-proxmox-100 dark:bg-proxmox-900/30 shadow-sm">
                    <Monitor className="w-4 h-4 text-proxmox-600 dark:text-proxmox-400" />
                  </div>
                ) : (
                  <div className="p-2 rounded-lg bg-proxmox-100 dark:bg-proxmox-900/30 shadow-sm">
                    <Terminal className="w-4 h-4 text-proxmox-600 dark:text-proxmox-400" />
                  </div>
                )}
                <div>
                  <div className="flex items-center gap-2">
                    <h3 className="font-semibold text-gray-900 dark:text-white leading-tight">{machine.name}</h3>
                    {isAdmin && showAdminSettings && (
                      <Badge variant={isAutoStopAllowed ? "default" : "secondary"} className="text-xs px-1 py-0">
                        {isAutoStopAllowed ? '✓' : '✕'}
                      </Badge>
                    )}
                  </div>
                  <p className="text-xs text-gray-500 dark:text-gray-400">
                    {machine.type.toUpperCase()} #{machine.vmid} • {machine.nodename}
                    {machine.pool && ` • ${machine.pool}`}
                  </p>
                </div>
              </div>
            </div>
            <Badge variant={statusVariant} className="shadow-sm">
              {machine.status}
            </Badge>
          </div>
        </CardHeader>

        <CardContent className="space-y-4">
          {/* Stats */}
          {machine.status === 'running' && (
            <div className="space-y-2 p-3 rounded-lg bg-gray-50 dark:bg-gray-800/50 shadow-inner">
              <div className="flex justify-between text-sm">
                <span className="text-gray-600 dark:text-gray-400">CPU</span>
                <span className="font-medium text-gray-900 dark:text-white">
                  {(machine.cpu * 100).toFixed(1)}% ({machine.cpus} cores)
                </span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-gray-600 dark:text-gray-400">Memory</span>
                <span className="font-medium text-gray-900 dark:text-white">
                  {formatBytes(machine.mem)} / {formatBytes(machine.maxmem)}
                </span>
              </div>
              <div className="flex justify-between text-sm">
                <span className="text-gray-600 dark:text-gray-400">Uptime</span>
                <span className="font-medium text-gray-900 dark:text-white">
                  {formatUptime(machine.uptime)}
                </span>
              </div>
            </div>
          )}

          {/* Auto-Shutdown Timer */}
          {machine.status === 'running' && isAutoStopAllowed && (
            <div className="flex items-center gap-2 p-3 rounded-lg bg-gradient-to-r from-orange-50 to-red-50 dark:from-orange-950/30 dark:to-red-950/30 border border-orange-200 dark:border-orange-800 shadow-sm">
              <Clock className="w-4 h-4 text-orange-600 dark:text-orange-400" />
              <span className="text-sm text-gray-700 dark:text-gray-300 flex-1">Auto-stop in</span>
              <div className="flex items-center gap-1">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={decreaseTimer}
                  disabled={shutdownTimer === 0}
                  className="h-6 w-6 p-0"
                >
                  <Minus className="w-3 h-3" />
                </Button>
                <span className="text-sm font-bold text-gray-900 dark:text-white min-w-[2rem] text-center">
                  {shutdownTimer}h
                </span>
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={increaseTimer}
                  disabled={shutdownTimer === 6}
                  className="h-6 w-6 p-0"
                >
                  <Plus className="w-3 h-3" />
                </Button>
              </div>
            </div>
          )}

          {/* Auto-Stop Disabled Message */}
          {machine.status === 'running' && !isAutoStopAllowed && isAdmin && (
            <div className="flex items-center gap-2 p-3 rounded-lg bg-gray-100 dark:bg-gray-800 border border-gray-300 dark:border-gray-700">
              <Clock className="w-4 h-4 text-gray-400" />
              <span className="text-xs text-gray-500 dark:text-gray-400">Auto-stop disabled</span>
            </div>
          )}

          {/* Console Button */}
          <Button
            onClick={handleConsoleClick}
            disabled={isStartingForConsole}
            className="w-full shadow-md hover:shadow-lg transition-all"
            variant={machine.status === 'stopped' ? 'outline' : 'default'}
          >
            {isStartingForConsole ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Starting...
              </>
            ) : (
              <>
                <MonitorPlay className="w-4 h-4 mr-2" />
                {machine.status === 'stopped' ? 'Start & Open Console' : 
                 machine.type === 'qemu' ? 'Open Console (NoVNC)' : 'Open Terminal'}
              </>
            )}
          </Button>

          {/* Actions */}
          <div className="flex items-center gap-2">
            {machine.status === 'stopped' ? (
              <Button
                onClick={() => handlePowerAction('start')}
                disabled={actionLoading}
                className="flex-1 shadow-md"
                variant="default"
              >
                <Play className="w-4 h-4 mr-2" />
                Start
              </Button>
            ) : (
              <>
                <Button
                  onClick={() => handlePowerAction('shutdown')}
                  disabled={actionLoading}
                  className="flex-1 shadow-sm"
                  variant="secondary"
                  title="Shutdown"
                >
                  <Power className="w-4 h-4" />
                </Button>
                <Button
                  onClick={() => handlePowerAction('reboot')}
                  disabled={actionLoading}
                  className="flex-1 shadow-sm"
                  variant="secondary"
                  title="Reboot"
                >
                  <RotateCw className="w-4 h-4" />
                </Button>
                <Button
                  onClick={() => handlePowerAction('stop')}
                  disabled={actionLoading}
                  className="flex-1 shadow-sm"
                  variant="destructive"
                  title="Force Stop"
                >
                  <Square className="w-4 h-4" />
                </Button>
              </>
            )}
          </div>

          {actionLoading && (
            <div className="text-center text-sm text-gray-500 dark:text-gray-400 flex items-center justify-center gap-2">
              <Loader2 className="w-4 h-4 animate-spin" />
              Processing...
            </div>
          )}
        </CardContent>
      </Card>
    );
  }

  // List view card
  return (
    <Card 
      className={`group hover:shadow-lg transition-all duration-200 bg-gradient-to-r from-white to-gray-50 dark:from-gray-800 dark:to-gray-900 border-gray-200 dark:border-gray-700 shadow ${
        isAdmin && showAdminSettings ? 'cursor-pointer ring-2 ring-proxmox-200 dark:ring-proxmox-800' : ''
      } ${isAutoStopAllowed ? '' : 'opacity-75'} ${isSelected ? 'ring-4 ring-green-400 dark:ring-green-600' : ''}`}
      onClick={handleCardClick}
    >
      <CardContent className="p-4">
        <div className="flex items-center gap-4">
          {/* Checkbox */}
          {isAdmin && showAdminSettings && (
            <div className="flex-shrink-0">
              <input
                type="checkbox"
                checked={isSelected}
                onChange={handleCheckboxChange}
                className="w-5 h-5 text-proxmox-600 rounded border-gray-300 focus:ring-proxmox-500 cursor-pointer"
                onClick={(e) => e.stopPropagation()}
              />
            </div>
          )}

          {/* Icon and Info */}
          <div className="flex items-center gap-3 flex-1 min-w-0">
            {machine.type === 'qemu' ? (
              <div className="p-2 rounded-lg bg-proxmox-100 dark:bg-proxmox-900/30 shadow-sm flex-shrink-0">
                <Monitor className="w-5 h-5 text-proxmox-600 dark:text-proxmox-400" />
              </div>
            ) : (
              <div className="p-2 rounded-lg bg-proxmox-100 dark:bg-proxmox-900/30 shadow-sm flex-shrink-0">
                <Terminal className="w-5 h-5 text-proxmox-600 dark:text-proxmox-400" />
              </div>
            )}
            
            <div className="flex-1 min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="font-semibold text-gray-900 dark:text-white truncate">{machine.name}</h3>
                {isAdmin && showAdminSettings && (
                  <Badge variant={isAutoStopAllowed ? "default" : "secondary"} className="text-xs px-1 py-0 flex-shrink-0">
                    {isAutoStopAllowed ? '✓' : '✕'}
                  </Badge>
                )}
              </div>
              <p className="text-xs text-gray-500 dark:text-gray-400">
                {machine.type.toUpperCase()} #{machine.vmid} • {machine.nodename}
                {machine.pool && ` • ${machine.pool}`}
              </p>
            </div>

            <Badge variant={statusVariant} className="shadow-sm flex-shrink-0">
              {machine.status}
            </Badge>
          </div>

          {/* Stats (running only) */}
          {machine.status === 'running' && (
            <div className="hidden lg:flex items-center gap-4 px-4 border-l border-gray-200 dark:border-gray-700">
              <div className="text-center">
                <p className="text-xs text-gray-500 dark:text-gray-400">CPU</p>
                <p className="text-sm font-medium text-gray-900 dark:text-white">
                  {(machine.cpu * 100).toFixed(1)}%
                </p>
              </div>
              <div className="text-center">
                <p className="text-xs text-gray-500 dark:text-gray-400">Memory</p>
                <p className="text-sm font-medium text-gray-900 dark:text-white">
                  {formatBytes(machine.mem)}
                </p>
              </div>
              <div className="text-center">
                <p className="text-xs text-gray-500 dark:text-gray-400">Uptime</p>
                <p className="text-sm font-medium text-gray-900 dark:text-white">
                  {formatUptime(machine.uptime)}
                </p>
              </div>
            </div>
          )}

          {/* Timer (running only) */}
          {machine.status === 'running' && isAutoStopAllowed && (
            <div className="hidden md:flex items-center gap-1 px-3 py-1.5 rounded-lg bg-gradient-to-r from-orange-50 to-red-50 dark:from-orange-950/30 dark:to-red-950/30 border border-orange-200 dark:border-orange-800">
              <Clock className="w-3 h-3 text-orange-600 dark:text-orange-400" />
              <Button
                size="sm"
                variant="ghost"
                onClick={decreaseTimer}
                disabled={shutdownTimer === 0}
                className="h-5 w-5 p-0"
              >
                <Minus className="w-3 h-3" />
              </Button>
              <span className="text-xs font-bold text-gray-900 dark:text-white min-w-[1.5rem] text-center">
                {shutdownTimer}h
              </span>
              <Button
                size="sm"
                variant="ghost"
                onClick={increaseTimer}
                disabled={shutdownTimer === 6}
                className="h-5 w-5 p-0"
              >
                <Plus className="w-3 h-3" />
              </Button>
            </div>
          )}

          {/* Auto-Stop Disabled Indicator */}
          {machine.status === 'running' && !isAutoStopAllowed && isAdmin && (
            <div className="hidden md:flex items-center gap-2 px-3 py-1.5 rounded-lg bg-gray-100 dark:bg-gray-800 border border-gray-300 dark:border-gray-700">
              <Clock className="w-3 h-3 text-gray-400" />
              <span className="text-xs text-gray-500 dark:text-gray-400">Disabled</span>
            </div>
          )}

          {/* Actions */}
          <div className="flex items-center gap-2 flex-shrink-0">
            <Button
              onClick={handleConsoleClick}
              disabled={isStartingForConsole}
              className="shadow-sm"
              variant={machine.status === 'stopped' ? 'outline' : 'default'}
              size="sm"
            >
              {isStartingForConsole ? (
                <Loader2 className="w-4 h-4 animate-spin" />
              ) : (
                <MonitorPlay className="w-4 h-4" />
              )}
            </Button>

            {machine.status === 'stopped' ? (
              <Button
                onClick={() => handlePowerAction('start')}
                disabled={actionLoading}
                size="sm"
                className="shadow-sm"
              >
                <Play className="w-4 h-4" />
              </Button>
            ) : (
              <>
                <Button
                  onClick={() => handlePowerAction('shutdown')}
                  disabled={actionLoading}
                  size="sm"
                  variant="secondary"
                  className="shadow-sm"
                  title="Shutdown"
                >
                  <Power className="w-4 h-4" />
                </Button>
                <Button
                  onClick={() => handlePowerAction('reboot')}
                  disabled={actionLoading}
                  size="sm"
                  variant="secondary"
                  className="shadow-sm"
                  title="Reboot"
                >
                  <RotateCw className="w-4 h-4" />
                </Button>
                <Button
                  onClick={() => handlePowerAction('stop')}
                  disabled={actionLoading}
                  size="sm"
                  variant="destructive"
                  className="shadow-sm"
                  title="Force Stop"
                >
                  <Square className="w-4 h-4" />
                </Button>
              </>
            )}
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

