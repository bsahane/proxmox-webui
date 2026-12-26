import axios, { AxiosError, type AxiosInstance, type InternalAxiosRequestConfig } from 'axios';
import Cookies from 'js-cookie';
import type { StartedExam } from '@/types/proxmox';
import type {
  BillingSettingsInput,
  BillingSettingsView,
  CertificateEligibility,
  CertificateGates,
  CourseInput,
  EnrolmentStatus,
  EnrolmentTerms,
  FeeBook,
  FeeCoupon,
  FeeCouponInput,
  FinancialReports,
  OwnerDigestData,
  OwnerState,
  PaymentMethod,
  PaymentOrder,
} from '@/types/proxmox';
import type {
  AchievementsView, AdminExamBooking, AdminPlacementApplication, AdminPublicSiteResponse, AdminReferralItem, AdmitLeadInput, AdmitLeadResult,
  ApplicationStatus, AttendanceMark, BatchAdminItem, BatchClasses, BatchMetaInput, BookingResult, BookingStatus,
  CampaignPreview, CampaignSegmentId, Certificate, ClassAlerts, CorporateClient, CorporateClientInput, CorporateEnquiryInput,
  CorporateProposal, CorporateProposalInput, CorporateReport,
  CourseLesson, DemoBookingAdmin, DemoBookingRequest, DemoBookingStatus, DemoSlotAdmin, DemoSlotInput, DoubtItem,
  DoubtThread, Enquiry, EnquiryInput, EnquiryStatus, ExamSlot, ExamSlotInput, GrowthSettings, Institute,
  InterviewBookingStatus, InterviewSlotInput, InterviewsResponse, LeadTimeline, LessonInput,
  ManualLeadInput, MyCourse, PlacementJob, PlacementJobInput, PublicCertificate, PublicCourse,
  PublicCourseDetailResponse, PublicHomeResponse, PublicTestimonialInput, PublicTrainerInput, SessionInput,
  StudentLessonView, StudentProfile, StudentProfileInput, StudentReferralsView, StudentTodayView, SurveyPace,
} from '@/types/proxmox';
import type {
  AdminPost, Audience, AiProviderInput, AutoSentDeskMessage, DeskMessage, MyNotificationsResponse, NotificationSettings,
  NotificationSettingsPatch, NumberUse, DeskState, StudyHelp, PostInput, UpdateItem, WhatsAppBroadcast,
  WhatsAppContact, WhatsAppNumber, WhatsAppRecipient, WhatsAppState,
} from '@/types/proxmox';
import type {
  AdminNote, AdminSettings, AuditEntry, AuthenticatedSessionView, AutoscaleSettings, Blueprint, BlueprintCheck,
  BlueprintSpec, BulkResult, Cohort, CourseNote, CreateStudentsResult, Credential, ExamAttempt, ExamProgress,
  HostChange, IdleLab, Job, Lab, LabAction, LabNetwork, Machine, NewStudent, NodesFleetResponse, NoteInput,
  PointDailyUsageEntry, PointLedgerEntry, PowerAction, PowerDriver, ProxmoxNodeItem, PublicSettings, Readiness,
  ReadinessCheck, Realm, Schedules, SessionView, StaffRole, StaffUser, StaffUserInput, Student,
  StudentFleetResponse, StudentPointsSummary, TemplateSource, WalkInStudentInput,
} from '@/types/proxmox';

export interface SessionMeta {
  username: string;
  displayName: string;
  roles: StaffRole[];
  isStudent: boolean;
  isAlumni?: boolean;
  hasPveAdmin: boolean;
  ownerClaimed: boolean;
  csrfToken: string;
  timestamp: number;
}

// Everything goes through the same-origin backend API proxy; Proxmox tickets stay encrypted in Postgres behind HttpOnly el_session.
const authApi = axios.create({ baseURL: '/api/auth/', timeout: 25000 });
const backend = axios.create({ baseURL: '/api/autostop/', timeout: 15000 });
const labsApi = axios.create({ baseURL: '/api/labs/', timeout: 185000 });
const settingsApi = axios.create({ baseURL: '/api/settings/', timeout: 20000 });
// Applying SDN can take minutes.
const adminApi = axios.create({ baseURL: '/api/admin/', timeout: 6 * 60_000 });
const updatesApi = axios.create({ baseURL: '/api/updates/', timeout: 20000 });
const messagingApi = axios.create({ baseURL: '/api/admin/messaging/', timeout: 130_000 }); // starting a WhatsApp number is slow
const academyApi = axios.create({ baseURL: '/api/admin/academy/', timeout: 30_000 });
const publicApi = axios.create({ baseURL: '/api/public/', timeout: 15_000 }); // no session: anyone may use it
const meApi = axios.create({ baseURL: '/api/me/', timeout: 20000 });

const SESSION_META_KEY = 'skynet_session_meta';
const LEGACY_SESSION_KEY = 'proxmox_session';
const SESSION_LIFETIME = 12 * 60 * 60 * 1000; // 12 h app session lifetime

let sessionMeta: SessionMeta | null = null;
let renewedAt = 0;
let renewing: Promise<AuthenticatedSessionView | null> | null = null;
let onUnauthorized: () => void = () => {};
let onSessionUpdate: (meta: SessionMeta | null) => void = () => {};

function clearLegacyArtifacts() {
  try {
    localStorage.removeItem(LEGACY_SESSION_KEY);
  } catch {
    /* ignore storage errors */
  }
  Cookies.remove('PVEAuthCookie', { path: '/' });
}

clearLegacyArtifacts();

const withCsrf = (config: InternalAxiosRequestConfig) => {
  if (sessionMeta?.csrfToken && (config.method ?? 'get').toLowerCase() !== 'get') {
    config.headers['X-CSRF-Token'] = sessionMeta.csrfToken;
  }
  return config;
};

const SKIP_RENEW_AUTH_PATHS = /^(?:\/?)(?:login|forgot-password|reset-password|session|renew|logout|password)(?:[/?]|$)/;

function attachAuthInterceptors(client: AxiosInstance, isAuthClient = false) {
  client.interceptors.request.use(withCsrf);
  // A 401 after a laptop sleep or a dropped connection can sometimes be renewed; renew once and retry before signing out.
  client.interceptors.response.use(undefined, async (err: AxiosError) => {
    const config = err.config as (InternalAxiosRequestConfig & { _renewed?: boolean }) | undefined;
    if (
      err.response?.status !== 401 ||
      !sessionMeta ||
      !config ||
      (isAuthClient && SKIP_RENEW_AUTH_PATHS.test(config.url ?? ''))
    ) {
      return Promise.reject(err);
    }
    if (!config._renewed) {
      config._renewed = true;
      try {
        const refreshed = await proxmoxApi.renew();
        if (refreshed) return await client.request(config);
      } catch (retryErr) {
        if (!(retryErr instanceof AxiosError) || retryErr.response?.status !== 401) {
          return Promise.reject(retryErr);
        }
      }
    }
    onUnauthorized();
    return Promise.reject(err);
  });
}

attachAuthInterceptors(authApi, true);
attachAuthInterceptors(backend);
attachAuthInterceptors(labsApi);
attachAuthInterceptors(settingsApi);
attachAuthInterceptors(adminApi);
attachAuthInterceptors(updatesApi);
attachAuthInterceptors(messagingApi);
attachAuthInterceptors(academyApi);
attachAuthInterceptors(meApi);

/** Turn axios failures into sentences a student or staff member can act on. */
export function explain(err: unknown, fallback = 'Something went wrong.'): string {
  if (err instanceof AxiosError) {
    if (!err.response) return 'Can’t reach the server. Check your connection and try again.';
    const s = err.response.status;
    const data = err.response.data as { message?: string; error?: { message?: string } } | undefined;
    if (s === 401) return data?.message || 'Your session has ended. Sign in again.';
    if (s === 403) return data?.message ?? 'Your account isn’t allowed to do that.';
    if (data?.message) return data.message;
    if (data?.error?.message) return data.error.message;
    if (err.response.statusText) return err.response.statusText;
  }
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

function storeSession(view: AuthenticatedSessionView, at = Date.now()): SessionMeta {
  const meta: SessionMeta = {
    username: view.username,
    displayName: view.displayName,
    roles: view.roles,
    isStudent: view.isStudent,
    isAlumni: Boolean(view.isAlumni),
    hasPveAdmin: view.hasPveAdmin,
    ownerClaimed: view.ownerClaimed,
    csrfToken: view.csrfToken,
    timestamp: at,
  };
  sessionMeta = meta;
  renewedAt = at;
  clearLegacyArtifacts();
  try {
    localStorage.setItem(SESSION_META_KEY, JSON.stringify(meta));
  } catch {
    /* ignore quota/private-mode errors */
  }
  return meta;
}

function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 5_000);
}

async function rethrowBlobError(err: unknown): Promise<never> {
  if (err instanceof AxiosError && err.response?.data instanceof Blob) {
    try {
      const text = await err.response.data.text();
      const parsed = JSON.parse(text) as { message?: string };
      if (parsed?.message) throw new Error(parsed.message);
    } catch (inner) {
      if (inner instanceof Error && !(inner instanceof SyntaxError)) throw inner;
    }
  }
  throw err;
}

export const proxmoxApi = {
  /* ── Notification hub & WhatsApp driver settings ── */

  async myNotifications(): Promise<MyNotificationsResponse> {
    return (await meApi.get<MyNotificationsResponse>('notifications')).data;
  },

  async markNotificationsRead(body: { ids?: number[]; all?: boolean }): Promise<{ marked: number }> {
    return (await meApi.post<{ marked: number }>('notifications/read', body)).data;
  },

  async notificationSettings(): Promise<NotificationSettings> {
    return (await academyApi.get<NotificationSettings>('notification-settings')).data;
  },

  async saveNotificationSettings(patch: NotificationSettingsPatch): Promise<NotificationSettings> {
    return (await academyApi.put<NotificationSettings>('notification-settings', patch)).data;
  },

  /* ── Institute: public course page, enquiries, timetable, attendance, certificates ── */

  async publicHome(): Promise<PublicHomeResponse> {
    return (await publicApi.get<PublicHomeResponse>('home')).data;
  },

  async publicCourses(): Promise<{ institute: Institute; courses: PublicCourse[] }> {
    return (await publicApi.get<{ institute: Institute; courses: PublicCourse[] }>('courses')).data;
  },

  async publicCourseBySlug(slug: string): Promise<PublicCourseDetailResponse> {
    return (await publicApi.get<PublicCourseDetailResponse>(`courses/${encodeURIComponent(slug)}`)).data;
  },

  async bookDemoSlot(slotId: number, input: DemoBookingRequest): Promise<{ ok: true; bookingId?: number }> {
    return (await publicApi.post<{ ok: true; bookingId?: number }>(`demos/${slotId}/book`, input)).data;
  },

  async sendCorporateEnquiry(input: CorporateEnquiryInput): Promise<void> {
    await publicApi.post('corporate-enquiries', input);
  },

  async institute(): Promise<Institute> {
    return (await academyApi.get<Institute>('institute')).data;
  },

  async saveInstitute(i: Institute): Promise<Institute> {
    return (await academyApi.put<Institute>('institute', i)).data;
  },

  async sendEnquiry(e: EnquiryInput): Promise<void> {
    await publicApi.post('enquiries', e);
  },

  async checkCertificate(code: string): Promise<PublicCertificate> {
    return (await publicApi.get<PublicCertificate>(`certificates/${encodeURIComponent(code)}`)).data;
  },

  async myToday(): Promise<StudentTodayView> {
    return (await meApi.get<StudentTodayView>('today')).data;
  },

  async myLessons(): Promise<StudentLessonView[]> {
    return (await meApi.get<StudentLessonView[]>('lessons')).data;
  },

  async setLessonComplete(id: number, completed: boolean): Promise<{ ok: true; lessonId: number; completed: boolean }> {
    return (await meApi.post<{ ok: true; lessonId: number; completed: boolean }>(`lessons/${id}/complete`, { completed })).data;
  },

  async courseLessons(courseId: number): Promise<CourseLesson[]> {
    return (await academyApi.get<CourseLesson[]>(`courses/${courseId}/lessons`)).data;
  },

  async createCourseLesson(courseId: number, input: LessonInput): Promise<CourseLesson> {
    return (await academyApi.post<CourseLesson>(`courses/${courseId}/lessons`, input)).data;
  },

  async updateCourseLesson(id: number, input: LessonInput): Promise<CourseLesson> {
    return (await academyApi.put<CourseLesson>(`lessons/${id}`, input)).data;
  },

  async deleteCourseLesson(id: number): Promise<void> {
    await academyApi.delete(`lessons/${id}`);
  },

  async myCourse(): Promise<MyCourse> {
    return (await meApi.get<MyCourse>('course')).data;
  },

  async enquiries(includeArchived = false): Promise<Enquiry[]> {
    return (
      await academyApi.get<Enquiry[]>('enquiries', {
        params: includeArchived ? { archived: '1' } : undefined,
      })
    ).data;
  },

  async createLead(input: ManualLeadInput): Promise<{ id: number }> {
    return (await academyApi.post<{ id: number }>('enquiries', input)).data;
  },

  async leadEvents(id: number): Promise<LeadTimeline> {
    return (await academyApi.get<LeadTimeline>(`enquiries/${id}/events`)).data;
  },

  async changeEnquiry(
    id: number,
    c: {
      status: EnquiryStatus;
      note: string;
      followUp: string | null;
      assignedTo?: string | null;
      lostReason?: string;
    },
  ): Promise<void> {
    await academyApi.patch(`enquiries/${id}`, c);
  },

  async deleteEnquiry(id: number): Promise<void> {
    await academyApi.delete(`enquiries/${id}`);
  },

  async admitLead(id: number, input: AdmitLeadInput): Promise<AdmitLeadResult> {
    return (await academyApi.post<AdmitLeadResult>(`enquiries/${id}/admit`, input)).data;
  },

  async adminBatches(): Promise<BatchAdminItem[]> {
    return (await academyApi.get<BatchAdminItem[]>('batches')).data;
  },

  async saveAdminBatch(id: string, meta: BatchMetaInput): Promise<BatchAdminItem> {
    return (await academyApi.put<BatchAdminItem>(`batches/${encodeURIComponent(id)}`, meta)).data;
  },

  async adminDemos(): Promise<{ slots: DemoSlotAdmin[]; bookings: DemoBookingAdmin[] }> {
    return (await academyApi.get<{ slots: DemoSlotAdmin[]; bookings: DemoBookingAdmin[] }>('demos')).data;
  },

  async createDemoSlot(input: DemoSlotInput): Promise<{ id: number }> {
    return (await academyApi.post<{ id: number }>('demos', input)).data;
  },

  async updateDemoSlot(id: number, input: DemoSlotInput): Promise<{ id: number }> {
    return (await academyApi.put<{ id: number }>(`demos/${id}`, input)).data;
  },

  async deleteDemoSlot(id: number): Promise<void> {
    await academyApi.delete(`demos/${id}`);
  },

  async updateDemoBooking(id: number, status: DemoBookingStatus): Promise<void> {
    await academyApi.patch(`demos/bookings/${id}`, { status });
  },

  async adminPublicSite(): Promise<AdminPublicSiteResponse> {
    return (await academyApi.get<AdminPublicSiteResponse>('public-site')).data;
  },

  async createTrainer(input: PublicTrainerInput): Promise<{ id: number }> {
    return (await academyApi.post<{ id: number }>('trainers', input)).data;
  },

  async updateTrainer(id: number, input: PublicTrainerInput): Promise<{ id: number }> {
    return (await academyApi.put<{ id: number }>(`trainers/${id}`, input)).data;
  },

  async deleteTrainer(id: number): Promise<void> {
    await academyApi.delete(`trainers/${id}`);
  },

  async createTestimonial(input: PublicTestimonialInput): Promise<{ id: number }> {
    return (await academyApi.post<{ id: number }>('testimonials', input)).data;
  },

  async updateTestimonial(id: number, input: PublicTestimonialInput): Promise<{ id: number }> {
    return (await academyApi.put<{ id: number }>(`testimonials/${id}`, input)).data;
  },

  async deleteTestimonial(id: number): Promise<void> {
    await academyApi.delete(`testimonials/${id}`);
  },

  async batchClasses(cohort: string): Promise<BatchClasses> {
    return (await academyApi.get<BatchClasses>('classes', { params: { cohort } })).data;
  },

  async addClasses(s: SessionInput & { repeat: 'none' | 'weekly' | 'weekdays'; count: number }): Promise<number> {
    return (await academyApi.post<{ added: number }>('classes', s)).data.added;
  },

  async changeClass(id: number, s: SessionInput & { cancelled: boolean }): Promise<void> {
    await academyApi.put(`classes/${id}`, s);
  },

  async deleteClass(id: number): Promise<void> {
    await academyApi.delete(`classes/${id}`);
  },

  async classMarks(id: number): Promise<{ userid: string; status: AttendanceMark }[]> {
    return (await academyApi.get<{ userid: string; status: AttendanceMark }[]>(`classes/${id}/marks`)).data;
  },

  async saveMarks(id: number, marks: { userid: string; status: AttendanceMark | 'none' }[]): Promise<{ alerted: number }> {
    return (await academyApi.put<{ alerted: number }>(`classes/${id}/marks`, { marks })).data;
  },

  async classAlerts(): Promise<ClassAlerts> {
    return (await academyApi.get<ClassAlerts>('class-alerts')).data;
  },

  async saveClassAlerts(a: ClassAlerts): Promise<ClassAlerts> {
    return (await academyApi.put<ClassAlerts>('class-alerts', a)).data;
  },

  async setBatchCourse(cohort: string, courseId: number | null): Promise<void> {
    await academyApi.put(`syllabus/${encodeURIComponent(cohort)}`, { courseId });
  },

  async toggleSyllabusItem(cohort: string, itemKey: string, covered: boolean): Promise<void> {
    await academyApi.post(`syllabus/${encodeURIComponent(cohort)}/toggle`, { itemKey, covered });
  },

  async createSurvey(s: { cohort: string; title: string }): Promise<number> {
    return (await academyApi.post<{ id: number }>('surveys', s)).data.id;
  },

  async toggleSurvey(id: number, active: boolean): Promise<void> {
    await academyApi.patch(`surveys/${id}`, { active });
  },

  async deleteSurvey(id: number): Promise<void> {
    await academyApi.delete(`surveys/${id}`);
  },

  async submitSurvey(id: number, r: { rating: number; pace: SurveyPace; liked: string; improve: string }): Promise<void> {
    await meApi.post(`surveys/${id}`, r);
  },

  async adminDoubts(): Promise<DoubtItem[]> {
    return (await academyApi.get<DoubtItem[]>('doubts')).data;
  },

  async adminDoubtThread(id: number): Promise<DoubtThread> {
    return (await academyApi.get<DoubtThread>(`doubts/${id}`)).data;
  },

  async replyAdminDoubt(id: number, body: string, attachment?: string | null): Promise<void> {
    await academyApi.post(`doubts/${id}/reply`, { body, ...(attachment ? { attachment } : {}) });
  },

  async adminReplyDoubt(id: number, body: string, attachment?: string | null): Promise<void> {
    await academyApi.post(`doubts/${id}/reply`, { body, ...(attachment ? { attachment } : {}) });
  },

  async draftDoubtReply(id: number): Promise<string> {
    return (await academyApi.post<{ draft: string }>(`doubts/${id}/draft`, {}, { timeout: 130_000 })).data.draft;
  },

  async setAdminDoubtStatus(id: number, status: 'open' | 'resolved'): Promise<void> {
    await academyApi.patch(`doubts/${id}`, { status });
  },

  async createDoubt(d: { subject: string; body: string; pool: string; noteId: number | null; attachment?: string | null }): Promise<number> {
    return (await meApi.post<{ id: number }>('doubts', d)).data.id;
  },

  async myDoubtThread(id: number): Promise<DoubtThread> {
    return (await meApi.get<DoubtThread>(`doubts/${id}`)).data;
  },

  async replyMyDoubt(id: number, body: string, attachment?: string | null): Promise<void> {
    await meApi.post(`doubts/${id}/reply`, { body, ...(attachment ? { attachment } : {}) });
  },

  async replyDoubt(id: number, body: string, attachment?: string | null): Promise<void> {
    await meApi.post(`doubts/${id}/reply`, { body, ...(attachment ? { attachment } : {}) });
  },

  async setMyDoubtStatus(id: number, status: 'open' | 'resolved'): Promise<void> {
    await meApi.patch(`doubts/${id}`, { status });
  },

  async adminPlacements(): Promise<{ jobs: PlacementJob[]; applications: AdminPlacementApplication[]; profiles: StudentProfile[] }> {
    return (await academyApi.get<{ jobs: PlacementJob[]; applications: AdminPlacementApplication[]; profiles: StudentProfile[] }>('placements')).data;
  },

  async savePlacementJob(id: number | null, j: PlacementJobInput): Promise<number> {
    return (await (id === null ? academyApi.post<{ id: number }>('placements/jobs', j) : academyApi.put<{ id: number }>(`placements/jobs/${id}`, j))).data.id;
  },

  async deletePlacementJob(id: number): Promise<void> {
    await academyApi.delete(`placements/jobs/${id}`);
  },

  async updatePlacementApplication(id: number, patch: { status: ApplicationStatus; adminNote: string }): Promise<void> {
    await academyApi.patch(`placements/applications/${id}`, patch);
  },

  async saveMyProfile(p: StudentProfileInput): Promise<void> {
    await meApi.put('profile', p);
  },

  async applyToPlacement(jobId: number, note: string): Promise<number> {
    return (await meApi.post<{ id: number }>(`placements/${jobId}/apply`, { note })).data.id;
  },

  async adminExamCentre(): Promise<{ slots: ExamSlot[]; bookings: AdminExamBooking[] }> {
    return (await academyApi.get<{ slots: ExamSlot[]; bookings: AdminExamBooking[] }>('exam-centre')).data;
  },

  async saveExamSlot(id: number | null, s: ExamSlotInput): Promise<number> {
    return (await (id === null ? academyApi.post<{ id: number }>('exam-centre/slots', s) : academyApi.put<{ id: number }>(`exam-centre/slots/${id}`, s))).data.id;
  },

  async deleteExamSlot(id: number): Promise<void> {
    await academyApi.delete(`exam-centre/slots/${id}`);
  },

  async updateExamBooking(id: number, patch: { status: BookingStatus; result: BookingResult; score: number | null; adminNote: string }): Promise<void> {
    await academyApi.patch(`exam-centre/bookings/${id}`, patch);
  },

  async bookExamSlot(slotId: number, redhatId: string): Promise<number> {
    return (await meApi.post<{ id: number }>(`exam-centre/${slotId}/book`, { redhatId })).data.id;
  },

  async cancelMyExamBooking(bookingId: number): Promise<void> {
    await meApi.delete(`exam-centre/bookings/${bookingId}`);
  },

  async corporateClients(): Promise<CorporateClient[]> {
    return (await academyApi.get<CorporateClient[]>('corporate')).data;
  },

  async saveCorporateClient(id: number | null, c: CorporateClientInput): Promise<{ id: number; portalCode: string }> {
    return (
      await (id === null
        ? academyApi.post<{ id: number; portalCode: string }>('corporate', c)
        : academyApi.put<{ id: number; portalCode: string }>(`corporate/${id}`, c))
    ).data;
  },

  async rotateCorporateCode(id: number): Promise<string> {
    return (await academyApi.post<{ portalCode: string }>(`corporate/${id}/rotate-code`)).data.portalCode;
  },

  async deleteCorporateClient(id: number): Promise<void> {
    await academyApi.delete(`corporate/${id}`);
  },

  async corporateReport(id: number): Promise<CorporateReport> {
    return (await academyApi.get<CorporateReport>(`corporate/${id}/report`)).data;
  },

  async publicCorporateReport(code: string): Promise<CorporateReport> {
    return (await publicApi.get<CorporateReport>(`corporate/${encodeURIComponent(code)}`)).data;
  },

  async corporateProposals(): Promise<CorporateProposal[]> {
    return (await academyApi.get<CorporateProposal[]>('corporate-proposals')).data;
  },

  async createCorporateProposal(input: CorporateProposalInput): Promise<{ id: number; quoteNo: string }> {
    return (await academyApi.post<{ id: number; quoteNo: string }>('corporate-proposals', input)).data;
  },

  async updateCorporateProposal(id: number, input: CorporateProposalInput): Promise<{ id: number; quoteNo: string }> {
    return (await academyApi.put<{ id: number; quoteNo: string }>(`corporate-proposals/${id}`, input)).data;
  },

  async deleteCorporateProposal(id: number): Promise<void> {
    await academyApi.delete(`corporate-proposals/${id}`);
  },

  /* ── Growth, Referrals, Campaigns, Mock Interviews, Achievements & DPDP ── */

  async growthSettings(): Promise<GrowthSettings> {
    return (await academyApi.get<GrowthSettings>('growth-settings')).data;
  },

  async saveGrowthSettings(patch: Partial<GrowthSettings>): Promise<GrowthSettings> {
    return (await academyApi.put<GrowthSettings>('growth-settings', patch)).data;
  },

  async sendReviewRequests(userids: string[]): Promise<{ sent: number; deduped: number; total: number }> {
    return (
      await academyApi.post<{ sent: number; deduped: number; total: number }>('growth/review-request', { userids })
    ).data;
  },

  async myReferrals(): Promise<StudentReferralsView> {
    return (await meApi.get<StudentReferralsView>('referrals')).data;
  },

  async adminReferrals(): Promise<AdminReferralItem[]> {
    return (await academyApi.get<AdminReferralItem[]>('referrals')).data;
  },

  async rewardReferral(
    id: number,
    body: {
      status?: 'rewarded' | 'cancelled';
      rewardAmount?: number;
      rewardNote?: string;
      applyToEnrolmentId?: number | null;
    },
  ): Promise<{
    id: number;
    referrerUserid: string;
    status: 'rewarded' | 'cancelled';
    rewardAmount: number;
    adjustmentId: number | null;
  }> {
    return (
      await academyApi.post<{
        id: number;
        referrerUserid: string;
        status: 'rewarded' | 'cancelled';
        rewardAmount: number;
        adjustmentId: number | null;
      }>(`referrals/${id}/reward`, body)
    ).data;
  },

  async previewCampaign(segment: CampaignSegmentId): Promise<CampaignPreview> {
    return (await academyApi.get<CampaignPreview>('campaigns/preview', { params: { segment } })).data;
  },

  async sendCampaign(body: {
    segment: CampaignSegmentId;
    numberId: string;
    template: string;
  }): Promise<{ id: number; segment: CampaignSegmentId; queued: number }> {
    return (
      await academyApi.post<{ id: number; segment: CampaignSegmentId; queued: number }>('campaigns/send', body)
    ).data;
  },

  async myInterviews(): Promise<InterviewsResponse> {
    return (await meApi.get<InterviewsResponse>('interviews')).data;
  },

  async bookInterviewSlot(slotId: number): Promise<{ id: number }> {
    return (await meApi.post<{ id: number }>(`interviews/${slotId}/book`)).data;
  },

  async cancelInterviewBooking(bookingId: number): Promise<void> {
    await meApi.delete(`interviews/bookings/${bookingId}`);
  },

  async adminInterviews(): Promise<InterviewsResponse> {
    return (await academyApi.get<InterviewsResponse>('interviews')).data;
  },

  async createInterviewSlot(input: InterviewSlotInput): Promise<{ id: number }> {
    return (await academyApi.post<{ id: number }>('interviews/slots', input)).data;
  },

  async updateInterviewSlot(id: number, input: InterviewSlotInput): Promise<{ id: number }> {
    return (await academyApi.put<{ id: number }>(`interviews/slots/${id}`, input)).data;
  },

  async deleteInterviewSlot(id: number): Promise<void> {
    await academyApi.delete(`interviews/slots/${id}`);
  },

  async updateInterviewBooking(
    id: number,
    patch: { status: InterviewBookingStatus; rating: number | null; feedback: string },
  ): Promise<void> {
    await academyApi.patch(`interviews/bookings/${id}`, patch);
  },

  async myAchievements(): Promise<AchievementsView> {
    return (await meApi.get<AchievementsView>('achievements')).data;
  },

  async setLeaderboardOptIn(optIn: boolean): Promise<{ optIn: boolean }> {
    return (await meApi.put<{ optIn: boolean }>('leaderboard-opt-in', { optIn })).data;
  },

  async downloadMyDataExport(): Promise<void> {
    try {
      const res = await meApi.get<Blob>('data-export', { responseType: 'blob' });
      const safeName = (sessionMeta?.username || 'student').replace(/[^a-z0-9_-]/gi, '-');
      triggerBlobDownload(res.data, `skynet-data-export-${safeName}.json`);
    } catch (err) {
      await rethrowBlobError(err);
    }
  },

  async downloadStudentDataExport(userid: string): Promise<void> {
    try {
      const res = await adminApi.get<Blob>(`students/${encodeURIComponent(userid)}/data-export`, {
        responseType: 'blob',
      });
      const safeName = userid.replace(/[^a-z0-9_-]/gi, '-');
      triggerBlobDownload(res.data, `skynet-data-export-${safeName}.json`);
    } catch (err) {
      await rethrowBlobError(err);
    }
  },

  async anonymizeStudent(
    userid: string,
  ): Promise<{ userid: string; enrolmentsAnonymised: number; sessionsRevoked: number }> {
    return (
      await adminApi.post<{ userid: string; enrolmentsAnonymised: number; sessionsRevoked: number }>(
        `students/${encodeURIComponent(userid)}/anonymize`,
      )
    ).data;
  },

  async courseNames(): Promise<string[]> {
    return (await academyApi.get<string[]>('course-names')).data;
  },

  async certificates(): Promise<Certificate[]> {
    return (await academyApi.get<Certificate[]>('certificates')).data;
  },

  async certificateGates(): Promise<CertificateGates> {
    return (await academyApi.get<CertificateGates>('certificate-gates')).data;
  },

  async saveCertificateGates(gates: CertificateGates): Promise<CertificateGates> {
    return (await academyApi.put<CertificateGates>('certificate-gates', gates)).data;
  },

  async certificateEligibility(userid: string): Promise<CertificateEligibility> {
    return (await academyApi.get<CertificateEligibility>(`certificates/eligibility/${encodeURIComponent(userid)}`)).data;
  },

  async issueCertificate(c: {
    userid: string;
    course: string;
    issuedOn: string;
    remark: string;
    overrideGates?: boolean;
    overrideReason?: string;
  }): Promise<{ id: number; code: string }> {
    return (await academyApi.post<{ id: number; code: string }>('certificates', c)).data;
  },

  async revokeCertificate(id: number, reason: string): Promise<void> {
    await academyApi.post(`certificates/${id}/revoke`, { reason });
  },

  setUnauthorizedHandler(fn: () => void) {
    onUnauthorized = fn;
  },

  setSessionUpdateHandler(fn: (meta: SessionMeta | null) => void) {
    onSessionUpdate = fn;
  },

  /** Restore cached non-sensitive session metadata if under 12 h old so deep links mount synchronously. */
  loadSession(): SessionMeta | null {
    clearLegacyArtifacts();
    try {
      const raw = localStorage.getItem(SESSION_META_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw) as SessionMeta;
      if (s && typeof s.username === 'string' && Date.now() - s.timestamp < SESSION_LIFETIME) {
        sessionMeta = {
          username: s.username,
          displayName: s.displayName || s.username,
          roles: Array.isArray(s.roles) ? s.roles : [],
          isStudent: Boolean(s.isStudent),
          isAlumni: Boolean(s.isAlumni),
          hasPveAdmin: Boolean(s.hasPveAdmin),
          ownerClaimed: s.ownerClaimed ?? true,
          csrfToken: s.csrfToken ?? '',
          timestamp: s.timestamp,
        };
        renewedAt = s.timestamp;
        return sessionMeta;
      }
    } catch {
      /* corrupt entry: fall through and clear it */
    }
    this.clearSession();
    return null;
  },

  clearSession() {
    sessionMeta = null;
    renewedAt = 0;
    clearLegacyArtifacts();
    try {
      localStorage.removeItem(SESSION_META_KEY);
    } catch {
      /* ignore storage errors */
    }
  },

  async realms(): Promise<Realm[]> {
    return (await authApi.get<Realm[]>('realms')).data;
  },

  /** Throws Error('TOTP_REQUIRED') when the account has two-factor auth and no code was given. */
  async login(username: string, password: string, realm: string, otp?: string): Promise<AuthenticatedSessionView> {
    try {
      const res = await authApi.post<AuthenticatedSessionView>('login', {
        username,
        password,
        realm,
        ...(otp ? { otp } : {}),
      });
      const meta = storeSession(res.data);
      onSessionUpdate(meta);
      return res.data;
    } catch (err) {
      if (err instanceof AxiosError) {
        const data = err.response?.data as { code?: string; message?: string } | undefined;
        if (data?.code === 'TOTP_REQUIRED') throw new Error('TOTP_REQUIRED');
      }
      throw new Error(explain(err));
    }
  },

  async session(): Promise<SessionView> {
    const view = (await authApi.get<SessionView>('session')).data;
    if (view.authenticated) {
      const meta = storeSession(view);
      onSessionUpdate(meta);
    } else {
      this.clearSession();
      onSessionUpdate(null);
    }
    return view;
  },

  /** Refresh the server-held Proxmox ticket and session view so long exam sessions don't expire. */
  async renew(): Promise<AuthenticatedSessionView | null> {
    if (!sessionMeta) return null;
    renewing ??= authApi
      .post<AuthenticatedSessionView>('renew')
      .then((res) => {
        const meta = storeSession(res.data);
        onSessionUpdate(meta);
        return res.data;
      })
      .finally(() => {
        renewing = null;
      });
    return renewing;
  },

  /** Renew when the last renewal is older than `maxAgeMs` (after the laptop wakes up or the network comes back). */
  async renewIfStale(maxAgeMs: number): Promise<void> {
    if (sessionMeta && Date.now() - renewedAt > maxAgeMs) {
      await proxmoxApi.renew();
    }
  },

  async logout(): Promise<void> {
    const csrf = sessionMeta?.csrfToken;
    this.clearSession();
    onSessionUpdate(null);
    await authApi
      .post('logout', {}, csrf ? { headers: { 'X-CSRF-Token': csrf } } : undefined)
      .catch(() => {});
  },

  async changePassword(currentPassword: string, newPassword: string): Promise<void> {
    await authApi.post('password', { currentPassword, newPassword });
  },

  async forgotPassword(username: string): Promise<{ message: string }> {
    return (await authApi.post<{ message: string }>('forgot-password', { username })).data;
  },

  async resetPasswordWithOtp(username: string, code: string, newPassword: string): Promise<void> {
    await authApi.post('reset-password', { username, code, newPassword });
  },

  async staffUsers(): Promise<StaffUser[]> {
    return (await authApi.get<StaffUser[]>('staff')).data;
  },

  async createStaffUser(input: StaffUserInput): Promise<{ staff: StaffUser; totpSecret?: string }> {
    const data = (await authApi.post<StaffUser | { staff: StaffUser; totpSecret?: string }>('staff', input)).data;
    return 'staff' in data ? data : { staff: data };
  },

  async updateStaffUser(id: number, patch: Partial<StaffUserInput>): Promise<{ staff: StaffUser; totpSecret?: string }> {
    const data = (await authApi.patch<StaffUser | { staff: StaffUser; totpSecret?: string }>(`staff/${id}`, patch)).data;
    return 'staff' in data ? data : { staff: data };
  },

  async setStaffPassword(id: number, password: string): Promise<void> {
    await authApi.post(`staff/${id}/password`, { password });
  },

  async deleteStaffUser(id: number): Promise<void> {
    await authApi.delete(`staff/${id}`);
  },

  /** Unified student/admin labs and machines across all registered standalone Proxmox servers. */
  async myFleet(): Promise<StudentFleetResponse> {
    return (await labsApi.get<StudentFleetResponse>('mine')).data;
  },

  /** Student point balance, recent point ledger entries, and daily per-lab usage. */
  async myPoints(): Promise<{ points: StudentPointsSummary | null; ledger: PointLedgerEntry[]; dailyUsage?: PointDailyUsageEntry[] }> {
    return (await labsApi.get<{ points: StudentPointsSummary | null; ledger: PointLedgerEntry[]; dailyUsage?: PointDailyUsageEntry[] }>('points')).data;
  },

  /** This account's own practice exams, newest first. */
  async exams(): Promise<ExamAttempt[]> {
    return (await labsApi.get<ExamAttempt[]>('exams')).data;
  },

  async startExam(exam: { pool: string; minutes: number; paper?: string; tasksTotal?: number; noteId?: number | null; rebuilt?: boolean }): Promise<StartedExam> {
    return (await labsApi.post<StartedExam>('exams', exam, { timeout: 8000 })).data;
  },

  async regradeExam(id: number): Promise<void> {
    await adminApi.post(`exams/${id}/grade`);
  },

  async saveExamProgress(id: number, progress: ExamProgress): Promise<void> {
    await labsApi.patch(`exams/${id}`, progress);
  },

  async adminExams(): Promise<ExamAttempt[]> {
    return (await adminApi.get<ExamAttempt[]>('exams')).data;
  },

  async owner(): Promise<OwnerState> {
    return (await adminApi.get<OwnerState>('fees/owner')).data;
  },

  /** Without a list: claim ownership, which only works while nobody has. */
  async setOwners(owners?: string[]): Promise<void> {
    await adminApi.put('fees/owner', { owners });
  },

  async feeBook(): Promise<FeeBook> {
    return (await adminApi.get<FeeBook>('fees')).data;
  },

  async billingSettings(): Promise<BillingSettingsView> {
    return (await adminApi.get<BillingSettingsView>('fees/billing')).data;
  },

  async saveBillingSettings(patch: BillingSettingsInput): Promise<BillingSettingsView> {
    return (await adminApi.put<BillingSettingsView>('fees/billing', patch)).data;
  },

  async feeCoupons(): Promise<FeeCoupon[]> {
    return (await adminApi.get<FeeCoupon[]>('fees/coupons')).data;
  },

  async createFeeCoupon(c: FeeCouponInput): Promise<{ id: number; code: string }> {
    return (await adminApi.post<{ id: number; code: string }>('fees/coupons', c)).data;
  },

  async updateFeeCoupon(id: number, c: FeeCouponInput): Promise<{ id: number; code: string }> {
    return (await adminApi.put<{ id: number; code: string }>(`fees/coupons/${id}`, c)).data;
  },

  async deleteFeeCoupon(id: number): Promise<void> {
    await adminApi.delete(`fees/coupons/${id}`);
  },

  /** id null creates. */
  async saveCourse(id: number | null, course: CourseInput): Promise<void> {
    await (id === null ? adminApi.post('fees/courses', course) : adminApi.put(`fees/courses/${id}`, course));
  },

  async deleteCourse(id: number): Promise<void> {
    await adminApi.delete(`fees/courses/${id}`);
  },

  async enrol(
    e: Partial<EnrolmentTerms> & {
      userid: string;
      courseId: number;
      couponCode?: string;
      discountReason?: string;
    },
  ): Promise<{ id: number; fee?: number; couponCode?: string }> {
    return (await adminApi.post<{ id: number; fee?: number; couponCode?: string }>('fees/enrolments', e)).data;
  },

  async changeEnrolment(id: number, e: EnrolmentTerms & { status: EnrolmentStatus }): Promise<void> {
    await adminApi.put(`fees/enrolments/${id}`, e);
  },

  async applyEnrolmentCoupon(
    id: number,
    body: { couponCode: string; discountReason?: string },
  ): Promise<{ userid: string; fee: number; discount: number; couponCode: string }> {
    return (
      await adminApi.post<{ userid: string; fee: number; discount: number; couponCode: string }>(
        `fees/enrolments/${id}/coupon`,
        body,
      )
    ).data;
  },

  /** `key` makes a repeated send harmless: the server answers with the first receipt. */
  async recordPayment(id: number, p: { key: string; amount: number; method: PaymentMethod; reference: string; paidOn: string }): Promise<number> {
    return (await adminApi.post<{ receipt: number }>(`fees/enrolments/${id}/payments`, p)).data.receipt;
  },

  async recordFeeRefund(
    id: number,
    body: {
      amount: number;
      reason: string;
      method?: PaymentMethod;
      reference?: string;
      adjustedOn?: string;
    },
  ): Promise<{ id: number; userid: string; creditNoteNo: string; amount: number; netPaidAfter: number }> {
    return (
      await adminApi.post<{ id: number; userid: string; creditNoteNo: string; amount: number; netPaidAfter: number }>(
        `fees/enrolments/${id}/refunds`,
        body,
      )
    ).data;
  },

  async recordFeeWriteOff(
    id: number,
    body: {
      kind: 'write_off' | 'scholarship';
      amount: number;
      reason: string;
      adjustedOn?: string;
    },
  ): Promise<{ id: number; userid: string; kind: string; amount: number; balanceAfter: number }> {
    return (
      await adminApi.post<{ id: number; userid: string; kind: string; amount: number; balanceAfter: number }>(
        `fees/enrolments/${id}/write-offs`,
        body,
      )
    ).data;
  },

  async createStaffPaymentLink(
    id: number,
    amount?: number,
  ): Promise<{ orderId: number; shortUrl: string; amount: number }> {
    return (
      await adminApi.post<{ orderId: number; shortUrl: string; amount: number }>(
        `fees/enrolments/${id}/payment-link`,
        amount !== undefined ? { amount } : {},
      )
    ).data;
  },

  async paymentOrders(status?: string): Promise<PaymentOrder[]> {
    return (
      await adminApi.get<PaymentOrder[]>('fees/orders', {
        params: status ? { status } : undefined,
      })
    ).data;
  },

  async approvePaymentOrder(
    id: number,
    note?: string,
  ): Promise<{
    orderId: number;
    enrolmentId: number;
    userid: string;
    amount: number;
    utr: string;
    receipt: number;
    invoiceNo: string;
  }> {
    return (
      await adminApi.post<{
        orderId: number;
        enrolmentId: number;
        userid: string;
        amount: number;
        utr: string;
        receipt: number;
        invoiceNo: string;
      }>(`fees/orders/${id}/approve`, note ? { note } : {})
    ).data;
  },

  async rejectPaymentOrder(id: number, note: string): Promise<{ orderId: number; status: 'cancelled' }> {
    return (await adminApi.post<{ orderId: number; status: 'cancelled' }>(`fees/orders/${id}/reject`, { note })).data;
  },

  async feeReports(range?: { from?: string; to?: string }): Promise<FinancialReports> {
    return (await adminApi.get<FinancialReports>('fees/reports', { params: range })).data;
  },

  async downloadFeesCsv(range: { from: string; to: string }): Promise<void> {
    try {
      const res = await adminApi.get<Blob>('fees/export.csv', {
        params: range,
        responseType: 'blob',
      });
      triggerBlobDownload(res.data, `skynet-fees-${range.from}-to-${range.to}.csv`);
    } catch (err) {
      await rethrowBlobError(err);
    }
  },

  async downloadFeesTallyXml(range: { from: string; to: string }): Promise<void> {
    try {
      const res = await adminApi.get<Blob>('fees/export-tally.xml', {
        params: range,
        responseType: 'blob',
      });
      triggerBlobDownload(res.data, `skynet-tally-${range.from}-to-${range.to}.xml`);
    } catch (err) {
      await rethrowBlobError(err);
    }
  },

  async sendOwnerDigestNow(): Promise<{ sent: number; digest?: OwnerDigestData }> {
    return (await adminApi.post<{ sent: number; digest?: OwnerDigestData }>('fees/digest/send-now')).data;
  },

  async createMyPaymentLink(
    enrolmentId: number,
    amount?: number,
  ): Promise<{ orderId: number; shortUrl: string; amount: number }> {
    return (
      await meApi.post<{ orderId: number; shortUrl: string; amount: number }>(
        `enrolments/${enrolmentId}/payment-link`,
        amount !== undefined ? { amount } : {},
      )
    ).data;
  },

  async submitMyUpiClaim(
    enrolmentId: number,
    body: { amount: number; utr: string; note?: string },
  ): Promise<{ orderId: number; status: 'submitted'; amount: number; utr: string }> {
    return (
      await meApi.post<{ orderId: number; status: 'submitted'; amount: number; utr: string }>(
        `enrolments/${enrolmentId}/upi-claim`,
        body,
      )
    ).data;
  },

  async remindFees(r: { enrolments: number[]; numberId: string; text: string }): Promise<number> {
    return (await adminApi.post<{ queued: number }>('fees/reminders', r)).data.queued;
  },

  async voidPayment(id: number, reason: string): Promise<void> {
    await adminApi.post(`fees/payments/${id}/void`, { reason });
  },

  /** Notes and question papers shared with this account (admins: everything that is shared). */
  async notes(): Promise<CourseNote[]> {
    return (await labsApi.get<CourseNote[]>('notes')).data;
  },

  async noteBody(id: number, attemptId?: number): Promise<string> {
    return (
      await labsApi.get<{ body: string }>(`notes/${id}`, attemptId ? { params: { attemptId } } : undefined)
    ).data.body;
  },

  /** All VMs and containers this account can see across all registered Proxmox servers. */
  async machines(): Promise<Machine[]> {
    const data = await this.myFleet();
    return data.machines;
  },

  /** Launch an assigned on-demand lab onto an available online node (or wake a standby node). */
  async launchLab(labId: number): Promise<{ status: string; nodeSlug?: string; message?: string }> {
    return (await labsApi.post(`launch/${labId}`)).data;
  },

  /** Fire a power action across any standalone node and wait until Proxmox reports the task finished. */
  async power(m: Machine, action: PowerAction): Promise<void> {
    await labsApi.post(`machines/${encodeURIComponent(m.node)}/${m.type}/${m.vmid}/power`, { action });
  },

  /** Roll the machine back to the lab snapshot across any standalone node. */
  async rebuild(m: Machine): Promise<void> {
    await labsApi.post(`machines/${encodeURIComponent(m.node)}/${m.type}/${m.vmid}/rebuild`, {});
  },

  /** Proxmox's own noVNC / xterm.js page, served through the scoped cross-node /api/console proxy. */
  consoleUrl(m: Pick<Machine, 'node' | 'type' | 'vmid' | 'name'> & { pveNode?: string }): string {
    const params = new URLSearchParams({
      console: m.type === 'qemu' ? 'kvm' : 'lxc',
      [m.type === 'qemu' ? 'novnc' : 'xtermjs']: '1',
      vmid: String(m.vmid),
      vmname: m.name,
      node: m.pveNode || m.node,
      resize: 'scale',
    });
    return `/api/console/${encodeURIComponent(m.node)}/${m.type}/${m.vmid}?${params}`;
  },

  async schedules(vmids: number[]): Promise<Schedules> {
    if (vmids.length === 0) return { enabled: false, schedules: [] };
    return (await backend.get<Schedules>('schedules', { params: { vmids: vmids.join(',') } })).data;
  },

  async labNetworks(pools: string[]): Promise<Record<string, LabNetwork>> {
    if (pools.length === 0) return {};
    return (await labsApi.get<Record<string, LabNetwork>>('networks', { params: { pools: pools.join(',') } })).data;
  },

  async setAutoStop(m: Machine, minutes: number): Promise<void> {
    await backend.post('schedule', { vmid: m.vmid, node: m.node, name: m.name, type: m.type, minutes });
  },

  async cancelAutoStop(m: Machine): Promise<void> {
    await backend.delete(`schedule/${m.vmid}/${encodeURIComponent(m.node)}`);
  },

  async publicSettings(): Promise<PublicSettings> {
    return (await settingsApi.get<PublicSettings>('public')).data;
  },

  async adminSettings(): Promise<AdminSettings> {
    return (await settingsApi.get<AdminSettings>('')).data;
  },

  /** apiToken: undefined keeps the current one, '' removes it. */
  async saveSettings(patch: { labSnapshot?: string; apiToken?: string; defaultHoursPerVm?: number }): Promise<AdminSettings> {
    return (await settingsApi.put<AdminSettings>('', patch)).data;
  },

  /** Point the app at a Proxmox host; the backend first checks the admin login on that host. */
  async setHost(change: HostChange): Promise<AdminSettings> {
    return (await settingsApi.post<AdminSettings>('host', change)).data;
  },

  async readiness(): Promise<Readiness> {
    return (await adminApi.get<Readiness>('readiness')).data;
  },

  async fixReadiness(id: ReadinessCheck['id']): Promise<void> {
    await adminApi.post(`readiness/${id}/fix`);
  },

  async cohorts(): Promise<Cohort[]> {
    return (await adminApi.get<Cohort[]>('cohorts')).data;
  },

  async createCohort(id: string, comment: string): Promise<void> {
    await adminApi.post('cohorts', { id, comment });
  },

  async deleteCohort(id: string): Promise<void> {
    await adminApi.delete(`cohorts/${encodeURIComponent(id)}`);
  },

  async students(): Promise<Student[]> {
    return (await adminApi.get<Student[]>('students')).data;
  },

  async createWalkInStudent(input: WalkInStudentInput): Promise<Student> {
    return (await adminApi.post<Student>('students/walk-in', input)).data;
  },

  /** expire: epoch seconds, 0 = never. Passwords come back once and are never stored. */
  async createStudents(cohort: string, expire: number, users: NewStudent[], initialPoints?: number): Promise<CreateStudentsResult> {
    return (await adminApi.post<CreateStudentsResult>('students', { cohort, expire, users, initialPoints })).data;
  },

  async studentPoints(userid: string): Promise<{ points: StudentPointsSummary; ledger: PointLedgerEntry[]; dailyUsage?: PointDailyUsageEntry[] }> {
    return (
      await adminApi.get<{ points: StudentPointsSummary; ledger: PointLedgerEntry[]; dailyUsage?: PointDailyUsageEntry[] }>(
        `students/${encodeURIComponent(userid)}/points`,
      )
    ).data;
  },

  async adjustStudentPoints(
    userids: string[],
    change: { mode: 'add' | 'deduct' | 'set'; points: number; reason?: string },
  ): Promise<{ updated: StudentPointsSummary[] }> {
    return (await adminApi.post<{ updated: StudentPointsSummary[] }>('students/points', { userids, ...change })).data;
  },

  async updateStudents(
    userids: string[],
    change: { enable?: boolean; expire?: number; cohort?: string; renewPoints?: boolean },
  ): Promise<BulkResult> {
    return (await adminApi.patch<BulkResult>('students', { userids, ...change })).data;
  },

  /** Throws an error whose response has needsConfirmation when Proxmox wants the admin's own password. */
  async resetPassword(userid: string, confirmationPassword?: string): Promise<Credential> {
    return (await adminApi.post<Credential>(`students/${encodeURIComponent(userid)}/password`, { confirmationPassword })).data;
  },

  async deleteStudent(userid: string): Promise<void> {
    await adminApi.delete(`students/${encodeURIComponent(userid)}`);
  },

  async blueprints(): Promise<Blueprint[]> {
    return (await adminApi.get<Blueprint[]>('blueprints')).data;
  },

  /** Dry run: errors, live template warnings and capacity. Saves nothing. */
  async checkBlueprint(spec: BlueprintSpec): Promise<BlueprintCheck> {
    return (await adminApi.post<BlueprintCheck>('blueprints/check', { spec })).data;
  },

  async createBlueprint(b: { slug: string; name: string; spec: BlueprintSpec }): Promise<Blueprint> {
    return (await adminApi.post<Blueprint>('blueprints', b)).data;
  },

  async updateBlueprint(id: number, b: { name: string; spec: BlueprintSpec }): Promise<Blueprint> {
    return (await adminApi.put<Blueprint>(`blueprints/${id}`, b)).data;
  },

  async deleteBlueprint(id: number): Promise<void> {
    await adminApi.delete(`blueprints/${id}`);
  },

  async adminNotes(): Promise<AdminNote[]> {
    return (await adminApi.get<AdminNote[]>('notes')).data;
  },

  async adminNoteBody(id: number): Promise<string> {
    return (await adminApi.get<{ body: string }>(`notes/${id}`)).data.body;
  },

  async adminNoteDetail(id: number): Promise<{
    body: string;
    checks: string;
    is_drill: boolean;
    drill_minutes: number;
    objective_tag: string;
  }> {
    const d = (
      await adminApi.get<{
        body: string;
        checks?: string;
        is_drill?: boolean;
        drill_minutes?: number;
        objective_tag?: string;
      }>(`notes/${id}`)
    ).data;
    return {
      body: d.body,
      checks: d.checks ?? '',
      is_drill: Boolean(d.is_drill),
      drill_minutes: Number(d.drill_minutes ?? 15),
      objective_tag: String(d.objective_tag ?? ''),
    };
  },

  /** id null creates. The text and its access list are saved together. */
  async saveNote(id: number | null, note: NoteInput): Promise<void> {
    await (id === null ? adminApi.post('notes', note) : adminApi.put(`notes/${id}`, note));
  },

  async deleteNote(id: number): Promise<void> {
    await adminApi.delete(`notes/${id}`);
  },

  async labs(): Promise<Lab[]> {
    return (await adminApi.get<Lab[]>('labs')).data;
  },

  /** Reserve a lab per student and start one provisioning job. Pass users or a cohort. */
  async idleLabs(days: number): Promise<IdleLab[]> {
    return (await adminApi.get<IdleLab[]>('labs/idle', { params: { days } })).data;
  },

  async audit(filter: { action?: string; limit?: number }): Promise<AuditEntry[]> {
    return (await adminApi.get<AuditEntry[]>('audit', { params: { limit: filter.limit ?? 100, action: filter.action || undefined } })).data;
  },

  async assignLabs(a: {
    blueprintId: number;
    users?: string[];
    cohort?: string;
    endsAt?: string | null;
    onDemand?: boolean;
    pinned?: boolean;
    pointsMode?: 'ensure_course' | 'add' | 'set' | 'none';
    points?: number;
    labQuotaPoints?: number | null;
  }): Promise<{ jobId: string | null; onDemand?: boolean; created: number; skipped: string[] }> {
    return (await adminApi.post('labs', a)).data;
  },

  /** Jobs for everything but autostop/points, which apply at once. Class actions skip labs that aren't ready. */
  async labAction(
    ids: number[],
    action: LabAction,
    opts: {
      minutes?: number;
      endsAt?: string | null;
      pointsMode?: 'add' | 'deduct' | 'set' | 'ensure_course';
      points?: number;
      reason?: string;
      quotaPoints?: number | null;
      resetUsed?: boolean;
    } = {},
  ): Promise<{ jobId?: string; skipped?: number; machines?: number; stopAt?: string; students?: number; quotaPoints?: number | null }> {
    return (await adminApi.post('labs/actions', { ids, action, ...opts })).data;
  },

  async templateSources(): Promise<{ guests: TemplateSource[]; unreachable: string[] }> {
    return (await adminApi.get('templates/sources')).data;
  },

  /** Starts a job that copies a stopped machine and converts the copy to a template. */
  async createTemplate(t: { node: string; vmid: number; name: string }): Promise<{ jobId: string }> {
    return (await adminApi.post('templates', t)).data;
  },

  /** Starts a job that makes a template of every machine in a lab, then saves a blueprint using them. */
  async saveLabAsBlueprint(labId: number, b: { slug: string; name: string }): Promise<{ jobId: string }> {
    return (await adminApi.post(`labs/${labId}/template`, b)).data;
  },

  /** Starts a job that builds small Rocky 9 VM stand-ins for the layout's missing templates. */
  async createPlaceholderTemplates(spec: BlueprintSpec): Promise<{ jobId: string; node: string; vmids: number[]; storage: string; download: boolean; enabledImportOn: string | null; replaced: number[]; password: string }> {
    return (await adminApi.post('blueprints/placeholder-templates', { spec })).data;
  },

  async job(id: string): Promise<Job> {
    return (await adminApi.get<Job>(`jobs/${id}`)).data;
  },

  async jobs(): Promise<Job[]> {
    return (await adminApi.get<Job[]>('jobs')).data;
  },

  /** Hands the job the caller's current ticket; finished steps are skipped. */
  async resumeJob(id: string): Promise<void> {
    await adminApi.post(`jobs/${id}/resume`);
  },

  async cancelJob(id: string): Promise<void> {
    await adminApi.post(`jobs/${id}/cancel`);
  },

  async nodesFleet(): Promise<NodesFleetResponse> {
    return (await adminApi.get<NodesFleetResponse>('nodes')).data;
  },

  async createNode(input: {
    slug?: string;
    name: string;
    host: string;
    port?: number;
    apiToken: string;
    priority?: number;
    maxRamRatio?: number;
    isPrimary?: boolean;
    powerDriver?: PowerDriver;
    powerConfig?: Record<string, unknown> | null;
  }): Promise<ProxmoxNodeItem> {
    return (await adminApi.post<ProxmoxNodeItem>('nodes', input)).data;
  },

  async updateNode(
    id: number,
    patch: {
      name?: string;
      host?: string;
      port?: number;
      apiToken?: string;
      priority?: number;
      maxRamRatio?: number;
      schedState?: 'online' | 'draining' | 'maintenance';
      isPrimary?: boolean;
      powerDriver?: PowerDriver;
      powerConfig?: Record<string, unknown> | null;
      monthlyCostInr?: number;
      watts?: number;
      kwhRateInr?: number;
    },
  ): Promise<ProxmoxNodeItem> {
    return (await adminApi.patch<ProxmoxNodeItem>(`nodes/${id}`, patch)).data;
  },

  async probeNode(id: number, ensureSdn = false): Promise<ProxmoxNodeItem> {
    return (await adminApi.post<ProxmoxNodeItem>(`nodes/${id}/probe`, { ensureSdn })).data;
  },

  async wakeNode(id: number): Promise<ProxmoxNodeItem> {
    return (await adminApi.post<ProxmoxNodeItem>(`nodes/${id}/wake`)).data;
  },

  async shutdownNode(id: number, drainFirst = false): Promise<{ message: string; node: ProxmoxNodeItem }> {
    return (await adminApi.post<{ message: string; node: ProxmoxNodeItem }>(`nodes/${id}/shutdown`, { drainFirst })).data;
  },

  async deleteNode(id: number): Promise<void> {
    await adminApi.delete(`nodes/${id}`);
  },

  async saveAutoscale(autoscale: AutoscaleSettings): Promise<AutoscaleSettings> {
    return (await adminApi.put<AutoscaleSettings>('autoscale', autoscale)).data;
  },

  /* ── Updates (everyone) ── */

  async updates(): Promise<UpdateItem[]> {
    return (await updatesApi.get<UpdateItem[]>('')).data;
  },

  /** Opening the text also marks it read for a student. */
  async updateBody(id: number): Promise<string> {
    return (await updatesApi.get<{ body: string }>(String(id))).data.body;
  },

  async myWhatsApp(): Promise<WhatsAppContact & { enabled: boolean }> {
    return (await updatesApi.get<WhatsAppContact & { enabled: boolean }>('whatsapp')).data;
  },

  /** null stops messages and erases the number. */
  async saveMyWhatsApp(phone: string | null): Promise<void> {
    await updatesApi.put('whatsapp', phone === null ? { stop: true } : { phone });
  },

  /* ── Updates and WhatsApp (admins) ── */

  async adminPosts(): Promise<AdminPost[]> {
    return (await messagingApi.get<AdminPost[]>('posts')).data;
  },

  async adminPostBody(id: number): Promise<string> {
    return (await messagingApi.get<{ body: string }>(`posts/${id}`)).data.body;
  },

  /** id null creates. */
  async savePost(id: number | null, post: PostInput): Promise<{ id: number }> {
    return (await (id === null ? messagingApi.post<{ id: number }>('posts', post) : messagingApi.put<{ id: number }>(`posts/${id}`, post))).data;
  },

  async deletePost(id: number): Promise<void> {
    await messagingApi.delete(`posts/${id}`);
  },

  async contacts(): Promise<Record<string, WhatsAppContact>> {
    return (await messagingApi.get<Record<string, WhatsAppContact>>('contacts')).data;
  },

  /** An empty phone removes the number. */
  async saveContact(userid: string, phone: string): Promise<void> {
    await messagingApi.put(`contacts/${encodeURIComponent(userid)}`, { phone });
  },

  async whatsapp(): Promise<WhatsAppState> {
    return (await messagingApi.get<WhatsAppState>('whatsapp')).data;
  },

  /** An empty apiKey keeps the saved one; an empty url turns WhatsApp off. */
  async saveWhatsAppGateway(url: string, apiKey: string): Promise<void> {
    await messagingApi.put('whatsapp', { url, apiKey });
  },

  async addWhatsAppNumber(name: string): Promise<WhatsAppNumber> {
    return (await messagingApi.post<WhatsAppNumber>('whatsapp/numbers', { name })).data;
  },

  /** With the QR code (a data URL) while one is waiting to be scanned. */
  async whatsappNumber(id: string): Promise<WhatsAppNumber & { qr: string | null }> {
    return (await messagingApi.get<WhatsAppNumber & { qr: string | null }>(`whatsapp/numbers/${id}`)).data;
  },

  async startWhatsAppNumber(id: string): Promise<void> {
    await messagingApi.post(`whatsapp/numbers/${id}/start`);
  },

  async useWhatsAppNumber(id: string, change: Partial<NumberUse>): Promise<void> {
    await messagingApi.patch(`whatsapp/numbers/${id}`, change);
  },

  async removeWhatsAppNumber(id: string): Promise<void> {
    await messagingApi.delete(`whatsapp/numbers/${id}`);
  },

  async whatsappMessages(): Promise<WhatsAppBroadcast[]> {
    return (await messagingApi.get<WhatsAppBroadcast[]>('whatsapp/messages')).data;
  },

  async whatsappRecipients(id: number): Promise<WhatsAppRecipient[]> {
    return (await messagingApi.get<WhatsAppRecipient[]>(`whatsapp/messages/${id}`)).data;
  },

  async sendWhatsApp(m: Audience & { numberId: string; text: string }): Promise<{ id: number; queued: number }> {
    return (await messagingApi.post<{ id: number; queued: number }>('whatsapp/messages', m)).data;
  },

  async desk(): Promise<DeskState> {
    return (await messagingApi.get<DeskState>('desk')).data;
  },

  async saveDeskFacts(facts: string): Promise<void> {
    await messagingApi.put('desk', { facts });
  },

  async saveStudyHelp(study: StudyHelp): Promise<void> {
    await messagingApi.put('desk/study', study);
  },

  async aiModels(p: AiProviderInput): Promise<string[]> {
    return (await messagingApi.post<string[]>('desk/ai/models', p)).data;
  },

  /** Saves the provider and uses it for drafts from now on. */
  async saveAi(p: AiProviderInput): Promise<void> {
    await messagingApi.put('desk/ai', p);
  },

  async forgetAi(provider: string): Promise<void> {
    await messagingApi.delete(`desk/ai/${provider}`);
  },

  async deskAutoSent(): Promise<AutoSentDeskMessage[]> {
    return (await messagingApi.get<AutoSentDeskMessage[]>('desk/auto-sent')).data;
  },

  async deskMessages(id: number): Promise<DeskMessage[]> {
    return (await messagingApi.get<DeskMessage[]>(`desk/chats/${id}`)).data;
  },

  /** lastId is the newest message on screen: the server refuses if they wrote again since. */
  async replyFromDesk(id: number, text: string, lastId: number): Promise<void> {
    await messagingApi.post(`desk/chats/${id}/reply`, { text, lastId });
  },

  async changeDeskChat(id: number, change: 'mute' | 'unmute' | 'done' | 'redraft' | 'handover'): Promise<void> {
    await messagingApi.patch(`desk/chats/${id}`, { change });
  },

  async deleteDeskChat(id: number): Promise<void> {
    await messagingApi.delete(`desk/chats/${id}`);
  },

  async cancelWhatsApp(id: number): Promise<void> {
    await messagingApi.post(`whatsapp/messages/${id}/cancel`);
  },

  async retryWhatsApp(id: number): Promise<{ queued: number }> {
    return (await messagingApi.post<{ queued: number }>(`whatsapp/messages/${id}/retry`)).data;
  },
};
