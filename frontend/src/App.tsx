import { useEffect, type ReactElement } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CommandPalette } from '@/components/command-palette';
import { ToastViewport } from '@/components/ui/toast';
import { useAuthStore } from '@/stores/auth-store';
import { proxmoxApi } from '@/services/proxmox-api';
import Login from '@/pages/Login';
import Dashboard from '@/pages/Dashboard';
import Exam from '@/pages/Exam';
import Updates from '@/pages/Updates';
import Console from '@/pages/Console';
import AdminLayout, { AdminSettings } from '@/pages/Admin';
import AdminOverview from '@/pages/AdminOverview';
import AdminNodes from '@/pages/AdminNodes';
import AdminStudents from '@/pages/AdminStudents';
import AdminBlueprints, { BlueprintEditor } from '@/pages/AdminBlueprints';
import AdminTemplates from '@/pages/AdminTemplates';
import AdminLabs from '@/pages/AdminLabs';
import AdminNotes from '@/pages/AdminNotes';
import AdminUpdates from '@/pages/AdminUpdates';
import AdminWhatsApp from '@/pages/AdminWhatsApp';
import AdminDesk from '@/pages/AdminDesk';
import AdminJobs from '@/pages/AdminJobs';
import AdminAudit from '@/pages/AdminAudit';

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } },
});

function RequireAuth({ children }: { children: ReactElement }) {
  const signedIn = useAuthStore((s) => s.username !== null);
  const location = useLocation();
  if (!signedIn) return <Navigate to="/" replace state={{ from: location.pathname + location.search }} />;
  return children;
}

export default function App() {
  const signedIn = useAuthStore((s) => s.username !== null);

  // Proxmox tickets expire after 2 h; exams run longer. Renew every 15 min while signed in.
  useEffect(() => {
    if (!signedIn) return;
    const id = setInterval(() => proxmoxApi.renew().catch(() => {}), 15 * 60 * 1000);
    return () => clearInterval(id);
  }, [signedIn]);

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Routes>
          <Route path="/" element={<Login />} />
          <Route path="/dashboard" element={<RequireAuth><Dashboard /></RequireAuth>} />
          <Route path="/exam" element={<RequireAuth><Exam /></RequireAuth>} />
          <Route path="/updates" element={<RequireAuth><Updates /></RequireAuth>} />
          <Route path="/updates/:id" element={<RequireAuth><Updates /></RequireAuth>} />
          <Route path="/admin" element={<RequireAuth><AdminLayout /></RequireAuth>}>
            <Route index element={<AdminOverview />} />
            <Route path="nodes" element={<AdminNodes />} />
            <Route path="students" element={<AdminStudents />} />
            <Route path="templates" element={<AdminTemplates />} />
            <Route path="blueprints" element={<AdminBlueprints />} />
            <Route path="blueprints/new" element={<BlueprintEditor />} />
            <Route path="blueprints/:id" element={<BlueprintEditor />} />
            <Route path="labs" element={<AdminLabs />} />
            <Route path="notes" element={<AdminNotes />} />
            <Route path="updates" element={<AdminUpdates />} />
            <Route path="whatsapp" element={<AdminWhatsApp />} />
            <Route path="desk" element={<AdminDesk />} />
            <Route path="jobs" element={<AdminJobs />} />
            <Route path="audit" element={<AdminAudit />} />
            <Route path="settings" element={<AdminSettings />} />
          </Route>
          <Route path="/console/:node/:type/:vmid" element={<RequireAuth><Console /></RequireAuth>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        <CommandPalette />
        <ToastViewport />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
