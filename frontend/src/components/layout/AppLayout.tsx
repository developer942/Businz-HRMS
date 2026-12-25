import React, { useState, useEffect, Suspense, useCallback, useTransition, useRef } from 'react';
import { Sidebar } from './Sidebar';
import { Header } from './Header';
import { useHRMS } from '../../context/HRMSContext';
import { ModuleName } from '../../types/hrms';

// Dashboard stays eager; all feature routes load on demand to keep mobile startup lean.
import { Dashboard } from '../dashboard/Dashboard';
import { MobileBottomNav } from './MobileBottomNav';
import { isCeoOrHrUser } from '../../services/authService';
import { isModuleEntitledForUser } from '../../utils/roleAccess';
import { lazyWithRetry } from '../../utils/lazyWithRetry';
import { ErrorBoundary } from '../common/ErrorBoundary';
import { ModuleLoadingFallback } from '../common/ModuleLoadingFallback';

const EmployeeList = lazyWithRetry(() => import('../employees/EmployeeList'), 'EmployeeList');
const FaceAttendance = lazyWithRetry(() => import('../attendance/FaceAttendance'), 'FaceAttendance');
const LeaveManagement = lazyWithRetry(() => import('../leave/LeaveManagement'), 'LeaveManagement');
const ShiftManagement = lazyWithRetry(() => import('../shift/ShiftManagement'), 'ShiftManagement');
const TaskManagement = lazyWithRetry(() => import('../tasks/TaskManagement'), 'TaskManagement');
const ExpenseManagement = lazyWithRetry(() => import('../finance/ExpenseManagement'), 'ExpenseManagement');
const AttendanceReportsView = lazyWithRetry(() => import('../attendance/AttendanceReportsView'), 'AttendanceReportsView');
const UserProfile = lazyWithRetry(() => import('../profile/UserProfile'), 'UserProfile');
const AccountsPaymentDashboard = lazyWithRetry(() => import('../finance/AccountsPaymentDashboard'), 'AccountsPaymentDashboard');
const AIAssistantWidget = lazyWithRetry(() => import('../ai/AIAssistantWidget'), 'AIAssistantWidget');

// Secondary heavy modules.
const GpsGeofencePortal = lazyWithRetry(() => import('../attendance/GpsGeofencePortal'), 'GpsGeofencePortal');
const OvertimeManagementModule = lazyWithRetry(() => import('../overtime/OvertimeManagementModule'), 'OvertimeManagementModule');
const PerformanceTracking = lazyWithRetry(() => import('../performance/PerformanceTracking'), 'PerformanceTracking');
const RecruitmentPipeline = lazyWithRetry(() => import('../recruitment/RecruitmentPipeline'), 'RecruitmentPipeline');
const PayrollManagement = lazyWithRetry(() => import('../payroll/PayrollManagement'), 'PayrollManagement');
const AdvanceSalaryManagement = lazyWithRetry(() => import('../payroll/AdvanceSalaryManagement'), 'AdvanceSalaryManagement');
const Organization = lazyWithRetry(() => import('../organization/Organization'), 'Organization');
const AssetManagement = lazyWithRetry(() => import('../assets/AssetManagement'), 'AssetManagement');
const Settings = lazyWithRetry(() => import('../settings/Settings'), 'Settings');
const MyPlanPage = lazyWithRetry(() => import('../billing/MyPlanPage'), 'MyPlanPage');
const TrackingModule = lazyWithRetry(() => import('../tracking/TrackingModule'), 'TrackingModule');
const CustomerModule = lazyWithRetry(() => import('../customer/CustomerModule'), 'CustomerModule');
const WhatsAppCRMModule = lazyWithRetry(() => import('../whatsapp-crm/WhatsAppCRMModule'), 'WhatsAppCRMModule');
const CallTrackingModule = lazyWithRetry(() => import('../call-tracking/CallTrackingModule'), 'CallTrackingModule');
const PettyCashManagement = lazyWithRetry(() => import('../petty-cash/PettyCashManagement'), 'PettyCashManagement');
const FieldAllowanceModule = lazyWithRetry(() => import('../field-allowance/FieldAllowanceModule'), 'FieldAllowanceModule');
const NotificationCenter = lazyWithRetry(() => import('../notifications/NotificationCenter').then(m => ({ default: m.NotificationCenter })), 'NotificationCenter');
import { GlobalToastContainer } from '../common/GlobalToastContainer';

interface AppLayoutProps {
    onLogout?: () => void;
}

type QuickAddModalType = 'employee' | 'leave' | 'wfh' | 'task' | 'expense' | 'overtime' | 'shift' | 'advance_salary' | null;

interface ModuleViewportProps {
    activeModule: ModuleName;
    quickAddModal: QuickAddModalType;
    onCloseQuickAdd: () => void;
    onLogout?: () => void;
    currentUser: any;
    hasPermission: (module: ModuleName, action: 'view' | 'create' | 'edit' | 'delete' | 'approve') => boolean;
}

// Memoized viewport prevents Sidebar hover expand/collapse from re-rendering the entire active module!
const MemoizedModuleViewport: React.FC<ModuleViewportProps> = React.memo(({
    activeModule,
    quickAddModal,
    onCloseQuickAdd,
    onLogout,
    currentUser,
    hasPermission
}) => {
    if (!isModuleEntitledForUser(activeModule, currentUser)) {
        return (
            <div className="card" style={{ textAlign: 'center', padding: '60px 24px', maxWidth: 560, margin: '40px auto' }}>
                <h2 style={{ fontSize: '1.35rem', color: '#0E7490', marginBottom: '10px' }}>Module Not Included in Your Plan</h2>
                <p style={{ color: '#64748B', fontSize: '0.92rem' }}>
                    The <strong>{activeModule.replace(/_/g, ' ')}</strong> module is currently disabled for your company workspace.
                    Contact your BUSINZ administrator to enable this module on your subscription plan.
                </p>
            </div>
        );
    }

    if (activeModule !== 'my_plan' && !hasPermission(activeModule, 'view')) {
        return (
            <div className="card" style={{ textAlign: 'center', padding: '60px 20px' }}>
                <h2 style={{ fontSize: '1.4rem', color: 'var(--accent-rose)', marginBottom: '12px' }}>Access Restricted</h2>
                <p style={{ color: 'var(--text-muted)' }}>
                    Your current role does not have permission to view the <strong>{activeModule}</strong> module.
                </p>
                <p style={{ fontSize: '0.85rem', color: 'var(--text-secondary)', marginTop: '8px' }}>
                    Use the <strong>Role Switcher</strong> in the top header to change your role (e.g. to Super Admin) to access this page.
                </p>
            </div>
        );
    }

    switch (activeModule) {
        case 'dashboard':
            return <Dashboard />;
        case 'employees':
            return <EmployeeList openAddModal={quickAddModal === 'employee'} onCloseQuickAdd={onCloseQuickAdd} />;
        case 'face_attendance':
            return <FaceAttendance key="daily" mode="daily" />;
        case 'attendance_log':
            return <FaceAttendance key="log" mode="log" />;
        case 'attendance':
            return <AttendanceReportsView title="Attendance Report" subtitle="Real-time attendance logs, muster roll verification, and departmental reports." includeCallReports />;
        case 'gps_geofence':
            return <GpsGeofencePortal />;
        case 'leaves':
            return <LeaveManagement openApplyModal={quickAddModal === 'leave'} openWfhModal={quickAddModal === 'wfh'} onCloseQuickAdd={onCloseQuickAdd} />;
        case 'shifts':
            return <ShiftManagement openAddModal={quickAddModal === 'shift'} onCloseQuickAdd={onCloseQuickAdd} />;
        case 'overtime':
            return <OvertimeManagementModule openRequestModal={quickAddModal === 'overtime'} onCloseQuickAdd={onCloseQuickAdd} />;
        case 'performance':
            return <PerformanceTracking />;
        case 'tasks':
            return <TaskManagement openAddModal={quickAddModal === 'task'} onCloseQuickAdd={onCloseQuickAdd} />;
        case 'recruitment':
            return <RecruitmentPipeline />;
        case 'finance':
        case 'field_allowance':
            return <FieldAllowanceModule />;
        case 'payroll':
            return <PayrollManagement />;
        case 'advance_salary':
            return <AdvanceSalaryManagement openAddModal={quickAddModal === 'advance_salary'} onCloseQuickAdd={onCloseQuickAdd} />;
        case 'petty_cash':
            return <PettyCashManagement />;
        case 'accounts_payment':
            return <AccountsPaymentDashboard />;
        case 'reports':
            return <AttendanceReportsView includeCallReports />;
        case 'organization':
            return <Organization />;
        case 'assets':
            return <AssetManagement />;
        case 'settings':
            return <Settings onLogout={onLogout} />;
        case 'my_plan':
            return <MyPlanPage />;
        case 'profile':
            return <UserProfile onLogout={onLogout} isEmbedded={false} />;
        case 'tracking':
            return <TrackingModule />;
        case 'customer_data':
            return <CustomerModule />;
        case 'whatsapp_crm':
            return <WhatsAppCRMModule />;
        case 'call_tracking':
            return <CallTrackingModule />;
        case 'notifications':
            return <NotificationCenter />;
        default:
            return <Dashboard />;
    }
});

export const AppLayout: React.FC<AppLayoutProps> = ({ onLogout }) => {
    // Folded by default: sidebar smoothly shifts the main workspace when expanded so content is never covered
    const [isPinned, setIsPinned] = useState(false);
    const [isHovered, setIsHovered] = useState(false);
    const [isMobileOpen, setIsMobileOpen] = useState(false);
    const [isMobile, setIsMobile] = useState<boolean>(() =>
        typeof window !== 'undefined' ? window.innerWidth <= 1024 : false
    );
    const { activeModule, setActiveModule, hasPermission, currentUser, switchRole } = useHRMS();

    // Concurrent navigation transition: paints active sidebar highlight + loading feedback on the first frame
    // (< 20ms) while heavy target modules mount/hydrate without blocking pointer/input events.
    const [isNavPending, startNavTransition] = useTransition();
    const [pendingModule, setPendingModule] = useState<ModuleName | null>(null);
    const isMobileRef = useRef(isMobile);
    isMobileRef.current = isMobile;

    useEffect(() => {
        if (pendingModule && pendingModule === activeModule) {
            setPendingModule(null);
        }
    }, [activeModule, pendingModule]);

    // If Super Admin turns off the currently open module while the user is signed in,
    // immediately return them to Dashboard (Home) without logging out or showing a lock screen.
    useEffect(() => {
        if (activeModule !== 'dashboard' && !isModuleEntitledForUser(activeModule, currentUser)) {
            setActiveModule('dashboard');
        }
    }, [activeModule, currentUser?.companyId, currentUser?.isGrandfathered, currentUser?.enabledModules, setActiveModule]);

    // AI Assistant restricted strictly to HR / CEO roles AND enabled ai_chatbot module entitlement
    const isHrOrCeo = isCeoOrHrUser(currentUser);
    const showChatBot = isHrOrCeo && isModuleEntitledForUser('ai_chatbot', currentUser);

    // Quick Add modal states
    const [quickAddModal, setQuickAddModal] = useState<QuickAddModalType>(null);

    useEffect(() => {
        (window as any).__setModule = (mod: string) => setActiveModule(mod as any);
        (window as any).__switchRole = (role: string) => switchRole(role as any);
    }, [setActiveModule, switchRole]);

    // Monitor viewport resize for responsive mobile detection
    useEffect(() => {
        const handleResize = () => {
            const mobile = window.innerWidth <= 1024;
            setIsMobile(mobile);
            if (!mobile) {
                setIsMobileOpen(false);
            } else {
                setIsHovered(false);
            }
        };
        window.addEventListener('resize', handleResize);
        return () => window.removeEventListener('resize', handleResize);
    }, []);

    // Close mobile sidebar on module change and transition target module cleanly
    const handleSelectModule = useCallback((mod: ModuleName) => {
        setPendingModule(mod);
        startNavTransition(() => {
            setActiveModule(mod);
        });
        if (isMobileRef.current) {
            setIsMobileOpen(false);
        }
    }, [setActiveModule, startNavTransition]);

    const toggleSidebar = useCallback(() => {
        if (isMobileRef.current) {
            setIsMobileOpen(prev => !prev);
        } else {
            setIsPinned(prev => !prev);
        }
    }, []);

    const handleCloseMobile = useCallback(() => setIsMobileOpen(false), []);
    const handleTogglePin = useCallback(() => setIsPinned(prev => !prev), []);
    const handleHoverChange = useCallback((hovered: boolean) => {
        if (!isMobileRef.current) {
            setIsHovered(hovered);
        }
    }, []);
    const handleCloseQuickAdd = useCallback(() => setQuickAddModal(null), []);
    const handleOpenQuickAdd = useCallback((type: any) => {
        if (type === 'employee') handleSelectModule('employees');
        if (type === 'leave') handleSelectModule('leaves');
        if (type === 'shift') handleSelectModule('shifts');
        if (type === 'task') handleSelectModule('tasks');
        if (type === 'expense') handleSelectModule('finance');
        if (type === 'overtime') handleSelectModule('overtime');
        if (type === 'advance_salary') handleSelectModule('advance_salary');
        setQuickAddModal(type);
    }, [handleSelectModule]);
    const handleResetToDashboard = useCallback(() => setActiveModule('dashboard'), [setActiveModule]);
    const handleToastNavigate = useCallback((mod: string) => handleSelectModule(mod as ModuleName), [handleSelectModule]);
    const handleOpenSidebarMobile = useCallback(() => setIsMobileOpen(true), []);

    const isMainExpanded = isMobile ? isMobileOpen : (isPinned || isHovered);

    return (
        <div className="hrms-layout">
            {/* Mobile Drawer Backdrop Overlay */}
            {isMobile && isMobileOpen && (
                <div
                    className="sidebar-backdrop"
                    onClick={handleCloseMobile}
                    aria-label="Close Sidebar Overlay"
                />
            )}

            <Sidebar
                isCollapsed={!isMainExpanded}
                isPinned={isPinned}
                isMobileOpen={isMobileOpen}
                onCloseMobile={handleCloseMobile}
                onTogglePin={handleTogglePin}
                onHoverChange={handleHoverChange}
                toggleSidebar={toggleSidebar}
                onLogout={onLogout}
                pendingModule={pendingModule}
                onSelectModule={handleSelectModule}
            />

            <div className={`hrms-main-wrapper ${!isMainExpanded ? 'sidebar-collapsed' : ''}`}>
                <Header
                    toggleSidebar={toggleSidebar}
                    isSidebarCollapsed={!isMainExpanded}
                    onLogout={onLogout}
                    onOpenQuickAdd={handleOpenQuickAdd}
                />

                {/* Subtle top transition bar for immediate visual feedback during module transitions */}
                {(isNavPending || (pendingModule && pendingModule !== activeModule)) && (
                    <div
                        role="progressbar"
                        aria-label="Loading module"
                        style={{
                            position: 'fixed',
                            top: 0,
                            left: 0,
                            right: 0,
                            height: '3px',
                            background: 'linear-gradient(90deg, #0E7490 0%, #06B6D4 50%, #0E7490 100%)',
                            zIndex: 99999,
                            pointerEvents: 'none'
                        }}
                    />
                )}

                <main className={`hrms-content ${activeModule === 'whatsapp_crm' ? 'hrms-content-app-view' : ''}`}>
                    <ErrorBoundary fallbackTitle={`Error loading ${activeModule}`} onReset={handleResetToDashboard}>
                        <Suspense fallback={<ModuleLoadingFallback />}>
                            <MemoizedModuleViewport
                                activeModule={activeModule}
                                quickAddModal={quickAddModal}
                                onCloseQuickAdd={handleCloseQuickAdd}
                                onLogout={onLogout}
                                currentUser={currentUser}
                                hasPermission={hasPermission}
                            />
                        </Suspense>
                    </ErrorBoundary>
                </main>
            </div>

            {/* Multilingual AI HRMS Assistant Floating Widget (CEO & HR roles) */}
            {showChatBot && (
                <Suspense fallback={null}>
                    <AIAssistantWidget hideDesktopTrigger={!isMobile && activeModule !== 'dashboard'} />
                </Suspense>
            )}

            {/* Global Enterprise Toast Container (Deduplicated Across Tabs) */}
            <GlobalToastContainer onNavigate={handleToastNavigate} />

            {/* Role-based Mobile Bottom Navigation (Hidden on desktop > 1024px via CSS) */}
            <MobileBottomNav onOpenSidebar={handleOpenSidebarMobile} />
        </div>
    );
};
