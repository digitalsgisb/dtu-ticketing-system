import React from "react";
import ReactDOM from "react-dom/client";
import { BrowserRouter, Navigate, Outlet, Route, Routes } from "react-router-dom";
import { AuthProvider, useAuth } from "./auth";
import { I18nProvider } from "./i18n";
import { PwaProvider } from "./pwa";
import { Layout } from "./components/Layout";
import { Loading } from "./components/UI";
import { PhotoPopup } from "./components/PhotoPopup";
import { LoginPage } from "./pages/Login";
import { DashboardPage } from "./pages/Dashboard";
import { ProjectsPage } from "./pages/Projects";
import { ProjectDetailPage } from "./pages/ProjectDetail";
import { TicketsPage } from "./pages/Tickets";
import { TicketDetailPage } from "./pages/TicketDetail";
import { RequestDetailPage, RequestsPage } from "./pages/Requests";
import { AdminPage } from "./pages/Admin";
import { NotificationsPage } from "./pages/Notifications";
import { PublicIssuePage, PublicRequestPage, TrackingPage } from "./pages/Public";
import { WallboardPage } from "./pages/Wallboard";
import { BriefingProjectPage, ProgressBriefingPage } from "./pages/Briefing";
import { PublicShowcaseDetailPage, PublicShowcasePage, ShowcasePage } from "./pages/Showcase";
import { LinksPage } from "./pages/Links";
import { ProfilePage } from "./pages/Profile";
import { SystemMonitorPage } from "./pages/SystemMonitor";
import "./styles.css";
import "./pages/wallboard-display.css";
import "./pages/projects.css";
import "./pages/dashboard-welcome.css";
import "./pages/system-monitor.css";
import "./pages/project-detail.css";
import "./components/photo-popup.css";
const MonthlyReviewPage = React.lazy(() => import("./pages/MonthlyReview").then(module => ({ default: module.MonthlyReviewPage })));
const ChristmasTreePage = React.lazy(() => import("./pages/ChristmasTree").then(module => ({ default: module.ChristmasTreePage })));
const FactoryMapPage = React.lazy(() => import("./pages/FactoryMap").then(module => ({ default: module.FactoryMapPage })));

function Protected() {
  const { user, loading } = useAuth();
  if (loading) return <Loading />;
  return user ? <Outlet /> : <Navigate to="/login" replace />;
}

function LoginRoute() {
  const { user, loading } = useAuth();
  if (loading) return <Loading />;
  return user ? <Navigate to="/" replace /> : <LoginPage />;
}

function LeadProtected() {
  const { user } = useAuth();
  return user?.role === "admin" || user?.role === "lead" ? <Outlet /> : <Navigate to="/" replace />;
}

function AdminProtected() {
  const { user } = useAuth();
  return user?.role === "admin" ? <Outlet /> : <Navigate to="/" replace />;
}

function App() {
  return <Routes>
    <Route path="/p/:token" element={<PublicIssuePage />} />
    <Route path="/request" element={<PublicRequestPage />} />
    <Route path="/track/:token" element={<TrackingPage />} />
    <Route path="/wallboard" element={<WallboardPage />} />
    <Route path="/showcase/:token/projects/:projectId" element={<PublicShowcaseDetailPage />} />
    <Route path="/showcase/:token" element={<PublicShowcasePage />} />
    <Route path="/login" element={<LoginRoute />} />
    <Route element={<Protected />}><Route element={<Layout />}>
      <Route index element={<DashboardPage />} />
      <Route path="system-monitor" element={<SystemMonitorPage />} />
      <Route path="iot-health" element={<Navigate to="/system-monitor" replace />} />
      <Route path="factory-map" element={<React.Suspense fallback={<Loading />}><FactoryMapPage /></React.Suspense>} />
      <Route path="team-projects" element={<Navigate to="/projects" replace />} />
      <Route path="my-projects" element={<Navigate to="/projects" replace />} />
      <Route path="projects" element={<ProjectsPage />} />
      <Route path="projects/:id" element={<ProjectDetailPage />} />
      <Route path="links" element={<LinksPage />} />
      <Route path="profile" element={<ProfilePage />} />
      <Route path="tickets" element={<TicketsPage />} />
      <Route path="tickets/:id" element={<TicketDetailPage />} />
      <Route element={<LeadProtected />}>
        <Route path="christmas-tree" element={<React.Suspense fallback={<Loading />}><ChristmasTreePage /></React.Suspense>} />
        <Route path="monthly-review" element={<React.Suspense fallback={<Loading />}><MonthlyReviewPage /></React.Suspense>} />
        <Route path="requests" element={<RequestsPage />} />
        <Route path="requests/:id" element={<RequestDetailPage />} />
        <Route path="briefing" element={<ProgressBriefingPage />} />
        <Route path="briefing/:id" element={<BriefingProjectPage />} />
        <Route path="showcase" element={<ShowcasePage />} />
      </Route>
      <Route element={<AdminProtected />}><Route path="admin" element={<AdminPage />} /></Route>
      <Route path="notifications" element={<NotificationsPage />} />
    </Route></Route>
    <Route path="*" element={<Navigate to="/" replace />} />
  </Routes>;
}

ReactDOM.createRoot(document.getElementById("root")!).render(<React.StrictMode><BrowserRouter><PhotoPopup /><I18nProvider><PwaProvider><AuthProvider><App /></AuthProvider></PwaProvider></I18nProvider></BrowserRouter></React.StrictMode>);
