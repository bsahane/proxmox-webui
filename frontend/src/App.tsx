import { Suspense, lazy, useEffect, type ReactElement } from 'react';
import { BrowserRouter, Routes, Route, Navigate, useLocation } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { CommandPalette } from '@/components/command-palette';
import { ToastViewport } from '@/components/ui/toast';
import { useAuthStore } from '@/stores/auth-store';
import { proxmoxApi } from '@/services/proxmox-api';
import { usePublicSettings } from '@/lib/lab';
import Login from '@/pages/Login';
import Dashboard from '@/pages/Dashboard';

// Sign-in and the lab load at once; the rest when first opened, so a student never downloads the admin area.
const Exam = lazy(() => import('@/pages/Exam'));
const Updates = lazy(() => import('@/pages/Updates'));
const Console = lazy(() => import('@/pages/Console'));
const Courses = lazy(() => import('@/pages/Courses'));
const CourseDetail = lazy(() => import('@/pages/CourseDetail'));
const CorporateTraining = lazy(() => import('@/pages/CorporateTraining'));
const Verify = lazy(() => import('@/pages/Verify'));
const Privacy = lazy(() => import('@/pages/Privacy'));
const CorporateReport = lazy(() => import('@/pages/CorporateReport'));
const MyCourse = lazy(() => import('@/pages/MyCourse'));
const AdminEnquiries = lazy(() => import('@/pages/AdminEnquiries'));
const AdminGrowth = lazy(() => import('@/pages/AdminGrowth'));
const AdminClasses = lazy(() => import('@/pages/AdminClasses'));
const AdminCertificates = lazy(() => import('@/pages/AdminCertificates'));
const AdminDoubts = lazy(() => import('@/pages/AdminDoubts'));
const AdminPlacements = lazy(() => import('@/pages/AdminPlacements'));
const AdminCorporate = lazy(() => import('@/pages/AdminCorporate'));
const AdminLayout = lazy(() => import('@/pages/Admin'));
const AdminSettings = lazy(() => import('@/pages/Admin').then((m) => ({ default: m.AdminSettings })));
const AdminOverview = lazy(() => import('@/pages/AdminOverview'));
const AdminNodes = lazy(() => import('@/pages/AdminNodes'));
const AdminStudents = lazy(() => import('@/pages/AdminStudents'));
const AdminBlueprints = lazy(() => import('@/pages/AdminBlueprints'));
const BlueprintEditor = lazy(() => import('@/pages/AdminBlueprints').then((m) => ({ default: m.BlueprintEditor })));
const AdminTemplates = lazy(() => import('@/pages/AdminTemplates'));
const AdminLabs = lazy(() => import('@/pages/AdminLabs'));
const AdminGlance = lazy(() => import('@/pages/AdminGlance'));
const AdminFees = lazy(() => import('@/pages/AdminFees'));
const AdminCourses = lazy(() => import('@/pages/AdminFees').then((m) => ({ default: m.AdminCourses })));
const AdminExams = lazy(() => import('@/pages/AdminExams'));
const AdminNotes = lazy(() => import('@/pages/AdminNotes'));
const AdminUpdates = lazy(() => import('@/pages/AdminUpdates'));
const AdminWhatsApp = lazy(() => import('@/pages/AdminWhatsApp'));
const AdminDesk = lazy(() => import('@/pages/AdminDesk'));
const AdminJobs = lazy(() => import('@/pages/AdminJobs'));
const AdminAudit = lazy(() => import('@/pages/AdminAudit'));
const AdminStaff = lazy(() => import('@/pages/AdminStaff'));

const queryClient = new QueryClient({
  defaultOptions: { queries: { retry: 1, refetchOnWindowFocus: true } },
});

function RequireAuth({ children }: { children: ReactElement }) {
  const signedIn = useAuthStore((s) => s.username !== null);
  const location = useLocation();
  if (!signedIn) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return children;
}

/** "/": first-run setup and signed-in accounts route to their home; visitors get the course page. */
function Home() {
  const signedIn = useAuthStore((s) => s.username !== null);
  const appOnlyStaff = useAuthStore((s) => s.isStaff && !s.isStudent && !s.hasPveAdmin);
  const setup = usePublicSettings();
  if (signedIn && appOnlyStaff) return <Navigate to="/admin" replace />;
  if (signedIn || setup.data?.configured === false) return <Login />;
  if (setup.isLoading) return <div className="min-h-screen" aria-busy="true" />;
  return <Courses />;
}

function DashboardRoute() {
  const appOnlyStaff = useAuthStore((s) => s.isStaff && !s.isStudent && !s.hasPveAdmin);
  if (appOnlyStaff) return <Navigate to="/admin" replace />;
  return <Dashboard />;
}

export default function App() {
  const signedIn = useAuthStore((s) => s.username !== null);
  const refreshSession = useAuthStore((s) => s.refreshSession);

  // Verify the HttpOnly el_session cookie on startup so stale local metadata is cleared and updated roles/CSRF apply.
  useEffect(() => {
    refreshSession().catch(() => {});
  }, [refreshSession]);

  // Proxmox tickets expire after 2 h; exams run longer. Renew every 15 min while signed in, and verify session + renew
  // as soon as the tab is back or the network returns (timers don't run while a laptop sleeps).
  useEffect(() => {
    if (!signedIn) return;
    const renew = () => {
      proxmoxApi.renew().catch(() => {});
      refreshSession().catch(() => {});
    };
    const wake = () => {
      if (document.visibilityState === 'visible') {
        refreshSession().catch(() => {});
        proxmoxApi.renewIfStale(5 * 60 * 1000).catch(() => {});
      }
    };
    const id = setInterval(renew, 15 * 60 * 1000);
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('online', wake);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('online', wake);
    };
  }, [signedIn, refreshSession]);

  return (
    <QueryClientProvider client={queryClient}>
      <BrowserRouter>
        <Suspense fallback={<div className="min-h-screen" aria-busy="true" />}>
        <Routes>
          <Route path="/" element={<Home />} />
          <Route path="/login" element={<Login />} />
          <Route path="/courses" element={<Courses />} />
          <Route path="/courses/:slug" element={<CourseDetail />} />
          <Route path="/corporate" element={<CorporateTraining />} />
          <Route path="/corporate/:code" element={<CorporateReport />} />
          <Route path="/verify" element={<Verify />} />
          <Route path="/verify/:code" element={<Verify />} />
          <Route path="/privacy" element={<Privacy />} />
          <Route path="/dashboard" element={<RequireAuth><DashboardRoute /></RequireAuth>} />
          <Route path="/course" element={<RequireAuth><MyCourse /></RequireAuth>} />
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
            <Route path="classes" element={<AdminClasses />} />
            <Route path="certificates" element={<AdminCertificates />} />
            <Route path="enquiries" element={<AdminEnquiries />} />
            <Route path="growth" element={<AdminGrowth />} />
            <Route path="doubts" element={<AdminDoubts />} />
            <Route path="placements" element={<AdminPlacements />} />
            <Route path="corporate" element={<AdminCorporate />} />
            <Route path="exams" element={<AdminExams />} />
            <Route path="glance" element={<AdminGlance />} />
            <Route path="fees" element={<AdminFees />} />
            <Route path="courses" element={<AdminCourses />} />
            <Route path="notes" element={<AdminNotes />} />
            <Route path="updates" element={<AdminUpdates />} />
            <Route path="whatsapp" element={<AdminWhatsApp />} />
            <Route path="desk" element={<AdminDesk />} />
            <Route path="staff" element={<AdminStaff />} />
            <Route path="jobs" element={<AdminJobs />} />
            <Route path="audit" element={<AdminAudit />} />
            <Route path="settings" element={<AdminSettings />} />
          </Route>
          <Route path="/console/:node/:type/:vmid" element={<RequireAuth><Console /></RequireAuth>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
        </Suspense>
        <CommandPalette />
        <ToastViewport />
      </BrowserRouter>
    </QueryClientProvider>
  );
}
