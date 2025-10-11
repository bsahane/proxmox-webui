import { useEffect, useState, useRef } from 'react';
import { useParams, useSearchParams } from 'react-router-dom';
import { AlertCircle, Loader2, Maximize2, Minimize2, X } from 'lucide-react';
import { useAuthStore } from '@/stores/auth-store';

const sessionErrorMessage = 'Session expired or missing. Please login again from the dashboard.';

export default function Console() {
  const { node, type, vmid } = useParams<{ node: string; type: string; vmid: string }>();
  const [searchParams] = useSearchParams();
  const name = searchParams.get('name') || `VM ${vmid}`;
  const consoleType = (searchParams.get('console') || 'novnc') as 'novnc' | 'xtermjs';

  const serverInfo = useAuthStore((state) => state.serverInfo);
  const checkSession = useAuthStore((state) => state.checkSession);

  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [consoleUrl, setConsoleUrl] = useState<string>('');
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [sessionChecked, setSessionChecked] = useState(false);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  // Attempt to restore session once when the window opens
  useEffect(() => {
    if (!sessionChecked) {
      setIsLoading(true);
      const hasSession = checkSession();
      setSessionChecked(true);

      if (!hasSession) {
        setError(sessionErrorMessage);
        setIsLoading(false);
      }
    }
  }, [sessionChecked, checkSession]);

  // Build console URL with proxy-friendly approach
  useEffect(() => {
    if (!sessionChecked) {
      return; // wait until we have tried to restore the session
    }

    if (error) {
      return; // stop if we already reported an error
    }

    if (!serverInfo || !node || !type || !vmid) {
      setIsLoading(true);
      return; // wait for store to populate after session restore
    }

    // Async function to fetch console ticket
    const buildConsoleUrl = async () => {
      try {
        // Import proxmox API to get auth ticket
        const { proxmoxApi } = await import('@/services/proxmox-api');
        
        const machineType = type === 'qemu' ? 'kvm' : type;
        const consoleParam = consoleType === 'novnc' ? 'novnc' : 'xtermjs';
        const vmType = type as 'qemu' | 'lxc';

        // Get VNC/Terminal proxy ticket from Proxmox API
        let proxyTicket = '';
        try {
          if (consoleType === 'novnc') {
            const vncProxy = await proxmoxApi.getVncProxyTicket(node!, Number(vmid), vmType);
            proxyTicket = `&vncticket=${encodeURIComponent(vncProxy.ticket)}&vncport=${vncProxy.port}`;
          } else {
            const termProxy = await proxmoxApi.getTermProxyTicket(node!, Number(vmid));
            proxyTicket = `&vncticket=${encodeURIComponent(termProxy.ticket)}&vncport=${termProxy.port}`;
          }
        } catch (ticketError) {
          console.error('Failed to get console proxy ticket:', ticketError);
          // Continue without proxy ticket, fallback to cookie auth
        }

        // Always use the proxy path (/__console__) to ensure authentication works
        // The Nginx proxy in the Docker container handles routing to Proxmox
        const basePath = '/__console__';
        
        const url = `${basePath}?console=${machineType}&${consoleParam}=1&vmid=${vmid}&vmname=${encodeURIComponent(
          name,
        )}&node=${node}&resize=scale&cmd=${proxyTicket}`;

        console.log('Console URL:', url);
        setError(null);
        setConsoleUrl(url);
        setIsLoading(false);
      } catch (err: any) {
        console.error('Failed to build console URL:', err);
        setError(err.message || 'Failed to open console. Please try again.');
        setIsLoading(false);
      }
    };

    // Call the async function
    buildConsoleUrl();
  }, [sessionChecked, serverInfo, node, type, vmid, name, consoleType, error]);

  // Error screen
  if (error) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-900">
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow-lg p-8 max-w-md text-center">
          <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-4" />
          <h2 className="text-xl font-bold text-gray-900 dark:text-white mb-2">Console Error</h2>
          <p className="text-gray-600 dark:text-gray-400 mb-6">{error}</p>
          <div className="space-y-2">
            <button
              onClick={() => window.location.reload()}
              className="btn btn-primary w-full"
            >
              Try Again
            </button>
            <button
              onClick={() => window.close()}
              className="btn btn-secondary w-full"
            >
              Close Window
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Not authenticated screen
  if (!serverInfo) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gray-900">
        <div className="bg-white dark:bg-gray-800 rounded-lg shadow-lg p-8 max-w-md text-center">
          <AlertCircle className="w-12 h-12 text-red-500 mx-auto mb-4" />
          <h2 className="text-xl font-bold text-gray-900 dark:text-white mb-2">Not Authenticated</h2>
          <p className="text-gray-600 dark:text-gray-400 mb-6">
            Please login first before accessing the console.
          </p>
          <button
            onClick={() => window.close()}
            className="btn btn-secondary w-full"
          >
            Close Window
          </button>
        </div>
      </div>
    );
  }

  // Toggle fullscreen
  const toggleFullscreen = () => {
    if (!document.fullscreenElement) {
      document.documentElement.requestFullscreen();
      setIsFullscreen(true);
    } else {
      document.exitFullscreen();
      setIsFullscreen(false);
    }
  };

  // Handle iframe load
  const handleIframeLoad = () => {
    setIsLoading(false);
  };

  // Loading screen
  if (isLoading && !consoleUrl) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-proxmox-500 to-proxmox-700">
        <div className="text-center">
          <div className="inline-flex items-center justify-center w-20 h-20 bg-white rounded-full shadow-lg mb-6">
            <Loader2 className="w-10 h-10 text-proxmox-600 animate-spin" />
          </div>
          <h2 className="text-2xl font-bold text-white mb-2">Loading Console...</h2>
          <p className="text-proxmox-100 mb-4">
            {consoleType === 'novnc' ? 'Preparing VNC viewer' : 'Preparing terminal'}
          </p>
          <div className="bg-white bg-opacity-20 backdrop-blur-sm rounded-lg p-4 text-white text-sm max-w-md mx-auto">
            <div className="space-y-1">
              <div><strong>VM:</strong> {name}</div>
              <div><strong>Node:</strong> {node}</div>
              <div><strong>Type:</strong> {type?.toUpperCase()} #{vmid}</div>
            </div>
          </div>
        </div>
      </div>
    );
  }

  // Console view with iframe
  return (
    <div className="relative w-screen h-screen bg-black overflow-hidden">
      {/* Header Bar */}
      <div className="absolute top-0 left-0 right-0 z-10 bg-gray-900 bg-opacity-95 backdrop-blur-sm border-b border-gray-700">
        <div className="flex items-center justify-between px-4 py-2">
          <div className="flex items-center space-x-3">
            <div className="w-2 h-2 bg-green-500 rounded-full animate-pulse"></div>
            <span className="text-white font-medium">
              {name}
            </span>
            <span className="text-gray-400 text-sm">
              •  {node} • {type?.toUpperCase()} #{vmid} • {consoleType === 'novnc' ? 'NoVNC' : 'Terminal'}
            </span>
          </div>

          <div className="flex items-center space-x-2">
            <button
              onClick={toggleFullscreen}
              className="p-2 text-white hover:bg-gray-700 rounded transition-colors"
              title={isFullscreen ? 'Exit Fullscreen' : 'Enter Fullscreen'}
            >
              {isFullscreen ? <Minimize2 className="w-5 h-5" /> : <Maximize2 className="w-5 h-5" />}
            </button>
            
            <button
              onClick={() => window.close()}
              className="p-2 text-white hover:bg-red-600 rounded transition-colors"
              title="Close Console"
            >
              <X className="w-5 h-5" />
            </button>
          </div>
        </div>
      </div>

      {/* Loading Overlay */}
      {isLoading && (
        <div className="absolute inset-0 flex items-center justify-center bg-gray-900 z-20" style={{ paddingTop: '48px' }}>
          <div className="text-center">
            <Loader2 className="w-12 h-12 text-proxmox-500 animate-spin mx-auto mb-4" />
            <p className="text-white text-lg">Connecting to console...</p>
          </div>
        </div>
      )}

      {/* Console iframe */}
      {consoleUrl && (
        <iframe
          ref={iframeRef}
          src={consoleUrl}
          className="absolute inset-0 w-full h-full border-0"
          style={{ paddingTop: '48px' }}
          onLoad={handleIframeLoad}
          title={`Console for ${name}`}
          allow="fullscreen; clipboard-read; clipboard-write"
        />
      )}
    </div>
  );
}

