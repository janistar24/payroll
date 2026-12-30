import { Fragment, Children, isValidElement, useState, useMemo, useCallback, useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import takhliLogo from './imports/takhli_logo_color.jpeg'
import {
  getDepartments,
  type Department
} from './api/departments'
import {
  createEmployee,
  deactivateEmployee,
  getEmployees,
  updateEmployee,
  updateEmployeeEmail,
  type Employee as DatabaseEmployee,
  type EmployeeSaveInput,
} from './api/employees'
import { createPosition, getPositions, type Position } from './api/positions'
import { getAppData } from './api/bootstrap'
import { checkCurrentSession, clearAccessToken, getAccessToken, getCurrentUser, getAuthSessions, loginWithDatabase, logoutCurrentSession, revokeAuthSession, SessionLimitError, type AuthSession, type AuthUser } from './api/auth'
import { activateSystemUser, approveAccessRequest, assignReviewer, changeMyPassword, changeMyUsername, createSystemUser, createUserInvite, deactivateSystemUser, deleteSystemUser, getAccessRequests, getUsers, rejectAccessRequest, resetSystemUserPassword, revokeReviewer, updatePayrollApprovalPermission, type AccessRequest, type SystemUser } from './api/users'
import { getInvite, submitInvite, type InviteData } from './api/invites'
import { createPayrollPeriod, createPayrollRevision, deletePayrollPeriod, getPayrollBatchHistory, getPayrollBatchVersion, getPayrollChangeNotes, getPayrollSyncVersion, getPayslipPdf, payrollBatchAction, restorePayrollBatchVersion, savePayrollBatchItems, sendPayslipEmail, type PayrollBatchRecord, type PayrollChangeNote, type PayrollPeriodRecord } from './api/payroll'
import { createPayItemType, mergePayItemTypes, previewMergePayItemTypes, renamePayItemType, savePayrollBatchColumns, type MergePreview, type PayItemType } from './api/payItemTypes'
import { closeAnnouncement, createAnnouncement, getAnnouncementSnapshot, getAnnouncements, getSystemReleaseId, getSystemReleaseSnapshot, type SystemAnnouncement } from './api/announcements'
import { exportAuditLogsCsv, getAuditLogs, type AuditLogFilters, type AuditLogRow } from './api/auditLogs'

const SYSTEM_UPDATE_EVENT = 'payflow:before-system-update'
type SystemUpdateEventDetail = { register: (saveTask: Promise<boolean>) => void }

async function saveOpenEditorsBeforeSystemUpdate(onTasksCollected?: (taskCount: number) => void): Promise<{ success: boolean; taskCount: number }> {
  const saveTasks: Promise<boolean>[] = []
  window.dispatchEvent(new CustomEvent<SystemUpdateEventDetail>(SYSTEM_UPDATE_EVENT, {
    detail: { register: saveTask => saveTasks.push(saveTask) },
  }))
  onTasksCollected?.(saveTasks.length)
  if (saveTasks.length === 0) return { success: true, taskCount: 0 }
  const results = await Promise.allSettled(saveTasks)
  return {
    success: results.every(result => result.status === 'fulfilled' && result.value),
    taskCount: saveTasks.length,
  }
}
import { createOrganization, type Organization } from './api/organizations'
import { getAnnualTaxReport, getMonthlyPayrollReport, mergeReceiptsSummaries, type AnnualReportType, type AnnualTaxRow, type MonthlyPayrollRow, type ReceiptsSummaryRow } from './api/annualTax'
// ─── Types ────────────────────────────────────────────────────────────────────

type Role = 'hr' | 'director' | 'admin' | 'reviewer'
type DeptStatus = 'draft' | 'review_pending' | 'pending' | 'approved' | 'rejected' | 'closed'
type EmailStatus = 'waiting' | 'sending' | 'sent' | 'failed'
type PayslipDeliveryRow = {
  period: PayrollPeriod
  dept: DeptPayroll
  employee: Employee
  payrollItemId?: number
  status: EmailStatus
  hasEmail: boolean
}

type FloatingDropdownPosition = { top: number; left: number; width: number }

function EyeIcon({ off = false }: { off?: boolean }) {
  return <svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2.5 12s3.4-6 9.5-6 9.5 6 9.5 6-3.4 6-9.5 6-9.5-6-9.5-6Z" /><circle cx="12" cy="12" r="2.7" />{off && <path d="M3 3l18 18" />}</svg>
}

function PersonIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.3" /><path d="M5.5 20c.8-3.3 3-5.1 6.5-5.1s5.7 1.8 6.5 5.1" /></svg>
}

function PencilIcon() {
  return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L8 18l-4 1 1-4Z" /></svg>
}

/** Keeps every write action visually consistent while an API request is running. */
function BusyLabel({ busy, label, children }: { busy: boolean; label: string; children: React.ReactNode }) {
  return <>
    {busy && <span className="btn-spinner" aria-hidden="true" />}
    <span>{busy ? label : children}</span>
  </>
}

type Page =
  | 'login'
  | 'dashboard'
  | 'periods'
  | 'period-detail'
  | 'dept-table'
  | 'director-approvals'
  | 'reviewer-approvals'
  | 'director-detail'
  | 'employees'
  | 'employee-form'
  | 'payslip-status'
  | 'annual-tax'
  | 'admin-users'
  | 'admin-logs'

interface Employee {
  id: string
  databaseId?: number
  title: string
  firstName: string
  lastName: string
  position: string
  organization?: string
  employeeType?: string // shown in the on-screen payroll table only; never printed or exported
  department: string
  baseSalary: number
  email: string
  status: 'active' | 'inactive'
  startDate: string
  taxId: string
  socialSecId: string
}

interface PayrollRow {
  empId: string
  periodBaseSalary?: number
  salaryCalculationMethod?: 'FULL_MONTH' | 'DAILY'
  salaryCalculationBaseDays?: number
  salaryPayableDays?: number
  salaryCalculationStartDate?: string
  salaryCalculationEndDate?: string
  salaryCalculationReason?: string
  extra: number        // เงินเพิ่ม
  posAllowance: number // เงินประจำตำแหน่ง
  debtKTB: number      // เพื่อชำระหนี้ธนาคารกรุงไทย
  tax: number          // ภาษีหัก ณ ที่จ่าย
  social: number       // ประกันสังคม
  funeral: number      // ฌาปนกิจ
  ktb: number          // ธนาคารกรุงไทย
  gsb: number          // ธนาคารออมสิน
  customIncome: Record<string, number>
  customDeduction: Record<string, number>
}

const PAYROLL_FIELD_LABELS: Record<string, string> = {
  EXTRA_PAY: 'เงินเพิ่ม', POS_ALLOW: 'เงินประจำตำแหน่ง', KTB_LOAN: 'ชำระหนี้ KTB',
  TAX: 'ภาษีหัก ณ ที่จ่าย', SSF: 'ประกันสังคม', FUNERAL_FUND: 'ฌาปนกิจ',
  KTB_BANK: 'ธนาคารกรุงไทย', SAVINGS_BANK_LOAN: 'ธนาคารออมสิน',
  BASE_SALARY: 'เงินเดือน',
  __EMPLOYEE_ADDED__: 'เพิ่มพนักงาน', __EMPLOYEE_REMOVED__: 'นำพนักงานออกจากรอบนี้',
}

const PAYROLL_FIELD_CODES: Partial<Record<keyof PayrollRow, string>> = {
  extra: 'EXTRA_PAY', posAllowance: 'POS_ALLOW', debtKTB: 'KTB_LOAN', tax: 'TAX',
  social: 'SSF', funeral: 'FUNERAL_FUND', ktb: 'KTB_BANK', gsb: 'SAVINGS_BANK_LOAN',
}

interface DeptPayroll {
  id: string
  databaseId?: number
  periodId: string
  department: string
  status: DeptStatus
  rows: Record<string, PayrollRow>
  submittedBy?: string
  submittedById?: number
  submittedAt?: string
  approvedBy?: string
  approvedAt?: string
  reviewedBy?: string
  reviewedAt?: string
  rejectedAt?: string
  rejectionReason?: string
  updatedAt: string
  emailStatuses?: Record<string, EmailStatus>
  emailItemIds?: Record<string, number>
  emailSentAt?: Record<string, string>
  excludedEmployeeIds?: string[]
  employeeOrder?: string[]
  employees?: Employee[]
  revisionNumber?: number
  revisionType?: string
  revisionReason?: string
  revisionCreatedBy?: string
  editVersion?: number
  lastEditedAt?: string
  lastEditedBy?: string
  visiblePayItemCodes?: string[]
}

interface PayrollPeriod {
  id: string
  databaseId?: number
  month: number
  year: number
  payDate: string
  note?: string
  createdAt: string
  createdBy: string
  depts: DeptPayroll[]
}

interface UserAccount { id: string; username: string; name: string; role: Role; active: boolean }

const EMPLOYEE_PREFIXES = [
  'นาย', 'นาง', 'นางสาว',
  'พล.อ.', 'พล.ท.', 'พล.ต.', 'พ.อ.', 'พ.ท.', 'พ.ต.', 'ร.อ.', 'ร.ท.', 'ร.ต.', 'จ.ส.อ.', 'จ.ส.ท.', 'จ.ส.ต.', 'ส.อ.', 'ส.ท.', 'ส.ต.',
  'พล.ต.อ.', 'พล.ต.ท.', 'พล.ต.ต.', 'พ.ต.อ.', 'พ.ต.ท.', 'พ.ต.ต.', 'ร.ต.อ.', 'ร.ต.โท', 'ร.ต.ต.', 'ด.ต.', 'หมู่ใหญ่', 'ส.ต.อ.', 'ส.ต.ท.', 'ส.ต.ต.',
  'ผศ.', 'รศ.', 'ศ.', 'ดร.',
] as const

const EMPLOYEE_TYPE_OPTIONS: { value: DatabaseEmployee['employee_type']; label: string }[] = [
  { value: 'CIVIL_SERVANT', label: 'ข้าราชการ' },
  { value: 'PERMANENT_WORKER', label: 'ลูกจ้างประจำ' },
  { value: 'GENERAL_EMPLOYEE', label: 'พนักงานจ้างทั่วไป' },
  { value: 'CONTRACT_EMPLOYEE', label: 'พนักงานจ้างเหมา' },
  { value: 'MISSION_EMPLOYEE', label: 'พนักงานจ้างตามภารกิจ' },
  { value: 'POLITICAL_OFFICIAL', label: 'ข้าราชการการเมือง' },
  { value: 'REGULAR_PENSIONER', label: 'ข้าราชการบำนาญปกติ' },
  { value: 'TEACHER_PENSIONER', label: 'ข้าราชการบำนาญครู' },
  { value: 'PERMANENT_WORKER_MONTHLY_PENSION', label: 'ลูกจ้างประจำรับบำเหน็จรายเดือน' },
  { value: 'OTHER', label: 'อื่นๆ (โปรดระบุ)' },
]
const employeeTypeText = (employee: Pick<DatabaseEmployee, 'employee_type' | 'employee_type_other'>) =>
  employee.employee_type === 'OTHER'
    ? employee.employee_type_other || 'อื่นๆ'
    : EMPLOYEE_TYPE_OPTIONS.find(option => option.value === employee.employee_type)?.label || employee.employee_type || '–'

// ─── Seed Data ────────────────────────────────────────────────────────────────

const DEPARTMENTS = [
  'สำนักปลัดเทศบาล',
  'กองคลัง',
  'กองช่าง',
  'กองสาธารณสุขและสิ่งแวดล้อม',
  'กองยุทธศาสตร์และงบประมาณ',
  'กองการศึกษา',
  'งานป้องกันและบรรเทาสาธารณภัย',
  'กองสวัสดิการสังคม',
  'หน่วยตรวจสอบภายใน',
]

const EMPLOYEES: Employee[] = [
  { id:'EMP001', title:'นาย',   firstName:'สมชาย',   lastName:'ใจดี',       position:'นักทรัพยากรบุคคล',          department:'สำนักปลัดเทศบาล', baseSalary:28500, email:'somchai@muni.go.th',   status:'active', startDate:'2558-01-15', taxId:'1234567890001', socialSecId:'SS0001' },
  { id:'EMP002', title:'นาง',   firstName:'สุดา',    lastName:'มีสุข',      position:'นักจัดการงานทั่วไป',         department:'สำนักปลัดเทศบาล', baseSalary:26000, email:'suda@muni.go.th',      status:'active', startDate:'2560-03-01', taxId:'1234567890002', socialSecId:'SS0002' },
  { id:'EMP003', title:'นาย',   firstName:'ประสิทธิ์',lastName:'ทองดี',     position:'เจ้าพนักงานธุรการ',          department:'สำนักปลัดเทศบาล', baseSalary:21000, email:'prasit@muni.go.th',    status:'active', startDate:'2562-06-10', taxId:'1234567890003', socialSecId:'SS0003' },
  { id:'EMP004', title:'นาง',   firstName:'วิภา',    lastName:'รักษ์ดี',    position:'นักวิชาการเงินและบัญชี',     department:'กองคลัง',          baseSalary:30000, email:'wipa@muni.go.th',      status:'active', startDate:'2557-09-20', taxId:'1234567890004', socialSecId:'SS0004' },
  { id:'EMP005', title:'นางสาว',firstName:'มนัสสา', lastName:'พรหมสุข',    position:'เจ้าพนักงานการเงินและบัญชี', department:'กองคลัง',          baseSalary:24000, email:'manassa@muni.go.th',   status:'active', startDate:'2561-11-05', taxId:'1234567890005', socialSecId:'SS0005' },
  { id:'EMP006', title:'นาย',   firstName:'อรรถพล', lastName:'สว่างจิต',   position:'นักวิชาการเงินและบัญชี',     department:'กองคลัง',          baseSalary:29000, email:'attaphon@muni.go.th',  status:'active', startDate:'2558-07-12', taxId:'1234567890006', socialSecId:'SS0006' },
  { id:'EMP007', title:'นาย',   firstName:'วีรศักดิ์',lastName:'ก้าวหน้า', position:'วิศวกรโยธา',                 department:'กองช่าง',          baseSalary:35000, email:'weerasak@muni.go.th',  status:'active', startDate:'2556-04-18', taxId:'1234567890007', socialSecId:'SS0007' },
  { id:'EMP008', title:'นาย',   firstName:'สุรชัย',  lastName:'แกล้วกล้า', position:'นายช่างโยธา',                department:'กองช่าง',          baseSalary:27000, email:'surachai@muni.go.th',  status:'active', startDate:'2560-02-28', taxId:'1234567890008', socialSecId:'SS0008' },
  { id:'EMP009', title:'นางสาว',firstName:'ลัดดา',  lastName:'บุญเรือง',   position:'เจ้าพนักงานธุรการ',          department:'กองช่าง',          baseSalary:20000, email:'ladda@muni.go.th',     status:'active', startDate:'2563-08-01', taxId:'1234567890009', socialSecId:'SS0009' },
  { id:'EMP010', title:'นาง',   firstName:'ศิริพร',  lastName:'สุขสงบ',    position:'นักวิชาการสาธารณสุข',        department:'กองสาธารณสุขและสิ่งแวดล้อม', baseSalary:31000, email:'siriporn@muni.go.th', status:'active', startDate:'2557-06-01', taxId:'1234567890010', socialSecId:'SS0010' },
  { id:'EMP011', title:'นาย',   firstName:'ธนกร',   lastName:'รุ่งเรือง',  position:'นักวิชาการสาธารณสุข',        department:'กองสาธารณสุขและสิ่งแวดล้อม', baseSalary:29500, email:'tanakorn@muni.go.th', status:'active', startDate:'2559-10-15', taxId:'1234567890011', socialSecId:'SS0011' },
  { id:'EMP012', title:'นางสาว',firstName:'สุภาพร', lastName:'ดีงาม',      position:'เจ้าพนักงานธุรการ',          department:'กองสาธารณสุขและสิ่งแวดล้อม', baseSalary:19500, email:'supaporn@muni.go.th', status:'active', startDate:'2564-01-10', taxId:'1234567890012', socialSecId:'SS0012' },
  { id:'EMP013', title:'นาย',   firstName:'ณรงค์',  lastName:'พิทักษ์ชน', position:'ครู',                         department:'กองการศึกษา',      baseSalary:32000, email:'narong@muni.go.th',    status:'active', startDate:'2555-09-01', taxId:'1234567890013', socialSecId:'SS0013' },
  { id:'EMP014', title:'นาง',   firstName:'กาญจนา', lastName:'เพ็งพิทักษ์',position:'ครู',                         department:'กองการศึกษา',      baseSalary:32000, email:'kanjana@muni.go.th',   status:'active', startDate:'2556-03-20', taxId:'1234567890014', socialSecId:'SS0014' },
  { id:'EMP015', title:'นางสาว',firstName:'ปิยะมาศ',lastName:'หมั่นเรียน', position:'นักจัดการงานทั่วไป',         department:'กองการศึกษา',      baseSalary:25500, email:'piyamas@muni.go.th',   status:'active', startDate:'2561-05-14', taxId:'1234567890015', socialSecId:'SS0015' },
  { id:'EMP016', title:'นาย',   firstName:'ชาตรี',  lastName:'คิดดี',      position:'นักวิเคราะห์นโยบาย',         department:'กองยุทธศาสตร์และงบประมาณ', baseSalary:33000, email:'chatri@muni.go.th',  status:'active', startDate:'2557-11-08', taxId:'1234567890016', socialSecId:'SS0016' },
  { id:'EMP017', title:'นาง',   firstName:'นิตยา',  lastName:'เจริญสุข',   position:'นักวิเคราะห์นโยบาย',         department:'กองยุทธศาสตร์และงบประมาณ', baseSalary:31500, email:'nittaya@muni.go.th', status:'active', startDate:'2559-02-22', taxId:'1234567890017', socialSecId:'SS0017' },
  { id:'EMP018', title:'นาย',   firstName:'ไพรัตน์',lastName:'ขยันดี',     position:'เจ้าพนักงานธุรการ',          department:'กองยุทธศาสตร์และงบประมาณ', baseSalary:21500, email:'pairat@muni.go.th',  status:'active', startDate:'2562-07-30', taxId:'1234567890018', socialSecId:'SS0018' },
  { id:'EMP019', title:'นาย',   firstName:'บุญเลิศ',lastName:'ดีมาก',      position:'นายช่างโยธา',                department:'กองช่าง',          baseSalary:26500, email:'boonlert@muni.go.th',  status:'active', startDate:'2560-09-15', taxId:'1234567890019', socialSecId:'SS0019' },
  { id:'EMP020', title:'นางสาว',firstName:'อังคณา',lastName:'สดชื่น',      position:'นักทรัพยากรบุคคล',           department:'สำนักปลัดเทศบาล', baseSalary:27000, email:'angkana@muni.go.th',   status:'active', startDate:'2560-12-01', taxId:'1234567890020', socialSecId:'SS0020' },
]

const makeDefaultRow = (e: Employee): PayrollRow => ({
  // A new payroll line must never invent statutory deductions or allowances.
  // HR enters and saves the actual values for the period.
  empId: e.id, periodBaseSalary: e.baseSalary, salaryCalculationMethod: 'FULL_MONTH', extra: 0, posAllowance: 0,
  debtKTB: 0, tax: 0, social: 0, funeral: 0, ktb: 0, gsb: 0,
  customIncome: {}, customDeduction: {},
})

// Deterministic extras per employee index so seed data is stable
const EXTRA_AMOUNTS = [1500, 800, 0, 1200, 0, 900, 2000, 600, 0, 1100, 1400, 0, 700, 1800, 500, 1300, 0, 1000, 1600, 400]
const DEBT_KTB_AMOUNTS = [2500, 0, 0, 1800, 0, 3000, 0, 2200, 0, 1500, 0, 0, 2800, 0, 1000, 0, 2400, 0, 1900, 0]
const KTB_AMOUNTS = [1500, 0, 0, 1200, 800, 0, 1700, 0, 0, 900, 0, 0, 1100, 1300, 0, 1000, 0, 700, 0, 600]

const buildDept = (id: string, pid: string, dept: string, status: DeptStatus, sub?: string, subAt?: string, approvedBy?: string, approvedAt?: string, rejectedAt?: string, rejectionReason?: string): DeptPayroll => {
  const emps = EMPLOYEES.filter(e => e.department === dept)
  const rows: Record<string, PayrollRow> = {}
  emps.forEach(e => {
    const globalIdx = EMPLOYEES.findIndex(emp => emp.id === e.id)
    rows[e.id] = { ...makeDefaultRow(e), extra: EXTRA_AMOUNTS[globalIdx] ?? 0, debtKTB: DEBT_KTB_AMOUNTS[globalIdx] ?? 0, ktb: KTB_AMOUNTS[globalIdx] ?? 0 }
  })
  const emailStatuses: Record<string, EmailStatus> = {}
  emps.forEach(e => { emailStatuses[e.id] = status === 'approved' ? 'sent' : 'waiting' })
  return { id, periodId: pid, department: dept, status, rows, submittedBy: sub, submittedAt: subAt, approvedBy, approvedAt, rejectedAt, rejectionReason, updatedAt: subAt || '2025-07-28T09:00:00Z', emailStatuses, employees: emps }
}

const SEED_PERIODS: PayrollPeriod[] = [
  {
    id: 'PP-2025-07', month: 7, year: 2025, payDate: '2025-07-31', note: 'รอบเงินเดือนปกติ เดือนกรกฎาคม 2568',
    createdAt: '2025-07-20T08:00:00Z', createdBy: 'นางสาวสมใจ พนักงานฝ่ายธุรการ',
    depts: [
      buildDept('DP-01', 'PP-2025-07', 'สำนักปลัดเทศบาล',             'approved', 'นางสาวสมใจ พนักงานฝ่ายธุรการ', '2025-07-25T10:00:00Z', 'นายวิเชียร ผู้บริหาร', '2025-07-26T09:00:00Z'),
      buildDept('DP-02', 'PP-2025-07', 'กองคลัง',                      'approved', 'นางสาวสมใจ พนักงานฝ่ายธุรการ', '2025-07-25T11:00:00Z', 'นายวิเชียร ผู้บริหาร', '2025-07-26T09:30:00Z'),
      buildDept('DP-03', 'PP-2025-07', 'กองช่าง',                      'pending',  'นางสาวสมใจ พนักงานฝ่ายธุรการ', '2025-07-27T14:00:00Z'),
      buildDept('DP-04', 'PP-2025-07', 'กองสาธารณสุขและสิ่งแวดล้อม',   'rejected', 'นางสาวสมใจ พนักงานฝ่ายธุรการ', '2025-07-26T16:00:00Z', undefined, undefined, '2025-07-27T08:30:00Z', 'ยอดภาษีหัก ณ ที่จ่ายไม่ถูกต้อง กรุณาตรวจสอบและส่งใหม่'),
      buildDept('DP-05', 'PP-2025-07', 'กองการศึกษา',                  'draft'),
      buildDept('DP-06', 'PP-2025-07', 'กองยุทธศาสตร์และงบประมาณ',     'draft'),
    ],
  },
  {
    id: 'PP-2025-06', month: 6, year: 2025, payDate: '2025-06-30', note: '',
    createdAt: '2025-06-18T08:00:00Z', createdBy: 'นางสาวสมใจ พนักงานฝ่ายธุรการ',
    depts: DEPARTMENTS.map((dept, i) => buildDept(`DP-JUN-0${i+1}`, 'PP-2025-06', dept, 'closed', 'นางสาวสมใจ พนักงานฝ่ายธุรการ', '2025-06-22T10:00:00Z', 'นายวิเชียร ผู้บริหาร', '2025-06-23T09:00:00Z')),
  },
]

const SEED_USERS: UserAccount[] = [
  { id: 'U1', username: 'hr01',       name: 'นางสาวสมใจ รักงาน',      role: 'hr',       active: true },
  { id: 'U2', username: 'director01', name: 'นายวิเชียร บริหารดี',     role: 'director', active: true },
  { id: 'U3', username: 'admin01',    name: 'นายสุทธิ IT Support',     role: 'admin',    active: true },
  { id: 'U4', username: 'hr02',       name: 'นางพรทิพย์ ขยันดี',      role: 'hr',       active: true },
]

const LOGIN_MAP: Record<string, { name: string; role: Role; department: string | null }> = {
  hr01:       { name: 'นางสาวสมใจ รักงาน',  role: 'hr', department: 'กองคลัง' },
  director01: { name: 'นายวิเชียร บริหารดี', role: 'director', department: null },
  admin01:    { name: 'นายสุทธิ IT Support', role: 'admin', department: null },
}

// ─── Utilities ────────────────────────────────────────────────────────────────

const thb = (n: number) => n.toLocaleString('th-TH', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
const thbInt = (n: number) => n.toLocaleString('th-TH')
const BUDDHIST_LOCALE = 'th-TH-u-ca-buddhist'
const formatBuddhistDate = (value: string | Date, long = false) => new Intl.DateTimeFormat(BUDDHIST_LOCALE, {
  timeZone: 'Asia/Bangkok', day: 'numeric', month: long ? 'long' : 'numeric', year: 'numeric',
}).format(new Date(value))
const formatBuddhistDateTime = (value: string | Date) => new Intl.DateTimeFormat(BUDDHIST_LOCALE, {
  timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit',
}).format(new Date(value))

const MONTH_TH = ['', 'มกราคม','กุมภาพันธ์','มีนาคม','เมษายน','พฤษภาคม','มิถุนายน','กรกฎาคม','สิงหาคม','กันยายน','ตุลาคม','พฤศจิกายน','ธันวาคม']
const MONTH_EN_SHORT = ['', 'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const TAX_MONTH_LABELS = ['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']

const periodLabel = (p: PayrollPeriod) => `${MONTH_TH[p.month]} ${p.year + 543}`

const BATCH_STATUS_MAP: Record<string, DeptStatus> = {
  DRAFT: 'draft', SUBMITTED: 'pending', APPROVED: 'approved', REJECTED: 'rejected', PAID: 'closed',
}
const batchStatus = (status: string, reviewState?: string): DeptStatus =>
  status === 'SUBMITTED' && reviewState === 'PENDING_REVIEW' ? 'review_pending' : BATCH_STATUS_MAP[status] ?? 'draft'

const databaseEmployeeToPayrollEmployee = (employee: DatabaseEmployee, departments: Department[], positions: Position[]): Employee => ({
  id: employee.employee_code, databaseId: employee.id,
  title: employee.prefix ?? '',
  firstName: employee.first_name,
  lastName: employee.last_name,
  position: positions.find(position => position.id === employee.position_id)?.name ?? '–',
  organization: employee.organization_name ?? '–',
  employeeType: employeeTypeText(employee),
  department: departments.find(department => department.id === employee.department_id)?.name ?? '–',
  baseSalary: Number(employee.base_salary),
  email: employee.email ?? '',
  status: employee.status === 'ACTIVE' ? 'active' : 'inactive',
  startDate: employee.start_date ?? '',
  taxId: employee.national_id,
  socialSecId: '',
})

const STANDARD_PAY_ITEM_CODES = new Set(['EXTRA_PAY', 'POS_ALLOW', 'KTB_LOAN', 'TAX', 'SSF', 'FUNERAL_FUND', 'SAVINGS_BANK_LOAN'])

const STANDARD_PAY_ITEM_ROW_FIELDS = {
  EXTRA_PAY: 'extra', POS_ALLOW: 'posAllowance', KTB_LOAN: 'debtKTB', TAX: 'tax',
  SSF: 'social', FUNERAL_FUND: 'funeral', KTB_BANK: 'ktb', SAVINGS_BANK_LOAN: 'gsb',
} as const

const payItemAmountOf = (row: PayrollRow, code: string): number => {
  const field = STANDARD_PAY_ITEM_ROW_FIELDS[code as keyof typeof STANDARD_PAY_ITEM_ROW_FIELDS]
  return field ? Number(row[field]) || 0 : row.customIncome?.[code] ?? row.customDeduction?.[code] ?? 0
}

const mapPayrollPeriods = (records: PayrollPeriodRecord[], employees: DatabaseEmployee[], departments: Department[], positions: Position[]): PayrollPeriod[] => {
  const payrollEmployees = employees.map(employee => databaseEmployeeToPayrollEmployee(employee, departments, positions))
  const payrollEmployeesByCode = new Map(payrollEmployees.map(employee => [employee.id, employee]))
  return records.map(record => ({
    id: String(record.id), databaseId: record.id, month: record.month, year: record.year,
    payDate: record.pay_date ?? `${record.year}-${String(record.month).padStart(2, '0')}-01`, note: record.note ?? '',
    createdAt: record.created_at, createdBy: record.created_by_name ?? '–',
    depts: record.departments.map(batch => {
      const order = batch.employee_order ?? []
      const orderedItems = order.length
        ? [...batch.payroll_items].sort((left, right) => {
            const leftIndex = order.indexOf(left.employee_id)
            const rightIndex = order.indexOf(right.employee_id)
            return (leftIndex < 0 ? order.length : leftIndex) - (rightIndex < 0 ? order.length : rightIndex)
          })
        : batch.payroll_items
      const rows: Record<string, PayrollRow> = {}
      const emailStatuses: Record<string, EmailStatus> = {}
      const emailItemIds: Record<string, number> = {}
      const emailSentAt: Record<string, string> = {}
      orderedItems.forEach(item => {
        const lines = Object.fromEntries(item.lines.map(line => [line.code, Number(line.amount)]))
        rows[item.employee_code] = {
          empId: item.employee_code, extra: lines.EXTRA_PAY ?? 0, posAllowance: lines.POS_ALLOW ?? 0,
          periodBaseSalary: Number(item.base_salary),
          salaryCalculationMethod: item.calculation_method === 'DAILY' ? 'DAILY' : 'FULL_MONTH',
          salaryCalculationBaseDays: item.calculation_base_days ?? undefined,
          salaryPayableDays: item.payable_days ?? undefined,
          salaryCalculationStartDate: item.calculation_start_date ?? undefined,
          salaryCalculationEndDate: item.calculation_end_date ?? undefined,
          salaryCalculationReason: item.calculation_reason ?? undefined,
          debtKTB: lines.KTB_LOAN ?? 0, tax: lines.TAX ?? 0, social: lines.SSF ?? 0,
          funeral: lines.FUNERAL_FUND ?? 0, ktb: lines.KTB_BANK ?? 0, gsb: lines.SAVINGS_BANK_LOAN ?? 0,
          customIncome: Object.fromEntries(item.lines.filter(line => line.category === 'EARNING' && !STANDARD_PAY_ITEM_CODES.has(line.code)).map(line => [line.code, Number(line.amount)])),
          customDeduction: Object.fromEntries(item.lines.filter(line => line.category === 'DEDUCTION' && !STANDARD_PAY_ITEM_CODES.has(line.code)).map(line => [line.code, Number(line.amount)])),
        }
        const status = item.email_status
        emailStatuses[item.employee_code] = status === 'SENT' ? 'sent' : status === 'FAILED' ? 'failed' : 'waiting'
        emailItemIds[item.employee_code] = item.id
        if (item.email_sent_at) emailSentAt[item.employee_code] = item.email_sent_at
      })
      // A payroll batch is a historical snapshot.  Do not replace its staff list
      // with every current employee in the department: someone removed from this
      // month's table must not reappear in Director/Admin summaries after login.
      const batchEmployees = orderedItems.map(item => {
        const currentEmployee = payrollEmployeesByCode.get(item.employee_code)
        if (currentEmployee) {
          return {
            ...currentEmployee,
            title: item.prefix ?? currentEmployee.title,
            firstName: item.first_name,
            lastName: item.last_name,
            position: item.position_name ?? currentEmployee.position,
          organization: item.organization_name ?? currentEmployee.organization,
            department: batch.department_name,
            baseSalary: Number(item.full_month_salary ?? currentEmployee.baseSalary),
          }
        }
        // Keep old payrolls viewable even if the employee was later deactivated
        // and therefore is no longer returned by the live employee directory.
        return {
          id: item.employee_code,
          databaseId: item.employee_id,
          title: item.prefix ?? '',
          firstName: item.first_name,
          lastName: item.last_name,
          position: item.position_name ?? '–',
          organization: item.organization_name ?? '–',
          department: batch.department_name,
          baseSalary: Number(item.full_month_salary ?? item.base_salary),
          email: '',
          status: 'inactive' as const,
          startDate: '',
          taxId: '',
          socialSecId: '',
        }
      })
      return {
        id: String(batch.id), databaseId: batch.id, periodId: String(record.id), department: batch.department_name,
        status: batchStatus(batch.status, batch.review_state), rows, submittedBy: batch.submitted_by_name ?? undefined,
        submittedById: batch.submitted_by_id ?? undefined,
        submittedAt: batch.submitted_at ?? undefined, approvedBy: batch.approved_by_name ?? undefined,
        approvedAt: batch.approved_at ?? undefined, reviewedBy: batch.reviewed_by_name ?? undefined,
        reviewedAt: batch.reviewed_at ?? undefined, rejectionReason: batch.reject_reason ?? undefined,
        updatedAt: batch.approved_at ?? batch.submitted_at ?? batch.created_at,
        emailStatuses,
        emailItemIds,
        emailSentAt,
        excludedEmployeeIds: batch.excluded_employee_codes ?? [],
        employeeOrder: order.length ? orderedItems.map(item => item.employee_code) : undefined,
        employees: batchEmployees,
        revisionNumber: batch.revision_number ?? 0,
        revisionType: batch.revision_type ?? undefined,
        revisionReason: batch.revision_reason ?? undefined,
        revisionCreatedBy: batch.revision_created_by_name ?? undefined,
        editVersion: batch.edit_version ?? 0,
        lastEditedAt: batch.last_edited_at ?? undefined,
        lastEditedBy: batch.last_edited_by_name ?? undefined,
        visiblePayItemCodes: batch.visible_pay_item_codes ?? undefined,
      }
    }),
  }))
}

const mapPayrollHistoryBatch = (batch: PayrollBatchRecord, period: PayrollPeriod): DeptPayroll => {
  const rows: Record<string, PayrollRow> = {}
  const employees = batch.payroll_items.map(item => {
    const lines = Object.fromEntries(item.lines.map(line => [line.code, Number(line.amount)]))
    rows[item.employee_code] = {
      empId: item.employee_code, extra: lines.EXTRA_PAY ?? 0, posAllowance: lines.POS_ALLOW ?? 0,
      periodBaseSalary: Number(item.base_salary),
      salaryCalculationMethod: item.calculation_method === 'DAILY' ? 'DAILY' : 'FULL_MONTH',
      salaryCalculationBaseDays: item.calculation_base_days ?? undefined,
      salaryPayableDays: item.payable_days ?? undefined,
      salaryCalculationStartDate: item.calculation_start_date ?? undefined,
      salaryCalculationEndDate: item.calculation_end_date ?? undefined,
      salaryCalculationReason: item.calculation_reason ?? undefined,
      debtKTB: lines.KTB_LOAN ?? 0, tax: lines.TAX ?? 0, social: lines.SSF ?? 0,
      funeral: lines.FUNERAL_FUND ?? 0, ktb: lines.KTB_BANK ?? 0, gsb: lines.SAVINGS_BANK_LOAN ?? 0,
      customIncome: Object.fromEntries(item.lines.filter(line => line.category === 'EARNING' && !STANDARD_PAY_ITEM_CODES.has(line.code)).map(line => [line.code, Number(line.amount)])),
      customDeduction: Object.fromEntries(item.lines.filter(line => line.category === 'DEDUCTION' && !STANDARD_PAY_ITEM_CODES.has(line.code)).map(line => [line.code, Number(line.amount)])),
    }
    return {
      id: item.employee_code, title: item.prefix ?? '', firstName: item.first_name, lastName: item.last_name,
      position: item.position_name ?? '–', organization: item.organization_name ?? '–', department: batch.department_name, baseSalary: Number(item.full_month_salary ?? item.base_salary),
      email: '', status: 'inactive' as const, startDate: '', taxId: '', socialSecId: '',
    }
  })
  return {
    id: String(batch.id), databaseId: batch.id, periodId: period.id, department: batch.department_name,
    status: batchStatus(batch.status, batch.review_state), rows, submittedBy: batch.submitted_by_name ?? undefined,
    submittedById: batch.submitted_by_id ?? undefined,
    submittedAt: batch.submitted_at ?? undefined, approvedBy: batch.approved_by_name ?? undefined,
    approvedAt: batch.approved_at ?? undefined, reviewedBy: batch.reviewed_by_name ?? undefined,
    reviewedAt: batch.reviewed_at ?? undefined, rejectionReason: batch.reject_reason ?? undefined,
    updatedAt: batch.approved_at ?? batch.submitted_at ?? batch.created_at, employees,
    revisionNumber: batch.revision_number ?? 0, revisionType: batch.revision_type ?? undefined,
    revisionReason: batch.revision_reason ?? undefined, revisionCreatedBy: batch.revision_created_by_name ?? undefined,
    editVersion: batch.edit_version ?? 0, lastEditedAt: batch.last_edited_at ?? undefined,
    lastEditedBy: batch.last_edited_by_name ?? undefined,
    visiblePayItemCodes: batch.visible_pay_item_codes ?? undefined,
  }
}

const escapeMarkup = (value: unknown) => String(value ?? '')
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&#039;')

// Work in satang so that half a satang always rounds up, as it does on the server.
const dailySalary = (monthly: number, baseDays: number, payableDays: number) =>
  Math.round(Math.round(monthly * 100) * payableDays / baseDays) / 100
const payrollBaseSalary = (e: Employee, r: PayrollRow) => Number.isFinite(r.periodBaseSalary) ? Number(r.periodBaseSalary) : e.baseSalary
const rowGross = (e: Employee, r: PayrollRow) => payrollBaseSalary(e, r) + r.extra + r.posAllowance + Object.values(r.customIncome ?? {}).reduce((sum, value) => sum + value, 0)
const rowDeduct = (r: PayrollRow) => r.debtKTB + r.tax + r.social + r.funeral + r.gsb + Object.values(r.customDeduction ?? {}).reduce((sum, value) => sum + value, 0)
const rowNet = (e: Employee, r: PayrollRow) => rowGross(e, r) - rowDeduct(r)

// รูปแบบทางการของรายงาน ใช้ร่วมกันทั้ง HR / Director / Admin
const PAYROLL_REPORT_COLUMNS = [
  'ลำดับ', 'ชื่อ-นามสกุล', 'ตำแหน่ง', 'เงินเดือน', 'เงินเพิ่ม/\nค่าตอบแทน',
  'เงินประจำ\nตำแหน่ง', 'รวมรายการรับ', 'เพื่อชำระหนี้\nธนาคารกรุงไทย', 'ภาษีหัก ณ\nที่จ่าย',
  'ประกันสังคม', 'ฌาปนกิจ', 'ธนาคารออมสิน\nสาขาตาคลี', 'รวมรายการหัก', 'ยอดรับสุทธิ',
]
const PAYROLL_REPORT_WIDTHS = [7.19, 21.79, 21.59, 12.39, 12.39, 11.19, 14.39, 15.99, 10.59, 12.39, 10.59, 15.19, 14.19, 12.39]
type PayrollExportEntry = { employee: Employee; row: PayrollRow }

const exportPayrollWorkbook = async ({ period, department, entries }: {
  period: PayrollPeriod; department: string; entries: PayrollExportEntry[]
}) => {
  const ExcelJS = (await import('exceljs')).default
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'PayFlow'
  workbook.created = new Date()
  const sheet = workbook.addWorksheet(`เงินเดือน ${MONTH_TH[period.month]}`)
  sheet.properties.defaultRowHeight = 13
  sheet.pageSetup = {
    paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 1, scale: 67,
    margins: { left: 0.75, right: 0.75, top: 1, bottom: 1, header: 0.51, footer: 0.51 },
  }
  sheet.pageSetup.horizontalCentered = false
  sheet.columns = PAYROLL_REPORT_WIDTHS.map(width => ({ width }))
  PAYROLL_REPORT_WIDTHS.forEach((width, index) => { sheet.getColumn(index + 1).width = width })

  const border = { top: { style: 'thin' as const }, left: { style: 'thin' as const }, bottom: { style: 'thin' as const }, right: { style: 'thin' as const } }
  const centered = { horizontal: 'center' as const, vertical: 'middle' as const, wrapText: false }
  const printedAt = formatBuddhistDateTime(new Date())

  sheet.mergeCells('E1:L1'); sheet.getCell('E1').value = 'เทศบาลเมืองตาคลี'
  sheet.mergeCells('E2:L2'); sheet.getCell('E2').value = 'รายงานการปรับปรุงข้อมูลเงินเดือน'
  sheet.getCell('A3').value = `วันที่พิมพ์ : ${printedAt}`
  sheet.mergeCells('A4:D4'); sheet.getCell('A4').value = '1 ซ.ประชาตาคลี 3 ต.ตาคลี'
  sheet.mergeCells('A5:D5'); sheet.getCell('A5').value = 'อ.ตาคลี จ.นครสวรรค์   60140'
  sheet.mergeCells('E4:L4'); sheet.getCell('E4').value = department
  sheet.mergeCells('E5:L5'); sheet.getCell('E5').value = `ประจำเดือน ${MONTH_TH[period.month]} พ.ศ.${period.year + 543}`
  sheet.getCell('P1').value = 'หน้า 1/1'
  ;[1, 2, 4, 5].forEach(rowNumber => { sheet.getRow(rowNumber).height = rowNumber === 1 ? 26 : rowNumber === 2 ? 16 : 15 })
  ;['E1', 'E2', 'E4', 'E5'].forEach((address, index) => {
    const cell = sheet.getCell(address)
    cell.font = { name: 'Tahoma', size: index === 0 ? 16 : 12, bold: true }
    cell.alignment = centered
  })
  sheet.getCell('A3').font = { name: 'Tahoma', size: 10 }
  sheet.getCell('A4').font = { name: 'Tahoma', size: 10 }
  sheet.getCell('A5').font = { name: 'Tahoma', size: 10 }
  sheet.getCell('P1').font = { name: 'Tahoma', size: 9 }

  try {
    const response = await fetch(takhliLogo)
    const logoId = workbook.addImage({ buffer: await response.arrayBuffer(), extension: 'jpeg' })
    sheet.addImage(logoId, { tl: { col: 6.8, row: 0 }, ext: { width: 48, height: 48 } })
  } catch {
    // รายงานยัง export ได้แม้เบราว์เซอร์ไม่สามารถอ่านไฟล์โลโก้จาก cache ได้
  }

  sheet.mergeCells('A7:D7'); sheet.mergeCells('E7:G7'); sheet.mergeCells('H7:M7'); sheet.mergeCells('N7:N8')
  sheet.getCell('A7').value = 'ข้อมูลพนักงาน'; sheet.getCell('E7').value = 'รายการรับ'; sheet.getCell('H7').value = 'รายการหัก'; sheet.getCell('N7').value = 'ยอดรับสุทธิ'
  PAYROLL_REPORT_COLUMNS.forEach((label, index) => { sheet.getCell(8, index + 1).value = label })
  sheet.getRow(7).height = 13; sheet.getRow(8).height = 42
  for (let row = 7; row <= 8; row += 1) {
    sheet.getRow(row).eachCell({ includeEmpty: true }, cell => {
      cell.font = { name: 'Tahoma', size: 10, bold: true }
      cell.alignment = { ...centered, wrapText: true }
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFCC' } }
      cell.border = border
    })
  }

  const totals = Array(11).fill(0) as number[]
  entries.forEach(({ employee, row }, index) => {
    const values = [employee.baseSalary, row.extra, row.posAllowance, rowGross(employee, row), row.debtKTB, row.tax, row.social, row.funeral, row.gsb, rowDeduct(row), rowNet(employee, row)]
    values.forEach((value, valueIndex) => { totals[valueIndex] += value })
    const sheetRow = sheet.addRow([index + 1, `${employee.title}${employee.firstName} ${employee.lastName}`, employee.position, ...values])
    sheetRow.height = 13
    sheetRow.eachCell({ includeEmpty: true }, (cell, column) => {
      cell.font = { name: 'Tahoma', size: 10 }
      cell.border = border
      cell.alignment = column <= 1 ? centered : { horizontal: column >= 4 ? 'right' : 'left', vertical: 'middle', wrapText: false }
      if (column >= 4) cell.numFmt = '#,##0.00'
    })
  })
  const totalRow = sheet.addRow(['รวมทั้งสิ้น', '', '', ...totals])
  sheet.mergeCells(`A${totalRow.number}:C${totalRow.number}`)
  totalRow.height = 13
  totalRow.eachCell({ includeEmpty: true }, (cell, column) => {
    cell.font = { name: 'Tahoma', size: 10, bold: true }
    cell.border = border
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFCC' } }
    cell.alignment = column >= 4 ? { horizontal: 'right', vertical: 'middle', wrapText: false } : centered
    if (column >= 4) cell.numFmt = '#,##0.00'
  })

  const raw = await workbook.xlsx.writeBuffer()
  const url = URL.createObjectURL(new Blob([raw], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = `ตารางรอบเดือน_${department.replace(/[\\/:*?"<>|]/g, '-')}_${MONTH_EN_SHORT[period.month]}.xlsx`
  anchor.click()
  URL.revokeObjectURL(url)
}

const exportPayrollWorkbookWithCustomItems = async ({ period, department, entries, payItemTypes }: {
  period: PayrollPeriod; department: string; entries: PayrollExportEntry[]; payItemTypes: PayItemType[]
}) => {
  const ExcelJS = (await import('exceljs')).default
  const incomeTypes = payItemTypes.filter(item => item.is_active && item.category === 'EARNING' && !STANDARD_PAY_ITEM_CODES.has(item.code))
  const deductionTypes = payItemTypes.filter(item => item.is_active && item.category === 'DEDUCTION' && !STANDARD_PAY_ITEM_CODES.has(item.code))
  const visible = (code: string) => payItemTypes.some(item => item.is_active && item.code === code)
  const employeeHeaders = ['ลำดับ', 'ชื่อ–นามสกุล', 'ตำแหน่ง', 'หน่วยงาน', 'เงินเดือน']
  const incomeHeaders = [...(visible('EXTRA_PAY') ? ['เงินเพิ่ม/ค่าตอบแทน'] : []), ...(visible('POS_ALLOW') ? ['เงินประจำตำแหน่ง'] : []), ...incomeTypes.map(item => item.name), 'รวมรายการรับ']
  const deductionHeaders = [...(visible('KTB_LOAN') ? ['เพื่อชำระหนี้ธนาคารกรุงไทย'] : []), ...(visible('TAX') ? ['ภาษีหัก ณ ที่จ่าย'] : []), ...(visible('SSF') ? ['ประกันสังคม'] : []), ...(visible('FUNERAL_FUND') ? ['ฌาปนกิจ'] : []), ...(visible('SAVINGS_BANK_LOAN') ? ['ธนาคารออมสิน สาขาตาคลี'] : []), ...deductionTypes.map(item => item.name), 'รวมรายการหัก']
  const headers = [...employeeHeaders, ...incomeHeaders, ...deductionHeaders, 'ยอดรับสุทธิ']
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet(`เงินเดือน ${MONTH_TH[period.month]}`)
  sheet.pageSetup = { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0 }
  sheet.columns = headers.map((header, index) => ({ width: index === 1 ? 24 : index === 2 || index === 3 ? 22 : 14 }))
  sheet.mergeCells(1, 1, 1, headers.length); sheet.getCell(1, 1).value = 'เทศบาลเมืองตาคลี'; sheet.getCell(1, 1).font = { name: 'Tahoma', size: 14, bold: true }; sheet.getCell(1, 1).alignment = { horizontal: 'center' }
  sheet.mergeCells(2, 1, 2, headers.length); sheet.getCell(2, 1).value = `รายงานการปรับปรุงข้อมูลเงินเดือน · ${department} · ${periodLabel(period)}`; sheet.getCell(2, 1).alignment = { horizontal: 'center' }
  const groupRow = sheet.addRow(['ข้อมูลพนักงาน', ...Array(employeeHeaders.length - 1).fill(''), 'รายการรับ', ...Array(incomeHeaders.length - 1).fill(''), 'รายการหัก', ...Array(deductionHeaders.length - 1).fill(''), 'ยอดรับสุทธิ'])
  sheet.mergeCells(groupRow.number, 1, groupRow.number, employeeHeaders.length)
  sheet.mergeCells(groupRow.number, employeeHeaders.length + 1, groupRow.number, employeeHeaders.length + incomeHeaders.length)
  sheet.mergeCells(groupRow.number, employeeHeaders.length + incomeHeaders.length + 1, groupRow.number, employeeHeaders.length + incomeHeaders.length + deductionHeaders.length)
  const headerRow = sheet.addRow(headers)
  ;[groupRow, headerRow].forEach(row => row.eachCell({ includeEmpty: true }, cell => { cell.font = { name: 'Tahoma', size: 9, bold: true }; cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFECECEC' } } }))
  entries.forEach(({ employee, row }, index) => sheet.addRow([index + 1, `${employee.title}${employee.firstName} ${employee.lastName}`, employee.position, employee.organization || '-', employee.baseSalary, ...(visible('EXTRA_PAY') ? [row.extra] : []), ...(visible('POS_ALLOW') ? [row.posAllowance] : []), ...incomeTypes.map(item => row.customIncome?.[item.code] ?? 0), rowGross(employee, row), ...(visible('KTB_LOAN') ? [row.debtKTB] : []), ...(visible('TAX') ? [row.tax] : []), ...(visible('SSF') ? [row.social] : []), ...(visible('FUNERAL_FUND') ? [row.funeral] : []), ...(visible('SAVINGS_BANK_LOAN') ? [row.gsb] : []), ...deductionTypes.map(item => row.customDeduction?.[item.code] ?? 0), rowDeduct(row), rowNet(employee, row)]))
  sheet.eachRow((row, number) => row.eachCell((cell, column) => { cell.font = { name: 'Tahoma', size: number <= 4 ? 9 : 8 }; cell.border = { top: { style: 'thin' }, left: { style: 'thin' }, bottom: { style: 'thin' }, right: { style: 'thin' } }; if (number > 4 && column >= 5) cell.numFmt = '#,##0.00' }))
  const raw = await workbook.xlsx.writeBuffer(); const url = URL.createObjectURL(new Blob([raw], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })); const anchor = document.createElement('a'); anchor.href = url; anchor.download = `ตารางรอบเดือน_${department.replace(/[\\/:*?"<>|]/g, '-')}_${MONTH_EN_SHORT[period.month]}.xlsx`; anchor.click(); URL.revokeObjectURL(url)
}

const printPayrollReport = ({ period, department, status, entries }: {
  period: PayrollPeriod; department: string; status: DeptStatus; entries: PayrollExportEntry[]
}) => {
  const printWindow = window.open('', '_blank', 'width=1200,height=800')
  if (!printWindow) return false
  printWindow.opener = null
  const totals = Array(11).fill(0) as number[]
  const body = entries.map(({ employee, row }, index) => {
    const values = [employee.baseSalary, row.extra, row.posAllowance, rowGross(employee, row), row.debtKTB, row.tax, row.social, row.funeral, row.gsb, rowDeduct(row), rowNet(employee, row)]
    values.forEach((value, valueIndex) => { totals[valueIndex] += value })
    return `<tr><td class="center">${index + 1}</td><td>${escapeMarkup(`${employee.title}${employee.firstName} ${employee.lastName}`)}</td><td>${escapeMarkup(employee.position)}</td>${values.map(value => `<td class="num">${thb(value)}</td>`).join('')}</tr>`
  }).join('')
  printWindow.document.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>รายงานการปรับปรุงข้อมูลเงินเดือน</title><style>@page{size:297mm 210mm;margin:8mm 7mm}@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}*{box-sizing:border-box}body{margin:0;color:#000;background:#fff;font-family:Tahoma,sans-serif;font-size:7.2pt}.head{display:grid;grid-template-columns:1fr auto 1fr;align-items:center}.head img{width:14mm;height:14mm;object-fit:contain}.head-title{text-align:center}.head-title h1,.head-title h2,.head-title p{margin:0}.head-title h1{font-size:13pt;line-height:1.25}.head-title h2{font-size:11pt;line-height:1.25}.head-title p{font-size:8.5pt;margin-top:2px}.page{text-align:right;font-size:8pt}.meta{display:grid;grid-template-columns:repeat(3,1fr);margin:5mm 0 2mm}.meta div:nth-child(2){text-align:center}.meta div:last-child{text-align:right}table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:.45pt solid #000;padding:3px 2px;vertical-align:middle}thead th{background:#ffffcc;text-align:center;font-weight:700;line-height:1.15;font-size:7pt;overflow-wrap:anywhere}tbody td,tfoot td{font-size:6.6pt;line-height:1.15;white-space:nowrap;overflow-wrap:normal;word-break:keep-all}td.num{text-align:right;font-variant-numeric:tabular-nums}td.center{text-align:center}tfoot td{background:#ffffcc;font-weight:700;border-top:1pt solid #000;border-bottom:1pt solid #000}.signatures{display:grid;grid-template-columns:repeat(3,1fr);gap:16mm;margin-top:9mm;text-align:center;line-height:1.65}col.c1{width:3.4%}col.c2{width:4.8%}col.c3{width:11.5%}col.c4{width:7.6%}col.c5{width:7.3%}col.c6{width:6.4%}col.c7{width:7.4%}col.c8{width:7.4%}col.c9{width:6.4%}col.c10{width:6.4%}col.c11{width:6.4%}col.c12{width:6.4%}col.c13{width:6.4%}col.c14{width:6.4%}col.c15{width:7.4%}col.c16{width:7.7%}</style></head><body><div class="head"><div><img src="${takhliLogo}" alt="ตราเทศบาลเมืองตาคลี"></div><div class="head-title"><h1>เทศบาลเมืองตาคลี</h1><h2>รายงานการปรับปรุงข้อมูลเงินเดือน</h2><p>${escapeMarkup(department)} · ประจำเดือน ${escapeMarkup(periodLabel(period))}</p></div><div class="page">หน้า 1/1</div></div><div class="meta"><div><b>วันที่จ่าย:</b> ${escapeMarkup(new Date(period.payDate).toLocaleDateString('th-TH', { dateStyle: 'long' }))}</div><div><b>จำนวนพนักงาน:</b> ${entries.length} คน</div><div><b>สถานะ:</b> ${escapeMarkup(statusLabel[status])}</div></div><table><colgroup>${Array.from({ length: 16 }, (_, index) => `<col class="c${index + 1}">`).join('')}</colgroup><thead><tr><th colspan="5">ข้อมูลพนักงาน</th><th colspan="3">รายการรับ</th><th colspan="6">รายการหัก</th><th rowspan="2">ยอดรับสุทธิ</th></tr><tr>${PAYROLL_REPORT_COLUMNS.slice(0, -1).map(value => `<th>${value}</th>`).join('')}</tr></thead><tbody>${body}</tbody><tfoot><tr><td colspan="4">รวมทั้งสิ้น</td>${totals.map(value => `<td class="num">${thb(value)}</td>`).join('')}</tr></tfoot></table><div class="signatures"><div>ลงชื่อ ........................................................<br>(........................................................)<br>ผู้จัดทำ</div><div>ลงชื่อ ........................................................<br>(........................................................)<br>ผู้ตรวจสอบ</div><div>ลงชื่อ ........................................................<br>(........................................................)<br>ผู้อนุมัติ</div></div><script>window.addEventListener('load',()=>{window.print();window.addEventListener('afterprint',()=>window.close())})<\/script></body></html>`)
  // เอกสารเก่ามี listener print ตอน load อยู่แล้ว จึงกันไม่ให้เรียกซ้ำ แล้วสั่งพิมพ์จาก click นี้โดยตรง
  printWindow.addEventListener('load', event => event.stopImmediatePropagation(), true)
  printWindow.document.close()
  return true
}

const legacyPrintPayrollTemplate = ({ period, department, status, entries }: {
  period: PayrollPeriod; department: string; status: DeptStatus; entries: PayrollExportEntry[]
}) => {
  const printWindow = window.open('', '_blank', 'width=1200,height=800')
  if (!printWindow) return false
  printWindow.opener = null
  const totals = Array(11).fill(0) as number[]
  const body = entries.map(({ employee, row }, index) => {
    const values = [employee.baseSalary, row.extra, row.posAllowance, rowGross(employee, row), row.debtKTB, row.tax, row.social, row.funeral, row.gsb, rowDeduct(row), rowNet(employee, row)]
    values.forEach((value, valueIndex) => { totals[valueIndex] += value })
    return `<tr><td>${index + 1}</td><td>${escapeMarkup(`${employee.title}${employee.firstName} ${employee.lastName}`)}</td><td>${escapeMarkup(employee.position)}</td>${values.map(value => `<td class="num">${thb(value)}</td>`).join('')}</tr>`
  }).join('')
  const widths = PAYROLL_REPORT_WIDTHS.map(width => `${(width / PAYROLL_REPORT_WIDTHS.reduce((sum, value) => sum + value, 0)) * 100}%`)
  const printedAt = formatBuddhistDateTime(new Date())
  printWindow.document.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>รายงานการปรับปรุงข้อมูลเงินเดือน</title><style>
@page{size:A4 landscape;margin:12mm 11mm}@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}*{box-sizing:border-box}body{margin:0;color:#111;background:#fff;font-family:Tahoma,sans-serif;font-size:10pt}.report-head{position:relative;text-align:center;padding-bottom:4mm}.report-head img{position:absolute;left:0;top:0;width:17mm;height:17mm;object-fit:contain}.report-head h1,.report-head h2,.report-head p{margin:0}.report-head h1{font-size:16pt;line-height:1.25}.report-head h2{font-size:12pt;line-height:1.3}.report-head p{font-size:10pt;line-height:1.35}.page{position:absolute;right:0;top:0;font-size:9pt}.report-lines{margin:2mm 0 4mm;font-size:10pt;line-height:1.45}.report-lines div{min-height:5mm}.report-lines .address{text-align:center}.report-lines .department,.report-lines .period{text-align:center;font-size:12pt}.report-lines .period{font-weight:700}table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:.5pt solid #000;padding:2px 3px;vertical-align:middle}thead th{background:#e6f2ff;text-align:center;font-size:10pt;font-weight:700;line-height:1.2;white-space:normal;overflow-wrap:anywhere}tbody td,tfoot td{font-size:10pt;line-height:1.2;white-space:nowrap;overflow-wrap:normal;word-break:keep-all}td:nth-child(1),td:nth-child(2){text-align:center}td.num{text-align:right;font-variant-numeric:tabular-nums}tfoot td{background:#e6f2ff;font-weight:700}.signatures{display:grid;grid-template-columns:repeat(3,1fr);gap:16mm;margin-top:10mm;text-align:center;line-height:1.7;font-size:10pt}
</style></head><body><div class="report-head"><img src="${takhliLogo}" alt="ตราเทศบาลเมืองตาคลี"><div class="page">หน้า 1/1</div><h1>เทศบาลเมืองตาคลี</h1><h2>รายงานการปรับปรุงข้อมูลเงินเดือน</h2></div><div class="report-lines"><div>วันที่พิมพ์ : ${escapeMarkup(printedAt)}</div><div class="address">1 ซ.ประชาตาคลี 3 ต.ตาคลี อ.ตาคลี จ.นครสวรรค์ 60140</div><div class="department">${escapeMarkup(department)}</div><div class="period">ประจำเดือน ${escapeMarkup(periodLabel(period))}</div></div><table><colgroup>${widths.map(width => `<col style="width:${width}">`).join('')}</colgroup><thead><tr><th colspan="5">ข้อมูลพนักงาน</th><th colspan="3">รายการรับ</th><th colspan="6">รายการหัก</th><th rowspan="2">ยอดรับสุทธิ</th></tr><tr>${PAYROLL_REPORT_COLUMNS.slice(0, -1).map(value => `<th>${value}</th>`).join('')}</tr></thead><tbody>${body}</tbody><tfoot><tr><td colspan="4">รวมทั้งสิ้น</td>${totals.map(value => `<td class="num">${thb(value)}</td>`).join('')}</tr></tfoot></table><div class="signatures"><div>ลงชื่อ ........................................................<br>(........................................................)<br>ผู้จัดทำ</div><div>ลงชื่อ ........................................................<br>(........................................................)<br>ผู้ตรวจสอบ</div><div>ลงชื่อ ........................................................<br>(........................................................)<br>ผู้อนุมัติ</div></div><script>window.addEventListener('load',()=>{window.print();window.addEventListener('afterprint',()=>window.close())})<\/script></body></html>`)
  printWindow.document.close()
  return true
}

const printPayrollTemplate = ({ period, department, status: _status, entries }: {
  period: PayrollPeriod; department: string; status: DeptStatus; entries: PayrollExportEntry[]
}) => {
  const printWindow = window.open('', '_blank', 'width=1200,height=800')
  if (!printWindow) return false
  printWindow.opener = null
  const totals = Array(11).fill(0) as number[]
  const body = entries.map(({ employee, row }, index) => {
    const values = [employee.baseSalary, row.extra, row.posAllowance, rowGross(employee, row), row.debtKTB, row.tax, row.social, row.funeral, row.gsb, rowDeduct(row), rowNet(employee, row)]
    values.forEach((value, valueIndex) => { totals[valueIndex] += value })
    return `<tr><td>${index + 1}</td><td>${escapeMarkup(`${employee.title}${employee.firstName} ${employee.lastName}`)}</td><td>${escapeMarkup(employee.position)}</td>${values.map(value => `<td class="num">${thb(value)}</td>`).join('')}</tr>`
  }).join('')
  const columnTracks = PAYROLL_REPORT_WIDTHS.map(width => `${width}fr`).join(' ')
  const colgroup = PAYROLL_REPORT_WIDTHS.map(width => `<col style="width:${(width / PAYROLL_REPORT_WIDTHS.reduce((sum, value) => sum + value, 0)) * 100}%">`).join('')
  const headerCells = PAYROLL_REPORT_COLUMNS.slice(0, -1).map(label => `<th>${escapeMarkup(label).replace(/\n/g, '<br>')}</th>`).join('')
  const printedAt = formatBuddhistDateTime(new Date())
  printWindow.document.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>รายงานการปรับปรุงข้อมูลเงินเดือน</title><style>
@page{size:A4 landscape;margin:25.4mm 19.05mm}@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}*{box-sizing:border-box}body{margin:0;color:#000;background:#fff;font-family:Tahoma,sans-serif;font-size:10pt}.sheet-head{display:grid;grid-template-columns:${columnTracks};grid-template-rows:26pt 16pt 15pt 15pt 12pt;align-items:center;position:relative}.town{grid-column:5/13;grid-row:1;text-align:center;font-weight:700;font-size:16pt}.report-title{grid-column:5/13;grid-row:2;text-align:center;font-weight:700;font-size:12pt}.printed{grid-column:1/5;grid-row:3;font-size:10pt}.address{grid-column:5/13;grid-row:3;text-align:center;font-size:12pt}.department{grid-column:5/13;grid-row:4;text-align:center;font-size:12pt;font-weight:700}.period{grid-column:5/13;grid-row:5;text-align:center;font-size:12pt;font-weight:700}.page{grid-column:16;grid-row:1;text-align:right;font-size:9pt}.logo{grid-column:6/7;grid-row:1/4;z-index:2;justify-self:center;width:13.5mm;height:14.5mm;object-fit:contain}table{width:100%;border-collapse:collapse;table-layout:fixed;margin-top:6mm}th,td{border:.5pt solid #000;padding:2px 3px;vertical-align:middle}thead th{background:#ffffcc;text-align:center;font-family:Tahoma,sans-serif;font-size:10pt;font-weight:700;line-height:1.2;white-space:normal}thead tr:first-child{height:13pt}thead tr:last-child{height:42pt}tbody tr,tfoot tr{height:13pt}tbody td,tfoot td{font-family:Tahoma,sans-serif;font-size:10pt;white-space:nowrap;overflow:visible;line-height:1.2}td:nth-child(1),td:nth-child(2){text-align:center}td.num{text-align:right;font-variant-numeric:tabular-nums}tfoot td{background:#ffffcc;font-weight:700}.signatures{display:grid;grid-template-columns:repeat(3,1fr);gap:16mm;margin-top:10mm;text-align:center;line-height:1.7;font-size:10pt}
</style></head><body><div class="sheet-head"><div class="town">เทศบาลเมืองตาคลี</div><div class="report-title">รายงานการปรับปรุงข้อมูลเงินเดือน</div><div class="printed">วันที่พิมพ์ : ${escapeMarkup(printedAt)}</div><div class="address">1 ซ.ประชาตาคลี 3 ต.ตาคลี อ.ตาคลี จ.นครสวรรค์ 60140</div><div class="department">${escapeMarkup(department)}</div><div class="period">ประจำเดือน ${escapeMarkup(periodLabel(period))}</div><div class="page">หน้า 1/1</div><img class="logo" src="${takhliLogo}" alt="ตราเทศบาลเมืองตาคลี"></div><table><colgroup>${colgroup}</colgroup><thead><tr><th colspan="5">ข้อมูลพนักงาน</th><th colspan="3">รายการรับ</th><th colspan="6">รายการหัก</th><th rowspan="2">ยอดรับสุทธิ</th></tr><tr>${headerCells}</tr></thead><tbody>${body}</tbody><tfoot><tr><td colspan="4">รวมทั้งสิ้น</td>${totals.map(value => `<td class="num">${thb(value)}</td>`).join('')}</tr></tfoot></table><div class="signatures"><div>ลงชื่อ ........................................................<br>(........................................................)<br>ผู้จัดทำ</div><div>ลงชื่อ ........................................................<br>(........................................................)<br>ผู้ตรวจสอบ</div><div>ลงชื่อ ........................................................<br>(........................................................)<br>ผู้อนุมัติ</div></div><script>window.addEventListener('load',()=>{window.print();window.addEventListener('afterprint',()=>window.close()})<\/script></body></html>`)
  printWindow.document.close()
  return true
}

const printPayrollTemplateExact = ({ period, department, status: _status, entries }: {
  period: PayrollPeriod; department: string; status: DeptStatus; entries: PayrollExportEntry[]
}) => {
  const printFrame = document.createElement('iframe')
  printFrame.setAttribute('aria-hidden', 'true')
  Object.assign(printFrame.style, { position: 'fixed', left: '-10000px', top: '0', width: '1px', height: '1px', border: '0', pointerEvents: 'none' })
  document.body.appendChild(printFrame)
  const printWindow = printFrame.contentWindow
  if (!printWindow) {
    printFrame.remove()
    return false
  }
  const totals = Array(11).fill(0) as number[]
  const body = entries.map(({ employee, row }, index) => {
    const values = [employee.baseSalary, row.extra, row.posAllowance, rowGross(employee, row), row.debtKTB, row.tax, row.social, row.funeral, row.gsb, rowDeduct(row), rowNet(employee, row)]
    values.forEach((value, valueIndex) => { totals[valueIndex] += value })
    return `<tr><td>${index + 1}</td><td>${escapeMarkup(`${employee.title}${employee.firstName} ${employee.lastName}`)}</td><td>${escapeMarkup(employee.position)}</td>${values.map(value => `<td class="num">${thb(value)}</td>`).join('')}</tr>`
  }).join('')
  const colgroup = PAYROLL_REPORT_WIDTHS.map(width => `<col style="width:${(width / PAYROLL_REPORT_WIDTHS.reduce((sum, value) => sum + value, 0)) * 100}%">`).join('')
  const headers = PAYROLL_REPORT_COLUMNS.slice(0, -1).map(label => `<th>${escapeMarkup(label).replace(/\n/g, '<br>')}</th>`).join('')
  const printedAt = formatBuddhistDateTime(new Date())
  printWindow.document.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>รายงานการปรับปรุงข้อมูลเงินเดือน</title><style>@page{size:A4 landscape;margin:25.4mm 19.05mm}@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}*{box-sizing:border-box}body{margin:0;color:#000;font-family:Tahoma,sans-serif;font-size:10pt}.header{position:relative}.header img{position:absolute;width:13.5mm;height:14.5mm;object-fit:contain;left:31%;top:0}.header table,.payroll{width:100%;border-collapse:collapse;table-layout:fixed}.header td{height:15pt;vertical-align:middle}.header .municipality{text-align:center;font-size:16pt;font-weight:700;height:26pt}.header .title{text-align:center;font-size:12pt;font-weight:700;height:16pt}.header .date,.header .address{font-size:10pt}.header .department,.header .period{text-align:center;font-size:12pt;font-weight:700}.payroll{margin-top:6mm}.payroll th,.payroll td{border:.5pt solid #000;padding:2px 3px;vertical-align:middle}.payroll thead th{background:#ffffcc;text-align:center;font-size:10pt;font-weight:700;line-height:1.2;white-space:normal}.payroll thead tr:first-child{height:13pt}.payroll thead tr:last-child{height:42pt}.payroll tbody tr,.payroll tfoot tr{height:13pt}.payroll tbody td,.payroll tfoot td{font-size:10pt;white-space:nowrap;line-height:1.2}.payroll td:nth-child(1),.payroll td:nth-child(2){text-align:center}.payroll .num{text-align:right;font-variant-numeric:tabular-nums}.payroll tfoot td{background:#ffffcc;font-weight:700}.signatures{display:grid;grid-template-columns:repeat(3,1fr);gap:16mm;margin-top:10mm;text-align:center;line-height:1.7;font-size:10pt}</style></head><body><div class="header"><img src="${takhliLogo}" alt="ตราเทศบาลเมืองตาคลี"><table><colgroup>${colgroup}</colgroup><tbody><tr><td colspan="4"></td><td colspan="8" class="municipality">เทศบาลเมืองตาคลี</td><td colspan="3"></td><td class="date">หน้า 1/1</td></tr><tr><td colspan="4"></td><td colspan="8" class="title">รายงานการปรับปรุงข้อมูลเงินเดือน</td><td colspan="4"></td></tr><tr><td colspan="4" class="date">วันที่พิมพ์ : ${escapeMarkup(printedAt)}</td><td colspan="8"></td><td colspan="4"></td></tr><tr><td colspan="4" class="address">1 ซ.ประชาตาคลี 3 ต.ตาคลี</td><td colspan="8" class="department">${escapeMarkup(department)}</td><td colspan="4"></td></tr><tr><td colspan="4" class="address">อ.ตาคลี จ.นครสวรรค์&nbsp;&nbsp;&nbsp;60140</td><td colspan="8" class="period">ประจำเดือน ${escapeMarkup(periodLabel(period))}</td><td colspan="4"></td></tr></tbody></table></div><table class="payroll"><colgroup>${colgroup}</colgroup><thead><tr><th colspan="5">ข้อมูลพนักงาน</th><th colspan="3">รายการรับ</th><th colspan="6">รายการหัก</th><th rowspan="2">ยอดรับสุทธิ</th></tr><tr>${headers}</tr></thead><tbody>${body}</tbody><tfoot><tr><td colspan="4">รวมทั้งสิ้น</td>${totals.map(value => `<td class="num">${thb(value)}</td>`).join('')}</tr></tfoot></table><div class="signatures"><div>ลงชื่อ ........................................................<br>(........................................................)<br>ผู้จัดทำ</div><div>ลงชื่อ ........................................................<br>(........................................................)<br>ผู้ตรวจสอบ</div><div>ลงชื่อ ........................................................<br>(........................................................)<br>ผู้อนุมัติ</div></div><script>window.addEventListener('load',()=>{window.print();window.addEventListener('afterprint',()=>window.close()})<\/script></body></html>`)
  printWindow.document.close()
  const tableStyle = printWindow.document.createElement('style')
  tableStyle.textContent = `
    .header .municipality { font-size: 14pt !important; }
    .header .title, .header .department, .header .period { font-size: 11pt !important; }
    .payroll thead th { background: #ECEFF1 !important; font-size: 5.6pt !important; line-height: 1.15 !important; padding: 1px !important; white-space: normal !important; overflow: hidden !important; overflow-wrap: normal !important; word-break: keep-all !important; }
    .payroll tbody td, .payroll tfoot td { font-size: 6.6pt !important; line-height: 1.15 !important; padding: 1px 1.5px !important; white-space: nowrap !important; overflow-wrap: normal !important; word-break: keep-all !important; }
  `
  printWindow.document.head.appendChild(tableStyle)
  printWindow.addEventListener('afterprint', () => printFrame.remove(), { once: true })
  printWindow.focus()
  printWindow.print()
  return true
}

// A column title longer than one line is cut at word boundaries into as many lines of about equal length as it takes
// to stay about a number wide, so a long name does not make its column wider than the figures under it.
// Short titles stay on one line.
const HEADER_ONE_LINE_MAX = 12
const HEADER_LINE_TARGET = 10
const balancedHeader = (name: string) => {
  const text = name.trim().replace(/\s+/g, ' ')
  const visibleLength = (value: string) => value.replace(/[ \u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/g, '').length
  const Segmenter = (Intl as unknown as { Segmenter?: new (locale: string, options: { granularity: 'word' }) => { segment: (value: string) => Iterable<{ segment: string }> } }).Segmenter
  if (visibleLength(text) <= HEADER_ONE_LINE_MAX || !Segmenter) return escapeMarkup(text)
  const words = Array.from(new Segmenter('th', { granularity: 'word' }).segment(text), part => part.segment)
  const target = visibleLength(text) / Math.ceil(visibleLength(text) / HEADER_LINE_TARGET)
  const lines: string[] = []
  let current = ''
  for (const word of words) {
    if (current.trim() && visibleLength(current) + visibleLength(word) / 2 > target) { lines.push(current.trim()); current = '' }
    current += word
  }
  if (current.trim()) lines.push(current.trim())
  if (lines.length > 1 && visibleLength(lines[lines.length - 1]) < 5) lines.splice(-2, 2, `${lines[lines.length - 2]}${lines[lines.length - 1]}`)
  return lines.map(escapeMarkup).join('<br>')
}

const printPayrollWithCustomItems = ({ period, department, entries, payItemTypes, paperSize = 'A4' }: {
  period: PayrollPeriod; department: string; entries: PayrollExportEntry[]; payItemTypes: PayItemType[]; paperSize?: 'A4' | 'Legal'
}) => {
  const incomeTypes = payItemTypes.filter(item => item.is_active && item.category === 'EARNING' && !STANDARD_PAY_ITEM_CODES.has(item.code))
  const deductionTypes = payItemTypes.filter(item => item.is_active && item.category === 'DEDUCTION' && !STANDARD_PAY_ITEM_CODES.has(item.code))
  const visible = (code: string) => payItemTypes.some(item => item.is_active && item.code === code)
  const employeeHeaders = ['ลำดับ', 'ชื่อ–นามสกุล', 'ตำแหน่ง', 'หน่วยงาน', 'เงินเดือน']
  const incomeHeaders = [...(visible('EXTRA_PAY') ? ['เงินเพิ่ม/<br>ค่าตอบแทน'] : []), ...(visible('POS_ALLOW') ? ['เงินประจำ<br>ตำแหน่ง'] : []), ...incomeTypes.map(item => balancedHeader(item.name)), 'รวมรายการรับ']
  const deductionHeaders = [...(visible('KTB_LOAN') ? ['เพื่อชำระหนี้<br>ธนาคารกรุงไทย'] : []), ...(visible('TAX') ? ['ภาษีหัก ณ<br>ที่จ่าย'] : []), ...(visible('SSF') ? ['ประกันสังคม'] : []), ...(visible('FUNERAL_FUND') ? ['ฌาปนกิจ'] : []), ...(visible('SAVINGS_BANK_LOAN') ? ['ธนาคารออมสิน<br>สาขาตาคลี'] : []), ...deductionTypes.map(item => balancedHeader(item.name)), 'รวมรายการหัก']
  const headers = [...employeeHeaders, ...incomeHeaders, ...deductionHeaders, 'ยอดรับสุทธิ']
  const amount = (value: number) => `<td class="num">${thb(value)}</td>`
  const rows = entries.map(({ employee, row }, index) => `<tr><td>${index + 1}</td><td class="t">${escapeMarkup(`${employee.title}${employee.firstName} ${employee.lastName}`)}</td><td class="t">${escapeMarkup(employee.position)}</td><td class="t">${escapeMarkup(employee.organization || '-')}</td>${amount(employee.baseSalary)}${visible('EXTRA_PAY') ? amount(row.extra) : ''}${visible('POS_ALLOW') ? amount(row.posAllowance) : ''}${incomeTypes.map(item => amount(row.customIncome?.[item.code] ?? 0)).join('')}${amount(rowGross(employee, row))}${visible('KTB_LOAN') ? amount(row.debtKTB) : ''}${visible('TAX') ? amount(row.tax) : ''}${visible('SSF') ? amount(row.social) : ''}${visible('FUNERAL_FUND') ? amount(row.funeral) : ''}${visible('SAVINGS_BANK_LOAN') ? amount(row.gsb) : ''}${deductionTypes.map(item => amount(row.customDeduction?.[item.code] ?? 0)).join('')}${amount(rowDeduct(row))}${amount(rowNet(employee, row))}</tr>`).join('')
  const totals = (selector: (employee: Employee, row: PayrollRow) => number) => entries.reduce((sum, entry) => sum + selector(entry.employee, entry.row), 0)
  const incomeFooter = incomeTypes.map(item => amount(totals((_, row) => row.customIncome?.[item.code] ?? 0))).join('')
  const deductionFooter = deductionTypes.map(item => amount(totals((_, row) => row.customDeduction?.[item.code] ?? 0))).join('')
  const footer = `<tr><td colspan="4">รวมทั้งสิ้น</td>${amount(totals(employee => employee.baseSalary))}${visible('EXTRA_PAY') ? amount(totals((_, row) => row.extra)) : ''}${visible('POS_ALLOW') ? amount(totals((_, row) => row.posAllowance)) : ''}${incomeFooter}${amount(totals(rowGross))}${visible('KTB_LOAN') ? amount(totals((_, row) => row.debtKTB)) : ''}${visible('TAX') ? amount(totals((_, row) => row.tax)) : ''}${visible('SSF') ? amount(totals((_, row) => row.social)) : ''}${visible('FUNERAL_FUND') ? amount(totals((_, row) => row.funeral)) : ''}${visible('SAVINGS_BANK_LOAN') ? amount(totals((_, row) => row.gsb)) : ''}${deductionFooter}${amount(totals((_, row) => rowDeduct(row)))}${amount(totals((employee, row) => rowNet(employee, row)))}</tr>`
  // Size every amount column by its longest value (or header word) so the font is as large as the page allows,
  // and let the name, position and organization columns wrap so no character is cut off.
  const TEXT_COLUMNS = 4
  const THAI_COMBINING_MARKS = /[\u0E31\u0E34-\u0E3A\u0E47-\u0E4E]/g
  // Real text widths (in em) measured with the fonts the sheet will use. Figures use a narrow face when the computer
  // has one, so they take less width and the font can be larger; titles use the page's Tahoma.
  const measureContext = document.createElement('canvas').getContext('2d')
  const fontInstalled = (name: string) => {
    if (!measureContext) return false
    measureContext.font = '100px monospace'
    const fallbackWidth = measureContext.measureText('0123456789').width
    measureContext.font = `100px "${name}", monospace`
    return measureContext.measureText('0123456789').width !== fallbackWidth
  }
  const narrowFont = ['Arial Narrow', 'Liberation Sans Narrow'].find(fontInstalled)
  const numberFamily = narrowFont ? `"${narrowFont}",Tahoma,sans-serif` : 'Tahoma,sans-serif'
  const textEm = (text: string, bold: boolean, family: string) => {
    if (!measureContext) return Array.from(text).length * 0.6
    measureContext.font = `${bold ? 'bold ' : ''}100px ${family}`
    return measureContext.measureText(text).width / 100
  }
  const valueEm = (text: string, bold: boolean) => textEm(text.replace(/<[^>]*>/g, ''), bold, numberFamily)
  const longestEm = Array<number>(headers.length).fill(0)
  ;[[rows, false], [footer, true]].forEach(([html, bold]) => (html as string).split('</tr>').forEach(tr => {
    let column = 0
    for (const cell of tr.matchAll(/<td([^>]*)>([\s\S]*?)<\/td>/g)) {
      if (column >= TEXT_COLUMNS && column < headers.length) longestEm[column] = Math.max(longestEm[column], valueEm(cell[2], bold as boolean))
      column += Number(/colspan="(\d+)"/.exec(cell[1])?.[1] ?? 1)
    }
  }))
  // The first columns (no., name, position, organization) keep one fixed size and wrap, so all spare width goes to the figures.
  const TEXT_FONT_PT = 6
  const HEADER_SCALE = 0.85
  const columnEm = headers.map((header, index) => index < TEXT_COLUMNS ? 0 : Math.max(longestEm[index], 2.8, ...header.split('<br>').map(part => textEm(part.replace(/<[^>]*>/g, ''), true, 'Tahoma,sans-serif') * HEADER_SCALE)))
  const pageWidthMm = paperSize === 'Legal' ? 355.6 : 297
  const PAGE_WIDTH_MM = pageWidthMm - 10
  const TEXT_SHARES = [0.022, 0.065, 0.06, 0.06]
  const amountShare = 1 - TEXT_SHARES.reduce((sum, share) => sum + share, 0)
  const CELL_PADDING_MM = 1 // 0.4mm each side plus the border
  const SAFETY = 1.04
  const mmPerPoint = 0.3528
  const amountColumnCount = headers.length - TEXT_COLUMNS
  const fittedSize = (PAGE_WIDTH_MM * amountShare - amountColumnCount * CELL_PADDING_MM) / (columnEm.slice(TEXT_COLUMNS).reduce((sum, em) => sum + em, 0) * mmPerPoint * SAFETY)
  const printFontSize = Math.round(Math.max(3, Math.min(16, fittedSize)) * 10) / 10
  const amountWidthsMm = columnEm.slice(TEXT_COLUMNS).map(em => em * mmPerPoint * printFontSize * SAFETY + CELL_PADDING_MM)
  const amountWidthTotal = amountWidthsMm.reduce((sum, width) => sum + width, 0)
  const columnWidths = [...TEXT_SHARES.map(share => share * 100), ...amountWidthsMm.map(width => width / amountWidthTotal * amountShare * 100)]
  const colgroup = `<colgroup>${columnWidths.map(width => `<col style="width:${width.toFixed(3)}%">`).join('')}</colgroup>`
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: '1px', height: '1px', border: '0' })
  document.body.appendChild(frame)
  const doc = frame.contentDocument
  if (!doc) { frame.remove(); return false }
  doc.open()
  doc.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>รายงานการปรับปรุงข้อมูลเงินเดือน</title><style>@page{size:A4 landscape;margin:18mm 5mm 14mm}*{box-sizing:border-box}body{margin:0;font-family:Tahoma,sans-serif;color:#111;font-size:${TEXT_FONT_PT}pt}@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}h1,h2,p{margin:0;text-align:center}h1{font-size:14pt}h2{font-size:10pt;margin-top:2px}.meta{display:flex;justify-content:space-between;margin:4mm 0 3mm;font-size:8pt}table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:.45pt solid #555;padding:.42em .4mm;vertical-align:middle;line-height:1.2;overflow:hidden;text-overflow:clip}thead{display:table-header-group}tr{break-inside:avoid}th{background:#ffffcc;text-align:center;font-size:${Math.round(printFontSize * HEADER_SCALE * 10) / 10}pt;white-space:normal;word-break:keep-all}td{font-size:${TEXT_FONT_PT}pt;white-space:nowrap}td:first-child{text-align:center}td.t{white-space:normal;overflow-wrap:anywhere;text-align:left}td.num{font-size:${printFontSize}pt;text-align:right;font-variant-numeric:tabular-nums;font-family:${numberFamily}}tfoot td{background:#ffffcc;font-weight:700}</style></head><body><h1>เทศบาลเมืองตาคลี</h1><h2>รายงานการปรับปรุงข้อมูลเงินเดือน</h2><p>${escapeMarkup(department)} · ประจำเดือน ${escapeMarkup(periodLabel(period))}</p><div class="meta"><span>วันที่จ่าย ${escapeMarkup(formatBuddhistDate(period.payDate))}</span><span>จำนวนพนักงาน ${entries.length} คน</span><span>วันที่พิมพ์ ${escapeMarkup(formatBuddhistDate(new Date()))}</span></div><table>${colgroup}<thead><tr><th colspan="${employeeHeaders.length}">ข้อมูลพนักงาน</th><th colspan="${incomeHeaders.length}">รายการรับ</th><th colspan="${deductionHeaders.length}">รายการหัก</th><th rowspan="2">ยอดรับสุทธิ</th></tr><tr>${employeeHeaders.map(header => `<th>${header}</th>`).join('')}${incomeHeaders.map(header => `<th>${header}</th>`).join('')}${deductionHeaders.map(header => `<th>${header}</th>`).join('')}</tr></thead><tbody>${rows}</tbody><tfoot>${footer}</tfoot></table><script>window.addEventListener('load',()=>{window.print();window.addEventListener('afterprint',()=>window.frameElement?.remove())})<\/script></body></html>`)
  const paperStyle = doc.createElement('style')
  paperStyle.textContent = `@page{size:${paperSize === 'Legal' ? '355.6mm 215.9mm' : '297mm 210mm'};margin:18mm 5mm 14mm}`
  doc.head.appendChild(paperStyle)
  doc.close()
  return true
}

const deptEmps = (dept: DeptPayroll) => dept.employees ?? []
// Custom pay items that carry money in this batch. They are part of the totals,
// so read-only tables must show a column for each of them.
const usedCustomPayItems = (dept: DeptPayroll, payItemTypes: PayItemType[], key: 'customIncome' | 'customDeduction') => {
  const totals = new Map<string, number>()
  deptEmps(dept).forEach(employee => Object.entries(dept.rows[employee.id]?.[key] ?? {}).forEach(([code, value]) => {
    if (value) totals.set(code, (totals.get(code) ?? 0) + value)
  }))
  return [...totals].map(([code, total]) => ({ code, total, name: payItemTypes.find(item => item.code === code)?.name ?? code }))
}
// The pay items a department's own table shows: the columns it selected, plus custom items that carry money
// in this batch. Printing must match that table, so a column the department never uses (e.g. an allowance
// only the school has) is left off the sheet and the remaining columns get a larger font.
const printablePayItemTypes = (dept: DeptPayroll, payItemTypes: PayItemType[]) => {
  const selected = dept.visiblePayItemCodes
  const usedCustomCodes = new Set([
    ...usedCustomPayItems(dept, payItemTypes, 'customIncome'),
    ...usedCustomPayItems(dept, payItemTypes, 'customDeduction'),
  ].map(item => item.code))
  return payItemTypes.filter(item => item.is_active && (STANDARD_PAY_ITEM_CODES.has(item.code) ? !selected || selected.includes(item.code) : usedCustomCodes.has(item.code)))
}
const deptTotals = (dept: DeptPayroll) => {
  const emps = deptEmps(dept)
  let totalBase = 0, totalExtra = 0, totalPos = 0, totalGross = 0, totalDebtKTB = 0, totalTax = 0, totalSocial = 0, totalFuneral = 0, totalKTB = 0, totalGSB = 0, totalDeduct = 0, totalNet = 0
  emps.forEach(e => {
    const r = dept.rows[e.id] ?? makeDefaultRow(e)
    totalBase  += payrollBaseSalary(e, r)
    totalExtra += r.extra
    totalPos   += r.posAllowance
    totalGross += rowGross(e, r)
    totalDebtKTB += r.debtKTB
    totalTax += r.tax
    totalSocial += r.social
    totalFuneral += r.funeral
    totalKTB += r.ktb
    totalGSB += r.gsb
    totalDeduct += rowDeduct(r)
    totalNet   += rowNet(e, r)
  })
  return { totalBase, totalExtra, totalPos, totalGross, totalDebtKTB, totalTax, totalSocial, totalFuneral, totalKTB, totalGSB, totalDeduct, totalNet, count: emps.length }
}

const periodTotals = (p: PayrollPeriod) => {
  let base = 0, gross = 0, deduct = 0, net = 0, emps = 0
  p.depts.forEach(d => { const t = deptTotals(d); base += t.totalBase; gross += t.totalGross; deduct += t.totalDeduct; net += t.totalNet; emps += t.count })
  return { base, gross, deduct, net, emps }
}

const statusLabel: Record<DeptStatus, string> = {
  draft: 'แบบร่าง', review_pending: 'รอผู้ตรวจสอบ', pending: 'รอผู้บริหารอนุมัติ', approved: 'อนุมัติแล้ว', rejected: 'ส่งกลับแก้ไข', closed: 'ปิดรอบแล้ว',
}

// One status for a whole period: the earliest step any department is still waiting on.
const periodStatusOf = (depts: DeptPayroll[]): { type: DeptStatus; label: string } => {
  const waiting: Array<[DeptStatus, string]> = [['review_pending', 'รอผู้ตรวจสอบ'], ['pending', 'รอผู้บริหารอนุมัติ'], ['rejected', 'ส่งกลับแก้ไข'], ['draft', 'แบบร่าง']]
  for (const [status, label] of waiting) {
    const count = depts.filter(dept => dept.status === status).length
    if (count) return { type: status, label: `${label} ${count}/${depts.length} ฝ่าย` }
  }
  return { type: 'approved', label: `เสร็จสิ้น ${depts.length}/${depts.length} ฝ่าย` }
}

function StatusBadge({ s }: { s: DeptStatus }) {
  const dot: Record<DeptStatus, string> = { draft:'●', review_pending:'◔', pending:'◔', approved:'✓', rejected:'✕', closed:'■' }
  return <span className={`badge badge-${s}`}>{dot[s]} {statusLabel[s]}</span>
}

type SortDirection = 'asc' | 'desc'

function compareTableValues(left: unknown, right: unknown) {
  if (typeof left === 'number' && typeof right === 'number') return left - right
  return String(left ?? '').localeCompare(String(right ?? ''), 'th', { numeric: true, sensitivity: 'base' })
}

function filterEmployeeNames<T>(items: T[], query: string, firstName: (item: T) => string, lastName: (item: T) => string): T[] {
  const keyword = query.trim().replace(/\s+/g, ' ').toLocaleLowerCase('th-TH')
  if (!keyword) return items
  if (keyword.includes(' ')) return items.filter(item => `${firstName(item)} ${lastName(item)}`.toLocaleLowerCase('th-TH').includes(keyword))
  const byFirstName = items.filter(item => firstName(item).toLocaleLowerCase('th-TH').includes(keyword))
  return byFirstName.length ? byFirstName : items.filter(item => lastName(item).toLocaleLowerCase('th-TH').includes(keyword))
}

function SortableTh({ label, sortKey, activeKey, direction, onSort, align = 'left', className }: {
  label: string; sortKey: string; activeKey: string; direction: SortDirection
  onSort: (key: string) => void; align?: 'left' | 'center' | 'right'; className?: string
}) {
  const active = activeKey === sortKey
  return <th className={className} style={{ textAlign: align }}><button type="button" className={`table-sort-button${active ? ' active' : ''}`} style={{ justifyContent: align === 'right' ? 'flex-end' : align === 'center' ? 'center' : 'flex-start' }} onClick={() => onSort(sortKey)}><span>{label}</span><span className="table-sort-stacked" aria-hidden><span className={active && direction === 'asc' ? 'selected' : ''}>▲</span><span className={active && direction === 'desc' ? 'selected' : ''}>▼</span></span></button></th>
}

// ─── Background ───────────────────────────────────────────────────────────────

function Background() {
  return (
    <div className="fixed inset-0 -z-10 overflow-hidden" style={{ background: 'linear-gradient(160deg, #F7F8FF 0%, #FAFAFF 40%, #FFF8F6 80%, #F5F8FF 100%)' }}>
      <div className="orb" style={{ width: 500, height: 500, top: -120, left: -100, background: 'radial-gradient(circle, rgba(205,180,255,0.22) 0%, transparent 70%)' }} />
      <div className="orb" style={{ width: 400, height: 400, bottom: -60, right: -60, background: 'radial-gradient(circle, rgba(189,224,254,0.20) 0%, transparent 70%)' }} />
      <div className="orb" style={{ width: 280, height: 280, top: '35%', right: '20%', background: 'radial-gradient(circle, rgba(255,180,162,0.14) 0%, transparent 70%)' }} />
    </div>
  )
}

// ─── Toast ────────────────────────────────────────────────────────────────────

function Toast({ msg, type, onClose }: { msg: string; type?: 'success' | 'error' | 'info'; onClose: () => void }) {
  // The parent passes a new callback on every render; do not restart the timer for it.
  const onCloseRef = useRef(onClose)
  onCloseRef.current = onClose
  useEffect(() => { const t = setTimeout(() => onCloseRef.current(), 3500); return () => clearTimeout(t) }, [])
  return (
    <div className={`toast ${type === 'success' ? 'toast-success' : type === 'error' ? 'toast-error' : ''}`}>
      <span>{type === 'success' ? '✓' : type === 'error' ? '✕' : 'ℹ'}</span>
      {msg}
    </div>
  )
}

// ─── Modal ────────────────────────────────────────────────────────────────────

function Modal({ title, children, onClose, size, closeOnBackdrop = true }: { title: string; children: React.ReactNode; onClose: () => void; size?: 'lg' | 'xl'; closeOnBackdrop?: boolean }) {
  return (
    <div className="modal-overlay" onClick={event => closeOnBackdrop && event.target === event.currentTarget && onClose()}>
      <div className={`modal ${size === 'lg' ? 'modal-lg' : size === 'xl' ? 'modal-xl' : ''}`} onClick={event => event.stopPropagation()}>
        <div className="flex items-center justify-between px-6 py-5" style={{ borderBottom: '1px solid rgba(0,0,0,0.07)' }}>
          <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 17, color: '#1A1A1A' }}>{title}</div>
          <button className="btn btn-ghost btn-sm" style={{ borderRadius: '50%', width: 32, height: 32, padding: 0 }} onClick={onClose}>✕</button>
        </div>
        <div className="px-6 py-5">{children}</div>
      </div>
    </div>
  )
}

// ─── Sidebar ─────────────────────────────────────────────────────────────────

function Sidebar({ role, page, setPage, canApprovePayroll, canReview = false }: { canReview?: boolean; role: Role; page: Page; setPage: (p: Page) => void; canApprovePayroll: boolean }) {
  type NavEntry = { id: Page; label: string; icon: string }
  const hrNav: NavEntry[] = [
    { id: 'dashboard', label: 'หน้าหลัก', icon: '🏠' },
    { id: 'periods',   label: 'รอบเงินเดือน', icon: '📅' },
    { id: 'employees', label: 'พนักงาน', icon: '👥' },
    { id: 'payslip-status', label: 'สถานะการส่งอีเมล', icon: '📨' },
    { id: 'annual-tax', label: 'รายงาน', icon: '📊' },
  ]
  const dirNav: NavEntry[] = [
    { id: 'dashboard', label: 'หน้าหลัก', icon: '🏠' },
    { id: 'director-approvals', label: 'อนุมัติเงินเดือน', icon: '✅' },
    { id: 'periods',   label: 'รอบเงินเดือน', icon: '📅' },
    { id: 'employees', label: 'พนักงาน', icon: '👥' },
    { id: 'payslip-status', label: 'สถานะการส่งอีเมล', icon: '📨' },
    { id: 'annual-tax', label: 'รายงาน', icon: '📊' },
  ]
  const reviewerNav: NavEntry[] = [
    { id: 'dashboard', label: 'หน้าหลัก', icon: '🏠' },
    { id: 'reviewer-approvals', label: 'ตรวจเงินเดือน', icon: '✅' },
    { id: 'periods', label: 'รอบเงินเดือน', icon: '📅' },
    { id: 'employees', label: 'พนักงาน', icon: '👥' },
    { id: 'payslip-status', label: 'สถานะการส่งอีเมล', icon: '📨' },
    { id: 'annual-tax', label: 'รายงาน', icon: '📊' },
  ]
  const adminNav: NavEntry[] = [
    { id: 'dashboard',     label: 'หน้าหลัก', icon: '🏠' },
    ...(canApprovePayroll ? [{ id: 'director-approvals' as Page, label: 'อนุมัติเงินเดือน', icon: '✅' }] : []),
    { id: 'periods',       label: 'รอบเงินเดือน', icon: '📅' },
    { id: 'employees',     label: 'พนักงาน', icon: '👥' },
    { id: 'payslip-status',label: 'สถานะการส่งอีเมล', icon: '📨' },
    { id: 'annual-tax',    label: 'รายงาน', icon: '📊' },
    { id: 'admin-users',   label: 'จัดการผู้ใช้งาน', icon: '👤' },
    { id: 'admin-logs',    label: 'บันทึกการใช้งาน', icon: '🛡️' },
  ]
  const roleNav = role === 'hr' ? hrNav : role === 'director' ? dirNav : role === 'reviewer' ? reviewerNav : adminNav
  // An account that was given the review right keeps its own menu and gains the review page.
  const navItems = canReview && role !== 'reviewer' ? [roleNav[0], reviewerNav[1], ...roleNav.slice(1)] : roleNav

  return (
    <aside className="sidebar flex flex-col" style={{ width: 220, minWidth: 220, height: '100vh', position: 'sticky', top: 0, flexShrink: 0 }}>
      {/* Logo */}
      <div className="px-4 py-4" style={{ borderBottom: '1px solid rgba(0,0,0,0.06)', display: 'flex', alignItems: 'center', gap: 10 }}>
        <img src={takhliLogo} alt="โลโก้หน่วยงาน" style={{ width: 40, height: 40, borderRadius: 10, objectFit: 'cover', flexShrink: 0 }} />
        <div>
          <div style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: 17, color: '#1A1A1A', letterSpacing: '-0.02em', lineHeight: 1.2 }}>
            <span style={{ color: 'var(--purple-600)' }}>Pay</span>Flow
          </div>
          <div style={{ fontSize: 10.5, color: 'var(--text-muted)', marginTop: 2 }}>ระบบจัดทำเงินเดือน</div>
        </div>
      </div>
      {/* Nav */}
      <nav className="flex-1 px-3 py-3 overflow-y-auto">
        {navItems.map(n => (
          <button key={n.id} className={`nav-item ${page === n.id || (page === 'period-detail' && n.id === 'periods') || (page === 'dept-table' && n.id === 'periods') || (page === 'director-detail' && n.id === (canReview ? 'reviewer-approvals' : 'director-approvals')) || (page === 'employee-form' && n.id === 'employees') ? 'active' : ''}`}
            onClick={() => setPage(n.id)}>
            <span style={{ fontSize: 15, width: 20, textAlign: 'center' }}>{n.icon}</span>
            <span>{n.label}</span>
          </button>
        ))}
      </nav>
    </aside>
  )
}

// ─── Page Header ─────────────────────────────────────────────────────────────

function PageHeader({ title, subtitle, actions, breadcrumb }: { title: string; subtitle?: string; actions?: React.ReactNode; breadcrumb?: React.ReactNode }) {
  return (
    <div className="mb-6">
      {breadcrumb && <div style={{ fontSize: 12.5, color: 'var(--text-muted)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 4 }}>{breadcrumb}</div>}
      <div className="flex items-start justify-between gap-4">
        <div>
          <h1 style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 24, color: '#1A1A1A', margin: 0, letterSpacing: '-0.02em' }}>{title}</h1>
          {subtitle && <p style={{ fontSize: 13.5, color: 'var(--text-secondary)', marginTop: 4, margin: 0 }}>{subtitle}</p>}
        </div>
        {actions && <div className="flex items-center gap-2 flex-shrink-0">{actions}</div>}
      </div>
    </div>
  )
}

function Crumb({ items }: { items: { label: string; onClick?: () => void }[] }) {
  return (
    <>
      {items.map((item, i) => (
        <span key={i} className="flex items-center gap-1">
          {i > 0 && <span style={{ color: '#CBD5E1' }}>›</span>}
          {item.onClick
            ? <button onClick={item.onClick} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--purple-600)', fontWeight: 500, padding: 0, fontSize: 'inherit' }}>{item.label}</button>
            : <span style={{ color: 'var(--text-secondary)' }}>{item.label}</span>}
        </span>
      ))}
    </>
  )
}

// ─── KPI Card ─────────────────────────────────────────────────────────────────

function KpiCard({ label, value, unit, icon, sub, accent, tone }: { label: string; value: string; unit?: string; icon: string; sub?: string; accent?: string; tone?: 'purple' | 'green' | 'orange' | 'blue' }) {
  const color = accent || 'var(--purple-600)'
  const toneStyle = tone === 'purple' ? { background: 'linear-gradient(135deg, #F2ECFF 0%, #E5F1FF 100%)', valueColor: '#7C4DCC' }
    : tone === 'green' ? { background: 'linear-gradient(135deg, #ECFDF3 0%, #F3FCF7 100%)', valueColor: '#15803D' }
    : tone === 'orange' ? { background: 'linear-gradient(135deg, #FFF5EA 0%, #FFF9F4 100%)', valueColor: '#C65B10' }
    : tone === 'blue' ? { background: 'linear-gradient(135deg, #F2ECFF 0%, #E5F1FF 100%)', valueColor: '#7C4DCC' }
    : null
  return (
    <div className="kpi-card" style={toneStyle ? { background: toneStyle.background, borderColor: 'rgba(124, 77, 204, 0.10)' } : undefined}>
      <div className="flex items-center justify-between mb-3">
        <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-secondary)', textTransform: 'uppercase', letterSpacing: '0.04em' }}>{label}</span>
        <div style={{ width: 34, height: 34, borderRadius: 10, background: `${color}18`, display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: 16 }}>{icon}</div>
      </div>
      <div style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: 26, color: toneStyle?.valueColor ?? '#1A1A1A', letterSpacing: '-0.02em', lineHeight: 1 }}>
        {value}{unit && <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-secondary)', marginLeft: 4 }}>{unit}</span>}
      </div>
      {sub && <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 6 }}>{sub}</div>}
    </div>
  )
}

// ─── SVG Line Chart ───────────────────────────────────────────────────────────

function LineChart({ datasets, labels }: { datasets: { label: string; values: number[]; color: string }[]; labels: string[] }) {
  const W = 560, H = 160, PAD = { t: 16, r: 20, b: 28, l: 56 }
  const allVals = datasets.flatMap(d => d.values)
  const maxV = Math.max(...allVals) || 1
  const minV = 0
  const range = maxV - minV

  const xScale = (i: number) => PAD.l + (i / (labels.length - 1)) * (W - PAD.l - PAD.r)
  const yScale = (v: number) => PAD.t + (1 - (v - minV) / range) * (H - PAD.t - PAD.b)

  const path = (vals: number[]) => vals.map((v, i) => `${i === 0 ? 'M' : 'L'} ${xScale(i)} ${yScale(v)}`).join(' ')

  return (
    <div style={{ overflowX: 'auto' }}>
      <svg viewBox={`0 0 ${W} ${H}`} style={{ width: '100%', minWidth: 400 }}>
        {/* Grid lines */}
        {[0, 0.25, 0.5, 0.75, 1].map(pct => {
          const y = PAD.t + pct * (H - PAD.t - PAD.b)
          const val = maxV * (1 - pct)
          return (
            <g key={pct}>
              <line x1={PAD.l} y1={y} x2={W - PAD.r} y2={y} stroke="rgba(0,0,0,0.06)" strokeWidth={1} />
              <text x={PAD.l - 6} y={y + 4} textAnchor="end" style={{ fontSize: 9, fill: 'var(--text-muted)' }}>{(val / 1000).toFixed(0)}k</text>
            </g>
          )
        })}
        {/* X labels */}
        {labels.map((l, i) => (
          <text key={i} x={xScale(i)} y={H - 4} textAnchor="middle" style={{ fontSize: 9, fill: 'var(--text-muted)' }}>{l}</text>
        ))}
        {/* Lines */}
        {datasets.map(d => (
          <g key={d.label}>
            <path d={path(d.values)} fill="none" stroke={d.color} strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" opacity={0.85} />
            {d.values.map((v, i) => <circle key={i} cx={xScale(i)} cy={yScale(v)} r={3} fill={d.color} />)}
          </g>
        ))}
      </svg>
      <div className="flex items-center gap-5 justify-center mt-2" style={{ flexWrap: 'wrap' }}>
        {datasets.map(d => (
          <div key={d.label} className="flex items-center gap-1.5">
            <div style={{ width: 24, height: 3, borderRadius: 99, background: d.color }} />
            <span style={{ fontSize: 11, color: 'var(--text-secondary)' }}>{d.label}</span>
          </div>
        ))}
      </div>
    </div>
  )
}

function AnnualTaxBarChart({ values, labels, highlightedMonth }: { values: number[]; labels: string[]; highlightedMonth?: number }) {
  const W = 680, H = 205, PAD = { t: 22, r: 18, b: 34, l: 54 }
  const maxValue = Math.max(...values, 1)
  const plotWidth = W - PAD.l - PAD.r
  const plotHeight = H - PAD.t - PAD.b
  const slotWidth = plotWidth / values.length
  const barWidth = Math.min(28, slotWidth * 0.56)
  const formatAxis = (value: number) => value >= 1000 ? `${Math.round(value / 1000)}k` : String(Math.round(value))

  return (
    <div className="dashboard-annual-tax-chart" aria-label="กราฟภาษีหัก ณ ที่จ่ายสะสมรายเดือน">
      <svg viewBox={`0 0 ${W} ${H}`} role="img">
        <title>ภาษีหัก ณ ที่จ่ายสะสมรายเดือน</title>
        {[0, 0.25, 0.5, 0.75, 1].map(progress => {
          const y = PAD.t + (1 - progress) * plotHeight
          return <g key={progress}>
            <line x1={PAD.l} y1={y} x2={W - PAD.r} y2={y} stroke="rgba(45, 32, 73, 0.10)" strokeWidth="1" />
            <text x={PAD.l - 8} y={y + 3.5} textAnchor="end" className="dashboard-annual-tax-axis">{formatAxis(maxValue * progress)}</text>
          </g>
        })}
        {values.map((value, index) => {
          const height = value > 0 ? Math.max(2, (value / maxValue) * plotHeight) : 0
          const x = PAD.l + index * slotWidth + (slotWidth - barWidth) / 2
          const y = PAD.t + plotHeight - height
          const isHighlighted = highlightedMonth === index + 1
          return <g key={labels[index]}>
            {value > 0 && <rect x={x} y={y} width={barWidth} height={height} rx="4" fill={isHighlighted ? '#6D3FD1' : '#A78BFA'} />}
            <text x={PAD.l + index * slotWidth + slotWidth / 2} y={H - 10} textAnchor="middle" className="dashboard-annual-tax-axis">{labels[index]}</text>
          </g>
        })}
      </svg>
    </div>
  )
}

function CategoryDonut({ title, total, items, tone }: {
  title: string; total: number; items: { label: string; value: number; color: string }[]; tone: 'income' | 'deduct'
}) {
  const radius = 34
  const circumference = 2 * Math.PI * radius
  const [activeItem, setActiveItem] = useState<{ label: string; value: number; color: string } | null>(null)
  let progress = 0
  const visibleItems = items.filter(item => item.value > 0)

  return (
    <section className={`dashboard-category-donut dashboard-category-donut-${tone}`}>
      <div className="dashboard-category-donut-heading">
        <div style={{ fontFamily: 'var(--font-display)', fontSize: 13, fontWeight: 700 }}>{title}</div>
        <div style={{ fontSize: 10.5, color: 'var(--text-muted)' }}>รอบปัจจุบัน</div>
      </div>
      <div className="dashboard-category-donut-body">
        <div className="dashboard-category-donut-chart" aria-label={title}>
          <svg viewBox="0 0 88 88" role="img">
            <title>{title}</title>
            <circle cx="44" cy="44" r={radius} fill="none" stroke="rgba(0,0,0,0.06)" strokeWidth="11" />
            {visibleItems.map(item => {
              const length = total > 0 ? (item.value / total) * circumference : 0
              const offset = -progress
              progress += length
              return <circle key={item.label} cx="44" cy="44" r={radius} fill="none" stroke={item.color} strokeWidth="11" strokeDasharray={`${length} ${circumference - length}`} strokeDashoffset={offset} transform="rotate(-90 44 44)" style={{ cursor: 'pointer', transition: 'opacity 0.16s ease' }} opacity={activeItem && activeItem.label !== item.label ? 0.34 : 1} onMouseEnter={() => setActiveItem(item)} onMouseLeave={() => setActiveItem(null)} onFocus={() => setActiveItem(item)} onBlur={() => setActiveItem(null)} tabIndex={0} />
            })}
          </svg>
          <div className="dashboard-category-donut-total"><strong>{thb(Math.round(activeItem?.value ?? total))}</strong><span>{activeItem ? activeItem.label : 'รวมทั้งหมด'}</span></div>
        </div>
        <div className="dashboard-category-donut-list">
          {visibleItems.map(item => (
            <div key={item.label} className="dashboard-category-donut-row" onMouseEnter={() => setActiveItem(item)} onMouseLeave={() => setActiveItem(null)}>
              <span><i style={{ background: item.color }} />{item.label}</span>
              <strong>{thb(Math.round(item.value))} บาท</strong>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}

// ─── Login Page ───────────────────────────────────────────────────────────────

function LoginPage({ onLogin, notice = '' }: { onLogin: (user: AuthUser) => void; notice?: string }) {
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [showPw, setShowPw] = useState(false)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [sessionChoices, setSessionChoices] = useState<AuthSession[]>([])
  const usernameInvalid = Boolean(username && !/^[A-Za-z0-9._-]+$/.test(username))
  const passwordInvalid = Boolean(password && !/^[\x21-\x7E]+$/.test(password))

  const performLogin = async (replaceSessionId?: string) => {
    setError('')
    if (!username || !password) { setError('กรุณากรอกชื่อผู้ใช้และรหัสผ่าน'); return }
    if (usernameInvalid || passwordInvalid) { setError('ชื่อผู้ใช้และรหัสผ่านต้องใช้ภาษาอังกฤษ ตัวเลข หรือสัญลักษณ์ที่กำหนด และห้ามเว้นวรรค'); return }
    setLoading(true)
    try {
      const user: AuthUser = await loginWithDatabase(username, password, replaceSessionId)
      if (user.role !== 'hr' && user.role !== 'director' && user.role !== 'admin' && user.role !== 'reviewer') {
        clearAccessToken()
        throw new Error('บัญชีนี้ยังไม่มีสิทธิ์ใช้งานในหน้าเว็บ Payroll')
      }
      setSessionChoices([])
      onLogin(user)
    } catch (loginError) {
      if (loginError instanceof SessionLimitError) setSessionChoices(loginError.sessions)
      else setError(loginError instanceof Error ? loginError.message : 'เข้าสู่ระบบไม่สำเร็จ')
      setLoading(false)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    await performLogin()
  }

  return (
    <div
      style={{
        position: 'fixed',
        inset: 0,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: 24,
        overflowY: 'auto',
        background: 'linear-gradient(160deg,#F5F4FF 0%,#EDF5FF 50%,#FFF5F3 100%)',
      }}
    >
      <div className="orb" style={{ width: 500, height: 500, top: -120, left: -80, background: 'radial-gradient(circle,rgba(205,180,255,0.28) 0%,transparent 70%)' }} />
      <div className="orb" style={{ width: 400, height: 400, bottom: -80, right: -60, background: 'radial-gradient(circle,rgba(189,224,254,0.24) 0%,transparent 70%)' }} />
      <div className="glass" style={{ width: '100%', maxWidth: 400, borderRadius: 'var(--radius-xl)', padding: '40px 40px 36px', position: 'relative', zIndex: 1, margin: 'auto' }}>
        {notice && <div role="alert" style={{ marginBottom: 18, padding: '11px 13px', borderRadius: 10, background: '#FFF5E8', border: '1px solid #F3C980', color: '#7A4A00', fontSize: 13, lineHeight: 1.55 }}>{notice}</div>}
        {/* Logo */}
        <div className="text-center mb-8">
          <img src={takhliLogo} alt="โลโก้หน่วยงาน" style={{ width: 72, height: 72, borderRadius: 18, objectFit: 'cover', margin: '0 auto 14px', display: 'block', boxShadow: '0 8px 24px rgba(108,82,217,0.18)' }} />
          <div style={{ fontFamily: 'var(--font-display)', fontWeight: 800, fontSize: 22, color: '#1A1A1A', letterSpacing: '-0.02em' }}>
            <span style={{ color: 'var(--purple-600)' }}>Pay</span>Flow
          </div>
          <div style={{ fontSize: 13, color: 'var(--text-secondary)', marginTop: 4 }}>ระบบจัดทำเงินเดือนและส่งสลิปเงินเดือน</div>
        </div>
        {/* Form */}
        <form onSubmit={handleSubmit} className="flex flex-col gap-4">
          <div>
            <label htmlFor="payflow-login-username" style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#1A1A1A', marginBottom: 6 }}>ชื่อผู้ใช้</label>
            <input id="payflow-login-username" name="username" className="inp" aria-invalid={usernameInvalid} value={username} onChange={e => { setUsername(e.target.value); setError('') }} placeholder="กรอกชื่อผู้ใช้" autoComplete="username" />
            {usernameInvalid && <div className="field-error-hint" role="alert">ชื่อผู้ใช้ต้องเป็นอักษรอังกฤษและไม่เว้นวรรค</div>}
          </div>
          <div>
            <label htmlFor="payflow-login-password" style={{ display: 'block', fontSize: 13, fontWeight: 600, color: '#1A1A1A', marginBottom: 6 }}>รหัสผ่าน</label>
            <div style={{ position: 'relative' }}>
              <input id="payflow-login-password" name="password" className="inp" aria-invalid={passwordInvalid} type={showPw ? 'text' : 'password'} value={password} onChange={e => { setPassword(e.target.value); setError('') }} placeholder="กรอกรหัสผ่าน" autoComplete="current-password" style={{ paddingRight: 44 }} />
              <button type="button" onClick={() => setShowPw(!showPw)} style={{ position: 'absolute', right: 12, top: '50%', transform: 'translateY(-50%)', background: 'none', border: 'none', cursor: 'pointer', color: 'var(--text-muted)', fontSize: 16 }}>
                {showPw ? '◡' : '◠'}
              </button>
            </div>
            {passwordInvalid && <div className="field-error-hint" role="alert">รหัสผ่านห้ามมีภาษาไทยหรือช่องว่าง</div>}
          </div>
          {error && <div style={{ background: 'var(--status-rejected-bg)', border: '1px solid var(--status-rejected-border)', borderRadius: 10, padding: '9px 14px', fontSize: 13, color: 'var(--status-rejected-text)' }}>✕ {error}</div>}
          <button className="btn btn-primary" aria-busy={loading} type="submit" disabled={loading} style={{ width: '100%', marginTop: 4, height: 44, fontSize: 15 }}>
            <BusyLabel busy={loading} label="กำลังเข้าสู่ระบบ…">เข้าสู่ระบบ</BusyLabel>
          </button>
        </form>
        <div style={{ textAlign: 'center', fontSize: 12, color: 'var(--text-muted)', marginTop: 20 }}>
          ลืมรหัสผ่าน? กรุณาติดต่อผู้ดูแลระบบ
        </div>
      </div>
      {sessionChoices.length > 0 && <Modal title="เลือกอุปกรณ์ที่จะออกจากระบบ" onClose={() => setSessionChoices([])}><div className="flex flex-col gap-3"><div style={{ color: 'var(--text-secondary)', fontSize: 13, lineHeight: 1.6 }}>บัญชีนี้ใช้งานครบ 2 อุปกรณ์แล้ว เลือกหนึ่งอุปกรณ์เพื่อออกจากระบบและเข้าใช้งานบนเครื่องนี้</div>{sessionChoices.map(session => <button key={session.session_id} type="button" className="btn btn-secondary" disabled={loading} onClick={() => void performLogin(session.session_id)} style={{ width: '100%', height: 'auto', padding: '12px 14px', justifyContent: 'space-between', textAlign: 'left' }}><span><strong style={{ display: 'block' }}>{session.device_label || 'อุปกรณ์ที่เข้าสู่ระบบ'}</strong><small style={{ color: 'var(--text-secondary)' }}>เข้าสู่ระบบ {new Date(session.created_at).toLocaleString('th-TH')} · IP {session.ip_address || 'ไม่ทราบ'}</small></span><span style={{ color: '#C2413A' }}>ให้ออกจากระบบ</span></button>)}</div></Modal>}
    </div>
  )
}

// ─── Dashboard ────────────────────────────────────────────────────────────────

function DashboardAnalogClock() {
  const [now, setNow] = useState(() => new Date())

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Bangkok', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(now)
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find(item => item.type === type)?.value ?? 0)
  const hour = part('hour')
  const minute = part('minute')
  const second = part('second') + now.getMilliseconds() / 1000
  const thaiDate = new Intl.DateTimeFormat('th-TH-u-ca-buddhist', {
    timeZone: 'Asia/Bangkok', day: 'numeric', month: 'short', year: 'numeric',
  }).format(now)

  return (
    <div className="dashboard-analog-clock" aria-label={`วันที่ ${thaiDate}`}>
      <div className="dashboard-clock-face" aria-hidden="true">
        {Array.from({ length: 12 }, (_, index) => (
          <i
            key={index}
            className={`dashboard-clock-tick ${index % 3 === 0 ? 'dashboard-clock-tick-major' : ''}`}
            style={{ transform: `translateX(-50%) rotate(${index * 30}deg)` }}
          />
        ))}
        <i className="dashboard-clock-hand dashboard-clock-hour" style={{ transform: `rotate(${(hour % 12) * 30 + minute * 0.5}deg)` }} />
        <i className="dashboard-clock-hand dashboard-clock-minute" style={{ transform: `rotate(${minute * 6 + second * 0.1}deg)` }} />
        <i className="dashboard-clock-hand dashboard-clock-second" style={{ transform: `rotate(${second * 6}deg)` }} />
        <i className="dashboard-clock-pin" />
      </div>
      <div className="dashboard-clock-date">{thaiDate}</div>
    </div>
  )
}

function Dashboard({ role, userName, userDepartment, periods, employees, departments, setPage, setActivePeriodId, setActiveDeptId, showToast, announcementOpenSignal, onAnnouncementOpenConsumed, canReview = false }: {
  role: Role; userName: string; userDepartment: string | null; periods: PayrollPeriod[];
  employees: DatabaseEmployee[]; departments: Department[];
  setPage: (p: Page) => void; setActivePeriodId: (id: string) => void; setActiveDeptId: (id: string) => void;
  showToast: (message: string, type?: 'success' | 'error') => void;
  announcementOpenSignal: number;
  onAnnouncementOpenConsumed: () => void;
  canReview?: boolean
}) {
  const [announcements, setAnnouncements] = useState<SystemAnnouncement[]>([])
  const [showAnnouncementModal, setShowAnnouncementModal] = useState(false)
  const [announcementTitle, setAnnouncementTitle] = useState('')
  const [announcementContent, setAnnouncementContent] = useState('')
  const [announcementDate, setAnnouncementDate] = useState('')
  const [announcementTime, setAnnouncementTime] = useState('')
  const [announcementSaving, setAnnouncementSaving] = useState(false)
  const [closingAnnouncementId, setClosingAnnouncementId] = useState<number | null>(null)
  const closeAnnouncementComposer = () => {
    if (announcementSaving) return
    setShowAnnouncementModal(false)
    setAnnouncementTitle('')
    setAnnouncementContent('')
    setAnnouncementDate('')
    setAnnouncementTime('')
  }
  useEffect(() => {
    void getAnnouncements().then(setAnnouncements).catch(() => setAnnouncements([]))
    const timer = window.setInterval(() => {
      void getAnnouncements().then(setAnnouncements).catch(() => undefined)
    }, 60_000)
    return () => window.clearInterval(timer)
  }, [])
  useEffect(() => {
    if (role === 'admin' && announcementOpenSignal > 0) {
      setShowAnnouncementModal(true)
      onAnnouncementOpenConsumed()
    }
  }, [announcementOpenSignal, onAnnouncementOpenConsumed, role])

  const publishAnnouncement = async () => {
    if (!announcementTitle.trim() || !announcementContent.trim() || !announcementDate || !announcementTime) {
      showToast('กรุณากรอกหัวข้อ เนื้อหา และวัน–เวลาเริ่มอัปเดตให้ครบ', 'error')
      return
    }
    const startsAt = new Date(`${announcementDate}T${announcementTime}:00`)
    if (!Number.isFinite(startsAt.getTime()) || startsAt.getTime() < Date.now() + 30_000) {
      showToast('กรุณากำหนดเวลาเริ่มอัปเดตล่วงหน้าอย่างน้อย 1 นาที', 'error')
      return
    }
    setAnnouncementSaving(true)
    try {
      const created = await createAnnouncement({
        title: announcementTitle.trim(),
        content: announcementContent.trim(),
        starts_at: startsAt.toISOString(),
      })
      setAnnouncements(current => [created, ...current])
      setAnnouncementTitle(''); setAnnouncementContent(''); setAnnouncementDate(''); setAnnouncementTime('')
      setShowAnnouncementModal(false)
      showToast('บันทึกและประกาศให้ผู้ใช้งานทุก role แล้ว', 'success')
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'บันทึกประกาศไม่สำเร็จ', 'error')
    } finally {
      setAnnouncementSaving(false)
    }
  }

  const dismissAnnouncement = async (id: number) => {
    if (!window.confirm('ยืนยันการลบประกาศนี้ออกจากระบบหรือไม่')) return
    setClosingAnnouncementId(id)
    try {
      await closeAnnouncement(id)
      setAnnouncements(current => current.filter(item => item.id !== id))
      showToast('ลบประกาศแล้ว', 'success')
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'ลบประกาศไม่สำเร็จ', 'error')
    } finally {
      setClosingAnnouncementId(null)
    }
  }
  const [dashboardPeriodId, setDashboardPeriodId] = useState(periods[0]?.id ?? '')
  useEffect(() => {
    if (!periods.some(period => period.id === dashboardPeriodId)) setDashboardPeriodId(periods[0]?.id ?? '')
  }, [periods, dashboardPeriodId])
  const currentPeriod = periods.find(period => period.id === dashboardPeriodId) ?? periods[0]
  const [dashboardDepartment, setDashboardDepartment] = useState('all')
  const dashboardDepartmentNames = [...new Set([
    ...departments.filter(department => department.is_active).map(department => department.name),
    ...(currentPeriod?.depts.map(department => department.department) ?? []),
  ])]
  useEffect(() => {
    if (dashboardDepartment !== 'all' && !dashboardDepartmentNames.includes(dashboardDepartment)) {
      setDashboardDepartment('all')
    }
  }, [dashboardDepartment, dashboardDepartmentNames.join('|')])
  const currentPeriodIndex = periods.findIndex(period => period.id === currentPeriod?.id)
  const prevPeriod = currentPeriodIndex >= 0 ? periods[currentPeriodIndex + 1] : undefined
  const dashboardYears = [...new Set(periods.map(period => period.year))].sort((a, b) => b - a)
  const dashboardMonths = periods.filter(period => period.year === currentPeriod?.year).map(period => period.month).sort((a, b) => b - a)
  const selectDashboardPeriod = (year: number, month: number) => {
    const period = periods.find(item => item.year === year && item.month === month)
    if (period) setDashboardPeriodId(period.id)
  }
  const [expandedDashboardPeriodId, setExpandedDashboardPeriodId] = useState<string | null>(null)
  const [isDashboardPrinting, setIsDashboardPrinting] = useState(false)
  const [isRecentPeriodsHighlighted, setIsRecentPeriodsHighlighted] = useState(false)
  const recentPeriodsRef = useRef<HTMLDivElement>(null)
  const recentPeriodsHighlightTimer = useRef<number | null>(null)
  const reportDepartment = dashboardDepartment === 'all' ? '' : dashboardDepartment
  const departmentsForReport = (period: PayrollPeriod) => reportDepartment
    ? period.depts.filter(department => department.department === reportDepartment)
    : period.depts
  const totalsForReport = (period: PayrollPeriod) => departmentsForReport(period).reduce((totals, department) => {
    const departmentTotals = deptTotals(department)
    return {
      base: totals.base + departmentTotals.totalBase,
      gross: totals.gross + departmentTotals.totalGross,
      deduct: totals.deduct + departmentTotals.totalDeduct,
      net: totals.net + departmentTotals.totalNet,
      emps: totals.emps + departmentTotals.count,
    }
  }, { base: 0, gross: 0, deduct: 0, net: 0, emps: 0 })
  const currentTotals = currentPeriod ? totalsForReport(currentPeriod) : { base: 0, gross: 0, deduct: 0, net: 0, emps: 0 }
  const prevTotals = prevPeriod ? totalsForReport(prevPeriod) : null

  const pendingDepts = currentPeriod?.depts.filter(d => d.status === 'pending') ?? []

  // Use only records returned by the API; never display demo chart values.
  const chartPeriods = [...periods].slice(0, 7).reverse()
  const monthLabels = chartPeriods.map(period => `${MONTH_TH[period.month].slice(0, 3)} ${String(period.year + 543).slice(-2)}`)
  const lineData = [
    { label: 'รายการรับรวม', values: chartPeriods.map(period => totalsForReport(period).gross), color: '#9C6FE4' },
    { label: 'รายการหักรวม', values: chartPeriods.map(period => totalsForReport(period).deduct), color: '#FFB4A2' },
    { label: 'ยอดรับสุทธิรวม', values: chartPeriods.map(period => totalsForReport(period).net), color: '#22C55E' },
  ]
  const dashboardRows = currentPeriod ? departmentsForReport(currentPeriod).flatMap(dept => Object.values(dept.rows)) : []
  const currentPayrollEmployeeCodes = new Set(dashboardRows.map(row => row.empId))
  const employeesInReportDepartment = employees.filter(employee => {
    if (!reportDepartment) return true
    const employeeDepartment = departments.find(department => department.id === employee.department_id)
    return employeeDepartment?.name === reportDepartment
  })
  const currentPayrollEmployees = employeesInReportDepartment.filter(employee =>
    employee.status === 'ACTIVE' && currentPayrollEmployeeCodes.has(employee.employee_code)
  )
  const missingEmailCount = currentPayrollEmployees.filter(employee => !employee.email?.trim()).length
  const missingPayrollCount = employeesInReportDepartment.filter(employee =>
    employee.status === 'ACTIVE' && !currentPayrollEmployeeCodes.has(employee.employee_code)
  ).length
  const failedEmailCount = currentPeriod ? departmentsForReport(currentPeriod).reduce((count, dept) =>
    count + Object.entries(dept.emailStatuses ?? {}).filter(([employeeCode, status]) =>
      currentPayrollEmployeeCodes.has(employeeCode) && status === 'failed'
    ).length
  , 0) : 0
  const incomeCategories = [
    { label: 'ฐานเงินเดือน', value: currentTotals.base, color: '#7C4DCC' },
    { label: 'เงินเพิ่ม', value: dashboardRows.reduce((sum, row) => sum + row.extra, 0), color: '#A78BFA' },
    { label: 'เงินประจำตำแหน่ง', value: dashboardRows.reduce((sum, row) => sum + row.posAllowance, 0), color: '#D8CCFF' },
    { label: 'รายการรับอื่น ๆ', value: dashboardRows.reduce((sum, row) => sum + Object.values(row.customIncome ?? {}).reduce((total, value) => total + value, 0), 0), color: '#5B3E9E' },
  ]
  const deductionCategories = [
    { label: 'ชำระหนี้ KTB', value: dashboardRows.reduce((sum, row) => sum + row.debtKTB, 0), color: '#E66B62' },
    { label: 'ภาษีหัก ณ ที่จ่าย', value: dashboardRows.reduce((sum, row) => sum + row.tax, 0), color: '#F0A49D' },
    { label: 'ประกันสังคม', value: dashboardRows.reduce((sum, row) => sum + row.social, 0), color: '#F6C8C3' },
    { label: 'ฌาปนกิจ', value: dashboardRows.reduce((sum, row) => sum + row.funeral, 0), color: '#F9DEDA' },
    { label: 'ธนาคาร', value: dashboardRows.reduce((sum, row) => sum + row.gsb, 0), color: '#EBC1B9' },
    { label: 'รายการหักอื่น ๆ', value: dashboardRows.reduce((sum, row) => sum + rowDeduct(row) - (row.debtKTB + row.tax + row.social + row.funeral + row.gsb), 0), color: '#C2463D' },
  ]
  // `periods` is already filtered by the API for the signed-in role.  This
  // keeps HR within its own department and Director/Admin across all departments.
  const annualTaxYear = currentPeriod?.year
  const annualTaxByMonth = Array.from({ length: 12 }, () => 0)
  if (annualTaxYear !== undefined) {
    periods
      .filter(period => period.year === annualTaxYear)
      .forEach(period => period.depts
        .filter(department => department.status === 'approved' && (!reportDepartment || department.department === reportDepartment))
        .forEach(department => {
          Object.values(department.rows).forEach(row => {
            annualTaxByMonth[period.month - 1] += Number(row.tax) || 0
          })
        }))
  }
  const annualTaxTotal = annualTaxByMonth.reduce((sum, value) => sum + value, 0)
  const annualTaxApprovedMonths = annualTaxByMonth.filter(value => value > 0).length
  const annualTaxScope = reportDepartment || 'ทุกฝ่าย'

  const now = new Date()
  const hour = now.getHours()
  const greet = hour < 12 ? 'สวัสดีตอนเช้า' : hour < 17 ? 'สวัสดีตอนบ่าย' : 'สวัสดีตอนเย็น'

  const openCurrentDepartment = () => {
    const department = currentPeriod?.depts[0]
    if (!currentPeriod || !department) return
    setActivePeriodId(currentPeriod.id)
    setActiveDeptId(department.id)
    setPage('dept-table')
  }

  const printDashboard = () => {
    if (role === 'hr') {
      window.print()
      return
    }
    setIsDashboardPrinting(true)
    window.setTimeout(() => window.print(), 120)
  }

  const focusApprovalStatus = () => {
    recentPeriodsRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' })
    setIsRecentPeriodsHighlighted(true)
    if (recentPeriodsHighlightTimer.current !== null) window.clearTimeout(recentPeriodsHighlightTimer.current)
    recentPeriodsHighlightTimer.current = window.setTimeout(() => {
      setIsRecentPeriodsHighlighted(false)
      recentPeriodsHighlightTimer.current = null
    }, 2600)
  }

  useEffect(() => {
    const resetPrintState = () => setIsDashboardPrinting(false)
    window.addEventListener('afterprint', resetPrintState)
    return () => {
      window.removeEventListener('afterprint', resetPrintState)
      if (recentPeriodsHighlightTimer.current !== null) window.clearTimeout(recentPeriodsHighlightTimer.current)
    }
  }, [])

  const quickMenuItems = role === 'hr' ? [
    { step: '①', icon: '👥', label: 'ตรวจรายชื่อพนักงาน', action: () => setPage('employees') },
    { step: '②', icon: '🧾', label: 'จัดทำข้อมูลเงินเดือน', action: () => setPage('periods') },
    { step: '③', icon: '✅', label: 'ตรวจและส่งอนุมัติ', action: openCurrentDepartment },
    { step: '④', icon: '📨', label: 'ติดตามสลิปเงินเดือน', action: () => setPage('payslip-status') },
  ] : role === 'admin' ? [
    { step: '①', icon: '👥', label: 'ตรวจรายชื่อพนักงาน', action: () => setPage('employees') },
    { step: '②', icon: '🧾', label: 'จัดทำข้อมูลเงินเดือน', action: () => setPage('periods') },
    { step: '③', icon: '✅', label: 'ตรวจสอบสถานะอนุมัติ', action: focusApprovalStatus },
    { step: '④', icon: '👤', label: 'จัดการผู้ใช้งาน', action: () => setPage('admin-users') },
  ] : role === 'director' || role === 'reviewer' ? [
    { step: '①', icon: '📋', label: 'ตรวจสอบรอบเงินเดือน', action: () => setPage('periods') },
    { step: '②', icon: '✅', label: role === 'reviewer' ? 'ตรวจเงินเดือน' : 'ตรวจสอบสถานะอนุมัติ', action: role === 'reviewer' ? () => setPage('reviewer-approvals') : focusApprovalStatus },
    { step: '③', icon: '👥', label: 'ดูข้อมูลพนักงาน', action: () => setPage('employees') },
    { step: '④', icon: '🗂️', label: 'ดูประวัติรอบเงินเดือน', action: () => setPage('periods') },
  ] : []

  return (
    <div className="anim flex flex-col gap-5">
      {/* Welcome */}
      <div className="glass" style={{ borderRadius: 'var(--radius-lg)', padding: '24px 28px', background: 'linear-gradient(120deg, rgba(205,180,255,0.18) 0%, rgba(189,224,254,0.15) 60%, rgba(255,180,162,0.10) 100%)' }}>
        <div className="flex items-start justify-between gap-4">
          <div>
            <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--purple-600)', textTransform: 'uppercase', letterSpacing: '0.06em', marginBottom: 4 }}>{greet}</div>
            <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 22, color: '#1A1A1A', letterSpacing: '-0.02em' }}>
              {userName}{role === 'hr' && userDepartment ? <span style={{ fontFamily: 'var(--font-sans)', fontSize: 14, fontWeight: 500, color: 'var(--text-secondary)', marginLeft: 10 }}>พนักงานธุรการฝ่าย{userDepartment}</span> : null}
            </div>
            {currentPeriod && (
              <div style={{ fontSize: 13.5, color: 'var(--text-secondary)', marginTop: 6 }}>
                รอบเงินเดือน <strong style={{ color: '#1A1A1A' }}>{periodLabel(currentPeriod)}</strong> · วันที่จ่าย {formatBuddhistDate(currentPeriod.payDate)}
                {role === 'hr' && pendingDepts.length > 0 && <span style={{ marginLeft: 12, color: 'var(--status-pending-text)', fontWeight: 600 }}>◔ ข้อมูลฝ่ายรออนุมัติ</span>}
              </div>
            )}
          </div>
          <div className="flex items-start gap-3">
            <button className="btn btn-secondary dashboard-print-button" onClick={printDashboard}>🖨️ พิมพ์รายงาน</button>
            <DashboardAnalogClock />
          </div>
        </div>
      </div>

      {announcements.length > 0 && (
        <section className="flex flex-col gap-3" aria-label="ประกาศจากผู้ดูแลระบบ">
          {announcements.map(announcement => (
            <article key={announcement.id} className="card" style={{ padding: '16px 18px', borderLeft: '4px solid #7651DC', background: 'linear-gradient(100deg, #FBF9FF 0%, #FFFFFF 72%)' }}>
              <div className="flex items-start justify-between gap-4">
                <div>
                  <div style={{ fontSize: 12, fontWeight: 700, color: '#7651DC', marginBottom: 4 }}>📣 ประกาศจากผู้ดูแลระบบ</div>
                  <div style={{ fontFamily: 'var(--font-display)', fontSize: 16, fontWeight: 700 }}>{announcement.title}</div>
                  <div style={{ marginTop: 7, fontSize: 13.5, lineHeight: 1.65, whiteSpace: 'pre-wrap', color: 'var(--text-secondary)' }}>{announcement.content}</div>
                  <div style={{ marginTop: 9, fontSize: 12, color: 'var(--text-muted)' }}>กำหนดเริ่มอัปเดต: <strong style={{ color: '#4A3A78' }}>{formatBuddhistDateTime(announcement.starts_at)}</strong> · ประกาศโดย {announcement.created_by_name}</div>
                </div>
                {role === 'admin' && <button className="btn btn-danger btn-sm" aria-busy={closingAnnouncementId === announcement.id} disabled={closingAnnouncementId === announcement.id} onClick={() => void dismissAnnouncement(announcement.id)}><BusyLabel busy={closingAnnouncementId === announcement.id} label="กำลังลบ…">ลบประกาศ</BusyLabel></button>}
              </div>
            </article>
          ))}
        </section>
      )}

      {showAnnouncementModal && (
        <Modal size="xl" title="สร้างประกาศการอัปเดตระบบ" closeOnBackdrop={false} onClose={closeAnnouncementComposer}>
          <div className="flex flex-col gap-4">
            <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.6 }}>ประกาศนี้จะแสดงบนหน้าหลักของพนักงานฝ่ายธุรการ ผู้บริหาร และแอดมินทุกคน</div>
            <FormField label="หัวข้อประกาศ" required><input className="inp" autoFocus maxLength={200} value={announcementTitle} onChange={event => setAnnouncementTitle(event.target.value)} placeholder="เช่น อัปเดตระบบ PayFlow เวอร์ชันใหม่" /></FormField>
            <FormField label="เนื้อหาประกาศ" required><textarea className="inp" rows={5} maxLength={3000} value={announcementContent} onChange={event => setAnnouncementContent(event.target.value)} placeholder="ระบุฟีเจอร์ใหม่ ผลกระทบ และสิ่งที่ผู้ใช้งานควรทราบ" /></FormField>
            <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) minmax(180px, .45fr)', gap: 16 }}>
              <FormField label="วันที่เริ่มอัปเดต (พ.ศ.)" required><BuddhistDateInput value={announcementDate} onChange={setAnnouncementDate} required /></FormField>
              <FormField label="เวลาเริ่มอัปเดต" required><input className="inp" type="time" value={announcementTime} onChange={event => setAnnouncementTime(event.target.value)} required /></FormField>
            </div>
            <div className="flex justify-end gap-3"><button className="btn btn-secondary" disabled={announcementSaving} onClick={closeAnnouncementComposer}>ยกเลิก</button><button className="btn btn-primary" aria-busy={announcementSaving} disabled={announcementSaving} onClick={() => void publishAnnouncement()}><BusyLabel busy={announcementSaving} label="กำลังประกาศ…">บันทึกและประกาศ</BusyLabel></button></div>
          </div>
        </Modal>
      )}

      <div className="card" aria-label="เลือกเดือน ปี และฝ่ายสำหรับแสดงรายงาน" style={{ padding: '12px 14px', display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
        <AppSelect className="inp" style={{ width: 150 }} value={String(currentPeriod?.month ?? '')} onChange={event => selectDashboardPeriod(currentPeriod?.year ?? 0, Number(event.target.value))}>
          {dashboardMonths.map(month => <option key={month} value={month}>{MONTH_TH[month]}</option>)}
        </AppSelect>
        <AppSelect className="inp" style={{ width: 120 }} value={String(currentPeriod?.year ?? '')} onChange={event => {
          const year = Number(event.target.value)
          const period = periods.find(item => item.year === year && item.month === currentPeriod?.month) ?? periods.find(item => item.year === year)
          if (period) setDashboardPeriodId(period.id)
        }}>
          {dashboardYears.map(year => <option key={year} value={year}>{year + 543}</option>)}
        </AppSelect>
        <AppSelect className="inp" style={{ width: 230 }} value={dashboardDepartment} onChange={event => setDashboardDepartment(event.target.value)} aria-label="เลือกฝ่ายที่ต้องการดูรายงาน">
          <option value="all">ทุกฝ่าย</option>
          {dashboardDepartmentNames.map(department => <option key={department} value={department}>{department}</option>)}
        </AppSelect>
      </div>

      <div className="dashboard-quick-menu">
        <div style={{ fontFamily: 'var(--font-display)', fontSize: 15, fontWeight: 700, marginBottom: 10 }}>
          เมนูลัด
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(210px, 1fr))', gap: 12 }}>
          {quickMenuItems.map(item => (
            <button key={item.step} className="quick-menu-card" onClick={item.action}>
              <div className="quick-menu-card-icon"><span>{item.step}</span><span>{item.icon}</span></div>
              <div style={{ fontSize: 14, fontWeight: 700, lineHeight: 1.35 }}>{item.label}</div>
            </button>
          ))}
        </div>
      </div>

      {/* Unified payroll summary */}
      <div className="dashboard-payroll-summary">
        <div className="dashboard-payroll-summary-head">
          <div>
            <div className="dashboard-payroll-summary-title">สรุปรอบเงินเดือน {currentPeriod ? periodLabel(currentPeriod) : ''}</div>
            <div className="dashboard-payroll-summary-subtitle">ภาพรวมรายการเงินเดือนของ{reportDepartment || 'ทุกฝ่าย'}</div>
          </div>
          <div className="dashboard-payroll-people">👥 พนักงาน {thbInt(currentTotals.emps)} คน</div>
        </div>
        <div className="dashboard-payroll-summary-body">
          <div className="dashboard-payroll-net">
            <div className="dashboard-payroll-label">ยอดรับสุทธิรวม</div>
            <div className="dashboard-payroll-net-value">{thb(Math.round(currentTotals.net))}</div>
            <div className="dashboard-payroll-unit">บาท</div>
            {prevTotals && <div className="dashboard-payroll-previous">เดือนก่อน {thb(Math.round(prevTotals.net))} บาท</div>}
          </div>
          <div className="dashboard-payroll-breakdown">
            <div className="dashboard-payroll-row">
              <span>ฐานเงินเดือนรวม</span><strong>{thb(Math.round(currentTotals.base))} บาท</strong>
            </div>
            <div className="dashboard-payroll-row">
              <span>รายการรับรวม</span><strong>{thb(Math.round(currentTotals.gross))} บาท</strong>
            </div>
            <div className="dashboard-payroll-row dashboard-payroll-deduct">
              <span>รายการหักรวม</span><strong>{thb(Math.round(currentTotals.deduct))} บาท</strong>
            </div>
          </div>
        </div>
      </div>

      {role === 'admin' && (
        <>
          <section className="dashboard-admin-alert-strip" aria-label="รายการที่ควรตรวจสอบ">
            <div className="dashboard-admin-alert-item is-failed">
              <span>สถานะการส่งสลิป</span>
              <strong>📨 {failedEmailCount} ราย <em>ส่งไม่สำเร็จ</em></strong>
            </div>
            <div className="dashboard-admin-alert-item is-warning">
              <span>ข้อมูลติดต่อ</span>
              <strong>⚠️ {missingEmailCount} ราย <em>ไม่มีอีเมล</em></strong>
            </div>
            <div className="dashboard-admin-alert-item is-payroll">
              <span>ความครบถ้วนของรอบ</span>
              <strong>👥 {missingPayrollCount} ราย <em>ยังไม่เข้ารอบ</em></strong>
            </div>
            <div className="dashboard-admin-alert-action">
              <button className="btn btn-ghost btn-sm" onClick={() => setPage('payslip-status')}>ดูรายละเอียด →</button>
            </div>
          </section>
        </>
      )}

      <div className="card dashboard-monthly-report" style={{ padding: 24, width: '100%' }}>
        <div className="dashboard-monthly-report-chart">
          <div className="flex items-center justify-between mb-4">
            <div>
              <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 15, color: '#1A1A1A' }}>แนวโน้มค่าใช้จ่ายรายเดือน</div>
              <div style={{ fontSize: 12, color: 'var(--text-muted)', marginTop: 2 }}>ข้อมูลย้อนหลัง 7 เดือน (บาท)</div>
            </div>
          </div>
          <LineChart datasets={lineData} labels={monthLabels} />
        </div>
        <aside className="dashboard-monthly-report-donuts">
          <CategoryDonut title="รายการรับสะสมตามประเภท" total={currentTotals.gross} items={incomeCategories} tone="income" />
          <CategoryDonut title="รายการหักสะสมตามประเภท" total={currentTotals.deduct} items={deductionCategories} tone="deduct" />
        </aside>
      </div>

      <section className="card dashboard-annual-tax-report" aria-label="ภาษีหัก ณ ที่จ่ายสะสมรายปี">
        <div className="dashboard-annual-tax-heading">
          <div>
            <div className="dashboard-annual-tax-title">ภาษีหัก ณ ที่จ่ายสะสมรายปี</div>
            <div className="dashboard-annual-tax-subtitle">{annualTaxScope} · เฉพาะรอบเงินเดือนที่อนุมัติแล้ว</div>
          </div>
          <div className="dashboard-annual-tax-total">
            <span>ปี พ.ศ. {annualTaxYear ? annualTaxYear + 543 : '—'}</span>
            <strong>{thb(Math.round(annualTaxTotal))} <em>บาท</em></strong>
          </div>
        </div>
        <AnnualTaxBarChart values={annualTaxByMonth} labels={['ม.ค.', 'ก.พ.', 'มี.ค.', 'เม.ย.', 'พ.ค.', 'มิ.ย.', 'ก.ค.', 'ส.ค.', 'ก.ย.', 'ต.ค.', 'พ.ย.', 'ธ.ค.']} highlightedMonth={currentPeriod?.month} />
        <div className="dashboard-annual-tax-footer">
          <span>แสดงยอดภาษีที่หักในแต่ละเดือน</span>
          <span>มีข้อมูลภาษี {annualTaxApprovedMonths} เดือน</span>
        </div>
      </section>

      {/* Recent list */}
      <div ref={recentPeriodsRef} className={`card dashboard-recent-periods ${(role === 'director' || role === 'reviewer' || role === 'admin' || canReview) ? 'dashboard-recent-periods-detailed' : ''} ${isRecentPeriodsHighlighted ? 'is-highlighted' : ''}`} style={{ padding: 24 }}>
        <div className="flex items-center justify-between mb-4">
          <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 15 }}>รายการรอบเงินเดือนล่าสุด{reportDepartment ? ` · ${reportDepartment}` : ''}</div>
          <button className="btn btn-ghost btn-sm" style={{ color: 'var(--purple-600)' }} onClick={() => setPage('periods')}>ดูทั้งหมด →</button>
        </div>
        <div style={{ overflowX: 'auto' }}>
          <table className="tbl" style={{ minWidth: 820 }}>
            <thead>
              <tr>
                <th>รอบเงินเดือน</th>
                <th>วันที่จ่าย</th>
                <th>จำนวนพนักงาน</th>
                <th style={{ textAlign: 'right' }}>รายการรับรวม (บาท)</th>
                <th style={{ textAlign: 'right' }}>ยอดรับสุทธิรวม (บาท)</th>
                <th>สถานะ</th>
                {(role === 'director' || role === 'reviewer' || role === 'admin' || canReview) && <th style={{ width: 54, textAlign: 'center' }} aria-label="ดูสถานะแยกฝ่าย" />}
              </tr>
            </thead>
            <tbody>
              {periods.slice(0, 6).map(period => {
                // HR and the Director's selected report view describe one
                // department, not an aggregate such as "remaining 1/6".
                const scopedDepartment = reportDepartment
                  ? period.depts.find(department => department.department === reportDepartment)
                  : undefined
                const totals = scopedDepartment
                  ? (() => {
                      const departmentTotals = deptTotals(scopedDepartment)
                      return {
                        emps: departmentTotals.count,
                        gross: departmentTotals.totalGross,
                        net: departmentTotals.totalNet,
                      }
                    })()
                  : periodTotals(period)
                const isExpanded = expandedDashboardPeriodId === period.id
                const periodStatus = scopedDepartment
                  ? { type: scopedDepartment.status, label: statusLabel[scopedDepartment.status] }
                  : periodStatusOf(period.depts)
                return (
                  <Fragment key={period.id}>
                    <tr key={period.id} style={{ cursor: 'pointer' }} onClick={() => {
                      setActivePeriodId(period.id)
                      if (role === 'hr' && scopedDepartment) {
                        setActiveDeptId(scopedDepartment.id)
                        setPage('dept-table')
                      } else {
                        setPage('period-detail')
                      }
                    }}>
                      <td style={{ fontWeight: 600 }}>{periodLabel(period)}</td>
                      <td style={{ color: 'var(--text-secondary)' }}>{formatBuddhistDate(period.payDate)}</td>
                      <td>{totals.emps} คน</td>
                      <td className="num">{thb(totals.gross)}</td>
                      <td className="num" style={{ fontWeight: 600, color: 'var(--purple-600)' }}>{thb(totals.net)}</td>
                      <td>
                        <span className={`badge badge-${periodStatus.type}`} title="ดูรายละเอียดสถานะแยกฝ่ายจากปุ่มลูกศรด้านขวา">{periodStatus.label}</span>
                      </td>
                      {(role === 'director' || role === 'reviewer' || role === 'admin' || canReview) && (
                        <td style={{ textAlign: 'center' }}>
                          <button
                            className="btn btn-ghost btn-sm"
                            title={isExpanded ? 'ซ่อนสถานะการอนุมัติแยกฝ่าย' : 'แสดงสถานะการอนุมัติแยกฝ่าย'}
                            aria-expanded={isExpanded}
                            onClick={event => {
                              event.stopPropagation()
                              setExpandedDashboardPeriodId(previous => previous === period.id ? null : period.id)
                            }}
                            style={{ color: 'var(--purple-600)', minWidth: 32, padding: '3px 7px', lineHeight: 1, fontSize: 17 }}
                          >{isExpanded ? '⌃' : '⌄'}</button>
                        </td>
                      )}
                    </tr>
                    {(isExpanded || isDashboardPrinting) && (role === 'director' || role === 'reviewer' || role === 'admin' || canReview) && (
                      <tr key={`${period.id}-approval-drawer`} className="dashboard-approval-drawer">
                        <td colSpan={7} style={{ padding: '14px 16px 18px', background: '#FAF9FF' }}>
                          <div className="flex items-center justify-between gap-3" style={{ marginBottom: 10 }}>
                            <div>
                              <div style={{ fontFamily: 'var(--font-display)', fontSize: 14, fontWeight: 700 }}>สถานะการอนุมัติแยกฝ่าย</div>
                              <div style={{ color: 'var(--text-muted)', fontSize: 12, marginTop: 2 }}>รายละเอียดของรอบ {periodLabel(period)}</div>
                            </div>
                            <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{departmentsForReport(period).length} ฝ่าย</span>
                          </div>
                          <div style={{ background: '#FFFFFF', border: '1px solid var(--border)', borderRadius: 10, overflowX: 'auto' }}>
                            <table className="tbl" style={{ minWidth: 800 }}>
                              <thead><tr><th>ฝ่าย</th><th style={{ textAlign: 'center' }}>จำนวนพนักงาน</th><th style={{ textAlign: 'right' }}>รายการรับ</th><th style={{ textAlign: 'right' }}>รายการหัก</th><th style={{ textAlign: 'right' }}>ยอดสุทธิ</th><th style={{ textAlign: 'center' }}>สถานะอนุมัติ</th><th style={{ textAlign: 'center' }}>ดู</th></tr></thead>
                              <tbody>
                                {departmentsForReport(period).map(dept => {
                                  const departmentTotals = deptTotals(dept)
                                  return <tr key={dept.id}>
                                    <td style={{ fontWeight: 600 }}>{dept.department}</td>
                                    <td style={{ textAlign: 'center' }}>{departmentTotals.count} คน</td>
                                    <td className="num" style={{ color: '#15803D' }}>{thb(departmentTotals.totalGross)}</td>
                                    <td className="num" style={{ color: '#B91C1C' }}>{thb(departmentTotals.totalDeduct)}</td>
                                    <td className="num" style={{ color: 'var(--purple-600)', fontWeight: 700 }}>{thb(departmentTotals.totalNet)}</td>
                                    <td style={{ textAlign: 'center' }}><StatusBadge s={dept.status} /></td>
                                    <td style={{ textAlign: 'center' }}><button className="btn btn-secondary btn-xs" onClick={() => { setActivePeriodId(period.id); setActiveDeptId(dept.id); setPage('director-detail') }}>ดู</button></td>
                                  </tr>
                                })}
                              </tbody>
                            </table>
                          </div>
                        </td>
                      </tr>
                    )}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  )
}

// ─── Payroll Periods List ─────────────────────────────────────────────────────

function PeriodsPage({ periods, departments, setPage, setActivePeriodId, setActiveDeptId, role, userDepartment, reloadPayroll, error, showToast }: {
  periods: PayrollPeriod[];
  departments: Department[];
  setPage: (p: Page) => void; setActivePeriodId: (id: string) => void; setActiveDeptId: (id: string) => void;
  role: Role; userDepartment: string | null; reloadPayroll: () => Promise<void>; error: string;
  showToast: (msg: string, type?: 'success' | 'error') => void;
}) {
  const [showCreate, setShowCreate] = useState(false)
  const [createMonth, setCreateMonth] = useState(String(new Date().getMonth() + 1))
  const [createYear, setCreateYear] = useState(String(new Date().getFullYear() + 543))
  const [createPayDate, setCreatePayDate] = useState('')
  const [createNote, setCreateNote] = useState('')
  const [createDepartmentId, setCreateDepartmentId] = useState('')
  const [creating, setCreating] = useState(false)
  const [editingPeriods, setEditingPeriods] = useState(false)
  const [periodToDelete, setPeriodToDelete] = useState<PayrollPeriod | null>(null)
  const [deletingPeriod, setDeletingPeriod] = useState(false)

  const handleCreate = async () => {
    if (creating) return
    setCreating(true)
    try {
      const gregorianYear = parseInt(createYear) - 543
      if (!createDepartmentId) throw new Error('กรุณาเลือกฝ่ายที่ต้องการจัดทำ')
      const result = await createPayrollPeriod({ year: gregorianYear, month: parseInt(createMonth), pay_date: createPayDate, note: createNote, department_id: Number(createDepartmentId) })
      await reloadPayroll()
      setActivePeriodId(String(result.period_id))
      setActiveDeptId(String(result.batch_id))
      setShowCreate(false)
      showToast(result.existing ? 'พบรอบของฝ่ายนี้แล้ว จึงเปิดข้อมูลฉบับล่าสุดให้' : 'สร้างรอบเงินเดือนของฝ่ายเรียบร้อยแล้ว', 'success')
      setPage('dept-table')
    } catch (createError) {
      showToast(createError instanceof Error ? createError.message : 'สร้างรอบเงินเดือนไม่สำเร็จ', 'error')
    } finally {
      setCreating(false)
    }
  }

  const confirmDeletePeriod = async () => {
    if (!periodToDelete?.databaseId || deletingPeriod) return
    setDeletingPeriod(true)
    try {
      await deletePayrollPeriod(periodToDelete.databaseId)
      await reloadPayroll()
      showToast(`ลบรอบเงินเดือน ${periodLabel(periodToDelete)} เรียบร้อยแล้ว`, 'success')
      setPeriodToDelete(null)
      setEditingPeriods(false)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'ลบรอบเงินเดือนไม่สำเร็จ', 'error')
    } finally {
      setDeletingPeriod(false)
    }
  }

  return (
    <div className="anim">
      <PageHeader
        title="รอบเงินเดือน"
        subtitle="จัดการและติดตามรอบเงินเดือนทั้งหมด"
        actions={role === 'hr' || role === 'director' || role === 'admin' ? <div className="flex gap-2"><button className="btn btn-secondary" onClick={() => setEditingPeriods(value => !value)}>{editingPeriods ? 'ปิดการแก้ไข' : '✏️ แก้ไขรอบเดือน'}</button>{role !== 'director' && <button className="btn btn-primary" onClick={() => setShowCreate(true)}>+ สร้างรอบเงินเดือน</button>}</div> : undefined}
      />
      <div className="flex flex-col gap-4">
        {error ? (
          <div className="card" style={{ padding: 28, textAlign: 'center' }}>
            <div style={{ fontSize: 28, marginBottom: 8 }}>⚠️</div>
            <div style={{ fontWeight: 700 }}>ไม่สามารถโหลดรอบเงินเดือนได้</div>
            <div style={{ marginTop: 6, color: 'var(--text-secondary)', fontSize: 13 }}>{error}</div>
            <button className="btn btn-secondary" style={{ marginTop: 16 }} onClick={() => void reloadPayroll()}>↻ ลองโหลดใหม่</button>
          </div>
        ) : periods.length === 0 ? (
          <div className="card empty-state"><div className="empty-icon">📅</div><div>ยังไม่มีรอบเงินเดือน</div></div>
        ) : periods.map(p => {
          const t = periodTotals(p)
          const periodStatus = periodStatusOf(p.depts)
          return (
            <div key={p.id} className="card" style={{ padding: '20px 24px', cursor: 'pointer', transition: 'box-shadow 0.15s' }}
              onClick={() => {
                setActivePeriodId(p.id)
                setPage('period-detail')
              }}
              onMouseEnter={e => (e.currentTarget.style.boxShadow = 'var(--shadow-md)')}
              onMouseLeave={e => (e.currentTarget.style.boxShadow = 'var(--shadow-sm)')}>
              <div className="flex items-center justify-between gap-4">
                <div>
                  <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 17, color: '#1A1A1A' }}>{periodLabel(p)}</div>
                  <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 3 }}>
                    วันที่จ่าย {formatBuddhistDate(p.payDate)} · สร้างโดย {p.createdBy}
                  </div>
                </div>
                <div className="flex items-center gap-6">
                  <div style={{ textAlign: 'right' }}>
                    <div style={{ fontSize: 11, color: 'var(--text-muted)', marginBottom: 2 }}>ยอดรับสุทธิรวม</div>
                    <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 18, color: '#1A1A1A' }}>{thbInt(Math.round(t.net))} บาท</div>
                  </div>
                  <div className="flex gap-2 flex-wrap justify-end" style={{ maxWidth: 220 }}>
                    <span className={`badge badge-${periodStatus.type}`}>{periodStatus.label}</span>
                  </div>
                  {editingPeriods && (
                    <button type="button" className="btn btn-danger btn-xs" title="ลบรอบเงินเดือน" onClick={event => { event.stopPropagation(); setPeriodToDelete(p) }}>−</button>
                  )}
                  {!editingPeriods && <span style={{ color: '#CBD5E1', fontSize: 18 }}>›</span>}
                </div>
              </div>
            </div>
          )
        })}
      </div>

      {showCreate && (
        <Modal title="สร้างรอบเงินเดือน" onClose={() => setShowCreate(false)}>
          <div className="flex flex-col gap-4">
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 14 }}>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>เดือน <span style={{ color: 'red' }}>*</span></label>
                <AppSelect className="inp" value={createMonth} onChange={e => setCreateMonth(e.target.value)}>
                  {MONTH_TH.slice(1).map((m, i) => <option key={i+1} value={i+1}>{m}</option>)}
                </AppSelect>
              </div>
              <div>
                <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>ปี (พ.ศ.) <span style={{ color: 'red' }}>*</span></label>
                <input className="inp" type="number" min="2500" max="2700" value={createYear} onChange={e => setCreateYear(e.target.value)} />
              </div>
            </div>
            {(role === 'admin' || role === 'hr') && <FormField label="ฝ่ายที่ต้องการจัดทำ" required><AppSelect className="inp" value={createDepartmentId} onChange={event => setCreateDepartmentId(event.target.value)}><option value="" disabled>เลือกฝ่าย</option>{departments.filter(department => department.is_active).map(department => <option key={department.id} value={department.id}>{department.name}</option>)}</AppSelect></FormField>}
            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>วันที่จ่ายเงินเดือน (พ.ศ.) <span style={{ color: 'red' }}>*</span></label>
              <BuddhistDateInput value={createPayDate} onChange={setCreatePayDate} required />
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>หมายเหตุ</label>
              <textarea className="inp" rows={2} value={createNote} onChange={e => setCreateNote(e.target.value)} style={{ resize: 'none' }} />
            </div>
            <div className="flex gap-3 justify-end mt-2">
              <button className="btn btn-secondary" onClick={() => setShowCreate(false)} disabled={creating}>ยกเลิก</button>
            <button className="btn btn-primary" aria-busy={creating} onClick={() => void handleCreate()} disabled={!createPayDate || (role === 'admin' && !createDepartmentId) || creating}><BusyLabel busy={creating} label="กำลังเปิดข้อมูล…">สร้างหรือเปิดรอบเงินเดือน</BusyLabel></button>
            </div>
          </div>
        </Modal>
      )}
      {periodToDelete && <Modal title="ยืนยันการลบรอบเงินเดือน" onClose={() => !deletingPeriod && setPeriodToDelete(null)}><div className="flex flex-col gap-4"><div style={{ background: '#FFF1F2', border: '1px solid #FECDD3', borderRadius: 10, padding: '13px 15px', color: '#9F1239', fontSize: 13, lineHeight: 1.65 }}>การลบจะเอาข้อมูลของรอบ <strong>{periodLabel(periodToDelete)}</strong> รวมถึงตารางและรายการรับ–หักของทุกฝ่ายออกจากฐานข้อมูลอย่างถาวร<br /><br />ระบบอนุญาตเฉพาะรอบที่ทุกฝ่ายยังเป็น <strong>แบบร่าง</strong> เท่านั้น</div><div className="flex justify-end gap-3"><button className="btn btn-secondary" disabled={deletingPeriod} onClick={() => setPeriodToDelete(null)}>ยกเลิก</button><button className="btn btn-danger" aria-busy={deletingPeriod} disabled={deletingPeriod} onClick={() => void confirmDeletePeriod()}><BusyLabel busy={deletingPeriod} label="กำลังลบ…">ลบรอบเงินเดือน</BusyLabel></button></div></div></Modal>}
    </div>
  )
}

// ─── Period Detail ────────────────────────────────────────────────────────────

function PeriodDetail({ period, setPage, setActiveDeptId, role, canReview = false }: {
  period: PayrollPeriod; setPage: (p: Page) => void; setActiveDeptId: (id: string) => void; role: Role;
  canReview?: boolean
}) {
  const t = periodTotals(period)
  const [sort, setSort] = useState<{ key: string; direction: SortDirection }>({ key: 'department', direction: 'asc' })
  const toggleSort = (key: string) => setSort(current => ({ key, direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc' }))
  const sortedDepartments = useMemo(() => [...period.depts].sort((left, right) => {
    const leftTotals = deptTotals(left), rightTotals = deptTotals(right)
    const value = (dept: DeptPayroll, totals: ReturnType<typeof deptTotals>) => sort.key === 'department' ? dept.department : sort.key === 'count' ? totals.count : sort.key === 'gross' ? totals.totalGross : sort.key === 'deduct' ? totals.totalDeduct : sort.key === 'net' ? totals.totalNet : sort.key === 'status' ? statusLabel[dept.status] : dept.lastEditedAt ?? dept.updatedAt
    return compareTableValues(value(left, leftTotals), value(right, rightTotals)) * (sort.direction === 'asc' ? 1 : -1)
  }), [period.depts, sort])
  return (
    <div className="anim">
      <PageHeader
        title={`รอบเงินเดือน ${periodLabel(period)}`}
        subtitle={`วันที่จ่าย ${formatBuddhistDate(period.payDate)} · สร้างโดย ${period.createdBy}`}
        breadcrumb={<Crumb items={[{ label: 'รอบเงินเดือน', onClick: () => setPage('periods') }, { label: periodLabel(period) }]} />}
      />
      {/* Summary */}
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: 14, marginBottom: 20 }}>
        <KpiCard label="จำนวนพนักงาน" value={thbInt(t.emps)} unit="คน" icon="👥" accent="var(--purple-600)" tone="purple" />
        <KpiCard label="ยอดรายการรับรวม" value={thbInt(Math.round(t.gross))} unit="บาท" icon="💰" accent="#22C55E" tone="green" />
        <KpiCard label="ยอดรายการหักรวม" value={thbInt(Math.round(t.deduct))} unit="บาท" icon="🧾" accent="#F59E0B" tone="orange" />
        <KpiCard label="ยอดรับสุทธิรวม" value={thbInt(Math.round(t.net))} unit="บาท" icon="💵" accent="#3B82F6" tone="blue" />
      </div>
      {/* Dept list */}
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="flex items-center justify-between px-6 py-4" style={{ borderBottom: '1px solid rgba(0,0,0,0.07)' }}>
          <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 15 }}>รายการฝ่าย</div>
        </div>
        <table className="tbl">
          <thead>
            <tr>
              <SortableTh label="ฝ่าย" sortKey="department" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} />
              <SortableTh label="จำนวนพนักงาน" sortKey="count" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} align="center" />
              <SortableTh label="รายการรับรวม" sortKey="gross" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} align="right" />
              <SortableTh label="รายการหักรวม" sortKey="deduct" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} align="right" />
              <SortableTh label="ยอดรับสุทธิรวม" sortKey="net" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} align="right" />
              <SortableTh label="สถานะ" sortKey="status" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} />
              <SortableTh label="แก้ไขล่าสุด" sortKey="updated" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} />
              <th>ดำเนินการ</th>
            </tr>
          </thead>
          <tbody>
            {sortedDepartments.map(d => {
              const dt = deptTotals(d)
              return (
                <tr key={d.id}>
                  <td style={{ fontWeight: 600 }}>{d.department}</td>
                  <td style={{ textAlign: 'center' }}>{dt.count}</td>
                  <td className="num">{thb(dt.totalGross)}</td>
                  <td className="num">{thb(dt.totalDeduct)}</td>
                  <td className="num total">{thb(dt.totalNet)}</td>
                  <td><StatusBadge s={d.status} /></td>
                  <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{formatBuddhistDate(d.lastEditedAt ?? d.updatedAt)}</td>
                  <td>
                    <div className="flex items-center gap-1">
                      {(role === 'hr' || role === 'admin') && (d.status === 'draft' || d.status === 'rejected') && (
                        <button className="btn btn-primary btn-xs" onClick={() => { setActiveDeptId(d.id); setPage('dept-table') }}>
                          {d.status === 'rejected' ? 'แก้ไข' : 'เริ่มกรอก'}
                        </button>
                      )}
                      {(role === 'reviewer' || d.status === 'review_pending' || d.status === 'pending' || d.status === 'approved' || d.status === 'closed') && (
                        <button className="btn btn-secondary btn-xs" onClick={() => { setActiveDeptId(d.id); setPage(role !== 'hr' || (canReview && d.status === 'review_pending') ? 'director-detail' : 'dept-table') }}>ดู</button>
                      )}
                    </div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ─── CellInput (hoisted so React never remounts it) ──────────────────────────

interface CellInputProps {
  empId: string
  field: keyof PayrollRow
  value: number
  isReadonly: boolean
  resetVersion: number
  isChanged: boolean
  onFocus: (id: string) => void
  onCommit: (empId: string, field: keyof PayrollRow, val: number) => void
}

function CellInput({ empId, field, value, isReadonly, resetVersion, isChanged, onFocus, onCommit }: CellInputProps) {
  const [localVal, setLocalVal] = useState(String(value))
  const ref = useRef<HTMLInputElement>(null)

  useEffect(() => { setLocalVal(String(value)) }, [value, resetVersion])

  if (isReadonly) return <td className="num readonly">{thb(value)}</td>

  return (
    <td style={{ padding: '4px 8px', background: isChanged ? '#F1EAFF' : undefined, boxShadow: isChanged ? 'inset 0 0 0 2px #9B7AE8' : undefined }}>
      <input
        ref={ref}
        className="cell-inp"
        type="number"
        min={0}
        value={localVal}
        placeholder="0.00"
        onFocus={() => onFocus(empId)}
        onBlur={() => {
          const n = parseFloat(localVal) || 0
          if (n < 0) return
          if (n !== value) onCommit(empId, field, n)
        }}
        onChange={event => {
          const nextValue = event.target.value
          setLocalVal(nextValue)
          const parsed = Number(nextValue)
          if (nextValue !== '' && (!Number.isFinite(parsed) || parsed < 0)) setLocalVal(String(value))
        }}
        onKeyDown={e => e.key === 'Enter' && ref.current?.blur()}
      />
    </td>
  )
}

function CustomPayItemCell({ empId, code, category, value, isReadonly, resetVersion, isChanged, onFocus, onCommit }: {
  empId: string; code: string; category: 'EARNING' | 'DEDUCTION'; value: number; isReadonly: boolean;
  resetVersion: number; isChanged: boolean;
  onFocus: (id: string) => void; onCommit: (empId: string, category: 'EARNING' | 'DEDUCTION', code: string, value: number) => void;
}) {
  const [localValue, setLocalValue] = useState(String(value))
  const ref = useRef<HTMLInputElement>(null)
  useEffect(() => setLocalValue(String(value)), [value, resetVersion])
  if (isReadonly) return <td className="num readonly">{thb(value)}</td>
  return <td style={{ padding: '4px 8px', background: isChanged ? '#F1EAFF' : undefined, boxShadow: isChanged ? 'inset 0 0 0 2px #9B7AE8' : undefined }}><input ref={ref} className="cell-inp" type="number" min={0} value={localValue} placeholder="0.00"
    onFocus={() => onFocus(empId)}
    onChange={event => { const next = event.target.value; const amount = Number(next); setLocalValue(next === '' || (Number.isFinite(amount) && amount >= 0) ? next : String(value)) }}
    onBlur={() => { const next = Math.max(0, Number(localValue) || 0); if (next !== value) onCommit(empId, category, code, next) }}
    onKeyDown={event => event.key === 'Enter' && ref.current?.blur()} /></td>
}

// ─── Dept Payroll Table ───────────────────────────────────────────────────────

type PendingPayrollCellChange = {
  empId: string
  employeeId: number
  fieldCode: string
  label: string
  oldValue: number
  newValue: number
  field?: keyof PayrollRow
  category?: 'EARNING' | 'DEDUCTION'
}

type SalaryCalculationDraft = {
  empId: string
  method: 'FULL_MONTH' | 'DAILY'
  baseDays: number
  payableDays: number
  startDate: string
  endDate: string
  reason: string
}

const toIsoDate = (date: Date) => {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

const inclusiveCalendarDays = (startDate: string, endDate: string) => {
  if (!startDate || !endDate || startDate > endDate) return 0
  const [startYear, startMonth, startDay] = startDate.split('-').map(Number)
  const [endYear, endMonth, endDay] = endDate.split('-').map(Number)
  const start = Date.UTC(startYear, startMonth - 1, startDay)
  const end = Date.UTC(endYear, endMonth - 1, endDay)
  return Math.floor((end - start) / 86_400_000) + 1
}

function DeptPayrollTable({ period, dept, setPeriods, setPage, showToast, databaseEmployees, departments, positions, payItemTypes, setPayItemTypes, reloadPayroll, payrollReferenceReady, canApprovePayroll, currentUserId, currentUserName, canMergePayItemTypes = false }: {
  period: PayrollPeriod; dept: DeptPayroll; setPeriods: React.Dispatch<React.SetStateAction<PayrollPeriod[]>>;
  setPage: (p: Page) => void; showToast: (msg: string, t?: 'success' | 'error') => void;
  databaseEmployees: DatabaseEmployee[]; departments: Department[]; positions: Position[]; payItemTypes: PayItemType[];
  setPayItemTypes: React.Dispatch<React.SetStateAction<PayItemType[]>>; reloadPayroll: () => Promise<void>; payrollReferenceReady: boolean; canApprovePayroll: boolean; currentUserId: number | null; currentUserName: string; canMergePayItemTypes?: boolean;
}) {
  const [printPaperSize, setPrintPaperSize] = useState<'A4' | 'Legal'>('A4')
  // Combine the payroll snapshot with the live employee directory.  A staff member
  // added after this payroll period was first loaded must be available immediately.
  const allDepartmentEmployees = useMemo(() => {
    const byCode = new Map(deptEmps(dept).map(employee => [employee.id, employee]))
    databaseEmployees
      .filter(employee => employee.status === 'ACTIVE')
      .map(employee => databaseEmployeeToPayrollEmployee(employee, departments, positions))
      .filter(employee => employee.department === dept.department)
      .forEach(employee => {
        if (!byCode.has(employee.id)) byCode.set(employee.id, employee)
      })
    return Array.from(byCode.values())
  }, [databaseEmployees, departments, dept, positions])
  const [includedEmployeeIds, setIncludedEmployeeIds] = useState<string[]>(() => {
    const savedEmployeeIds = Object.keys(dept.rows)
    const excludedIds = new Set(dept.excludedEmployeeIds ?? [])
    // Active employees that were already present when this screen loaded are
    // part of the initial table, not an unsaved change.  This prevents a fresh
    // page reload from incorrectly showing “1 รายการ” before the user edits.
    const activeDirectoryIds = allDepartmentEmployees
      .filter(employee => employee.status === 'active' && !excludedIds.has(employee.id))
      .map(employee => employee.id)
    // An approved batch is a snapshot: later hires must not appear in it.
    if (dept.status === 'approved' || dept.status === 'closed') return dept.employeeOrder?.length ? dept.employeeOrder : savedEmployeeIds
    return Array.from(new Set([...(dept.employeeOrder ?? savedEmployeeIds), ...savedEmployeeIds, ...activeDirectoryIds]))
  })
  const [excludedEmployeeIds, setExcludedEmployeeIds] = useState<string[]>(() => dept.excludedEmployeeIds ?? [])
  const emps = useMemo(
    () => includedEmployeeIds.map(id => allDepartmentEmployees.find(employee => employee.id === id)).filter((employee): employee is Employee => Boolean(employee)),
    [allDepartmentEmployees, includedEmployeeIds]
  )
  const draggedEmployeeId = useRef<string | null>(null)
  const [rows, setRows] = useState<Record<string, PayrollRow>>(() => {
    const r: Record<string, PayrollRow> = {}
    emps.forEach(e => { r[e.id] = dept.rows[e.id] ?? makeDefaultRow(e) })
    return r
  })
  const initialIncludedEmployeeIds = useRef<string[]>(includedEmployeeIds)
  const initialRows = useRef<Record<string, PayrollRow>>(rows)
  const [dirty, setDirty] = useState(false)
  const [saving, setSaving] = useState(false)
  const [showDiscardModal, setShowDiscardModal] = useState(false)
  const [showSubmitModal, setShowSubmitModal] = useState(false)
  const [showLockedEditModal, setShowLockedEditModal] = useState(false)
  const [showRevisionModal, setShowRevisionModal] = useState(false)
  const [revisionType, setRevisionType] = useState('')
  const [revisionReason, setRevisionReason] = useState('')
  const [creatingRevision, setCreatingRevision] = useState(false)
  const [showAddItemModal, setShowAddItemModal] = useState(false)
  const [newItemName, setNewItemName] = useState('')
  const [newItemCategory, setNewItemCategory] = useState<PayItemType['category']>('EARNING')
  const [creatingItemType, setCreatingItemType] = useState(false)
  const [editingItemTypeId, setEditingItemTypeId] = useState<number | null>(null)
  const [editingItemTypeName, setEditingItemTypeName] = useState('')
  const [renamingItemTypeId, setRenamingItemTypeId] = useState<number | null>(null)
  const allActivePayItemCodes = useMemo(() => payItemTypes.filter(item => item.is_active).map(item => item.code), [payItemTypes])
  const [selectedPayItemCodes, setSelectedPayItemCodes] = useState<string[]>(() => dept.visiblePayItemCodes ?? [...STANDARD_PAY_ITEM_CODES])
  const [draftPayItemCodes, setDraftPayItemCodes] = useState<string[]>(selectedPayItemCodes)
  const [savingColumns, setSavingColumns] = useState(false)
  const [mergeOpen, setMergeOpen] = useState(false)
  const [mergeSourceId, setMergeSourceId] = useState('')
  const [mergeTargetId, setMergeTargetId] = useState('')
  const [mergePreview, setMergePreview] = useState<MergePreview | null>(null)
  const [mergeBusy, setMergeBusy] = useState(false)
  const [hideColumnConfirm, setHideColumnConfirm] = useState<{ item: PayItemType; people: number; total: number } | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [historyBatches, setHistoryBatches] = useState<DeptPayroll[]>([])
  const [historicBatch, setHistoricBatch] = useState<DeptPayroll | null>(null)
  const [restoringHistoryId, setRestoringHistoryId] = useState<number | null>(null)
  const [submitting, setSubmitting] = useState(false)
  const [resetVersion, setResetVersion] = useState(0)
  const [editVersion, setEditVersion] = useState(dept.editVersion ?? 0)
  // Updated synchronously on save, so an in-flight check never compares the
  // server version with the version we had before our own save.
  const editVersionRef = useRef(editVersion)
  const [pendingCellChange, setPendingCellChange] = useState<PendingPayrollCellChange | null>(null)
  const [salaryCalculation, setSalaryCalculation] = useState<SalaryCalculationDraft | null>(null)
  const [changeReason, setChangeReason] = useState('')
  const [pendingNotes, setPendingNotes] = useState<PayrollChangeNote[]>([])
  const [savedNotes, setSavedNotes] = useState<PayrollChangeNote[]>([])
  const [changeLogLoaded, setChangeLogLoaded] = useState(false)
  const [noteOpen, setNoteOpen] = useState(false)
  const [changeLogLoading, setChangeLogLoading] = useState(false)
  const [latestVersionAvailable, setLatestVersionAvailable] = useState<number | null>(null)
  const [showLatestVersionModal, setShowLatestVersionModal] = useState(false)
  const loadedPropVersion = useRef(dept.editVersion ?? 0)
  const [focusRow, setFocusRow] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [search, setSearch] = useState('')
  const [inlineAddSearch, setInlineAddSearch] = useState('')
  const [inlineAddOpen, setInlineAddOpen] = useState(false)
  const [inlineAddPosition, setInlineAddPosition] = useState<FloatingDropdownPosition | null>(null)
  const inlineAddRef = useRef<HTMLDivElement>(null)
  const inlineDropdownRef = useRef<HTMLDivElement>(null)
  const employeeDatabaseIdByCode = useMemo(
    () => new Map([
      ...deptEmps(dept).filter(employee => employee.databaseId).map(employee => [employee.id, employee.databaseId!] as const),
      ...databaseEmployees.map(employee => [employee.employee_code, employee.id] as const),
    ]),
    [databaseEmployees, dept],
  )
  // A payroll table stays editable in every workflow state except after it has
  // been approved. This includes rejected batches so HR can correct and
  // resubmit them without creating another revision first.
  const isReadonly = dept.status === 'approved'
  const customIncomeTypes = payItemTypes.filter(item => item.is_active && selectedPayItemCodes.includes(item.code) && item.category === 'EARNING' && !STANDARD_PAY_ITEM_CODES.has(item.code))
  const customDeductionTypes = payItemTypes.filter(item => item.is_active && selectedPayItemCodes.includes(item.code) && item.category === 'DEDUCTION' && !STANDARD_PAY_ITEM_CODES.has(item.code))
  const showsPayItem = (code: string) => code !== 'KTB_BANK' && selectedPayItemCodes.includes(code)
  const visibleIncomeColumnCount = 1 + ['EXTRA_PAY', 'POS_ALLOW'].filter(showsPayItem).length + customIncomeTypes.length
  const visibleDeductionColumnCount = 1 + ['KTB_LOAN', 'TAX', 'SSF', 'FUNERAL_FUND', 'SAVINGS_BANK_LOAN'].filter(showsPayItem).length + customDeductionTypes.length
  const availableEmployees = allDepartmentEmployees.filter(employee => !includedEmployeeIds.includes(employee.id))
  const [payrollSort, setPayrollSort] = useState<{ key: string; direction: SortDirection }>({ key: 'manual', direction: 'asc' })
  const togglePayrollSort = (key: string) => setPayrollSort(current => ({ key, direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc' }))
  const visibleEmployees = [...filterEmployeeNames(emps, search, employee => employee.firstName, employee => employee.lastName)].sort((left, right) => {
    if (payrollSort.key === 'manual') return 0
    const value = (employee: Employee) => {
      const row = rows[employee.id] ?? makeDefaultRow(employee)
      if (payrollSort.key === 'name') return `${employee.title}${employee.firstName} ${employee.lastName}`
      if (payrollSort.key === 'position') return employee.position
      if (payrollSort.key === 'organization') return employee.organization
      if (payrollSort.key === 'employeeType') return employee.employeeType ?? ''
      if (payrollSort.key === 'salary') return payrollBaseSalary(employee, row)
      if (payrollSort.key === 'gross') return rowGross(employee, row)
      if (payrollSort.key === 'deduct') return rowDeduct(row)
      if (payrollSort.key === 'net') return rowNet(employee, row)
      const standardValues: Record<string, number> = { EXTRA_PAY: row.extra, POS_ALLOW: row.posAllowance, KTB_LOAN: row.debtKTB, TAX: row.tax, SSF: row.social, FUNERAL_FUND: row.funeral, SAVINGS_BANK_LOAN: row.gsb }
      if (payrollSort.key in standardValues) return standardValues[payrollSort.key]
      return row.customIncome?.[payrollSort.key] ?? row.customDeduction?.[payrollSort.key] ?? 0
    }
    return compareTableValues(value(left), value(right)) * (payrollSort.direction === 'asc' ? 1 : -1)
  })
  const moveEmployeeBefore = (targetId: string) => {
    const sourceId = draggedEmployeeId.current
    draggedEmployeeId.current = null
    if (!sourceId || sourceId === targetId) return
    setIncludedEmployeeIds(previous => {
      const reordered = previous.filter(id => id !== sourceId)
      const targetIndex = reordered.indexOf(targetId)
      if (targetIndex < 0) return previous
      reordered.splice(targetIndex, 0, sourceId)
      return reordered
    })
    setPayrollSort({ key: 'manual', direction: 'asc' })
  }
  const inlineCandidates = useMemo(() => {
    const keyword = inlineAddSearch.trim().toLowerCase()
    if (!keyword) return []
    return filterEmployeeNames(availableEmployees, keyword, employee => employee.firstName, employee => employee.lastName).slice(0, 8)
  }, [availableEmployees, inlineAddSearch])
  const loadChangeLog = useCallback(async (silent = false) => {
    if (!dept.databaseId) return
    if (!silent) {
      setChangeLogLoading(true)
      setChangeLogLoaded(false)
    }
    try {
      const result = await getPayrollChangeNotes(dept.databaseId)
      setSavedNotes(result.notes)
      setChangeLogLoaded(true)
      setLatestVersionAvailable(result.current_version > editVersionRef.current ? result.current_version : null)
    } catch (error) {
      if (!silent) showToast(error instanceof Error ? error.message : 'โหลดประวัติการแก้ไขไม่สำเร็จ', 'error')
    } finally {
      if (!silent) setChangeLogLoading(false)
    }
  }, [dept.databaseId, editVersion, showToast])

  useEffect(() => {
    const incomingVersion = dept.editVersion ?? 0
    if (loadedPropVersion.current === incomingVersion) return
    loadedPropVersion.current = incomingVersion
    const excludedIds = new Set(dept.excludedEmployeeIds ?? [])
    const isSnapshot = dept.status === 'approved' || dept.status === 'closed'
    const savedIds = Array.from(new Set([
      ...Object.keys(dept.rows),
      ...(isSnapshot ? [] : allDepartmentEmployees
        .filter(employee => employee.status === 'active' && !excludedIds.has(employee.id))
        .map(employee => employee.id)),
    ]))
    const freshRows = Object.fromEntries(savedIds.map(id => {
      const employee = allDepartmentEmployees.find(item => item.id === id)
      return [id, dept.rows[id] ?? (employee ? makeDefaultRow(employee) : initialRows.current[id])]
    }).filter(([, row]) => Boolean(row))) as Record<string, PayrollRow>
    editVersionRef.current = incomingVersion
    setEditVersion(incomingVersion)
    setIncludedEmployeeIds(savedIds)
    setExcludedEmployeeIds(dept.excludedEmployeeIds ?? [])
    setRows(freshRows)
    initialIncludedEmployeeIds.current = savedIds
    initialRows.current = freshRows
    setPendingNotes([])
    setDirty(false)
    setEditing(false)
    setResetVersion(version => version + 1)
  }, [allDepartmentEmployees, dept.editVersion, dept.excludedEmployeeIds, dept.rows, dept.status])

  useEffect(() => {
    void loadChangeLog()
  }, [loadChangeLog, dept.editVersion])

  useEffect(() => {
    if (!dept.databaseId) return
    const timer = window.setInterval(() => {
      void getPayrollBatchVersion(dept.databaseId!).then(version => {
        setLatestVersionAvailable(version > editVersion ? version : null)
      }).catch(() => undefined)
    }, 20000)
    return () => window.clearInterval(timer)
  }, [dept.databaseId, editVersion])

  const updateInlineAddPosition = useCallback(() => {
    const rect = inlineAddRef.current?.getBoundingClientRect()
    if (!rect) return
    setInlineAddPosition({ top: rect.bottom + 4, left: rect.left, width: Math.max(rect.width, 290) })
  }, [])

  const openInlineDropdown = useCallback(() => {
    updateInlineAddPosition()
    setInlineAddOpen(true)
  }, [updateInlineAddPosition])

  useEffect(() => {
    const closeDropdown = (event: MouseEvent) => {
      const target = event.target as Node
      if (
        inlineAddRef.current && !inlineAddRef.current.contains(target) &&
        inlineDropdownRef.current && !inlineDropdownRef.current.contains(target)
      ) {
        setInlineAddOpen(false)
      }
    }
    document.addEventListener('mousedown', closeDropdown)
    return () => document.removeEventListener('mousedown', closeDropdown)
  }, [])

  useEffect(() => {
    if (!inlineAddOpen) return
    const update = () => updateInlineAddPosition()
    window.addEventListener('resize', update)
    document.addEventListener('scroll', update, true)
    return () => {
      window.removeEventListener('resize', update)
      document.removeEventListener('scroll', update, true)
    }
  }, [inlineAddOpen, updateInlineAddPosition])

  useEffect(() => {
    if (isReadonly) return
    const newlyAvailable = allDepartmentEmployees.filter(employee =>
      employee.status === 'active' && !includedEmployeeIds.includes(employee.id) && !excludedEmployeeIds.includes(employee.id)
    )
    if (newlyAvailable.length === 0) return
    setIncludedEmployeeIds(previous => Array.from(new Set([...previous, ...newlyAvailable.map(employee => employee.id)])))
    setRows(previous => ({
      ...previous,
      ...Object.fromEntries(newlyAvailable.map(employee => [employee.id, previous[employee.id] ?? makeDefaultRow(employee)])),
    }))
    setDirty(true)
  }, [allDepartmentEmployees, excludedEmployeeIds, includedEmployeeIds, isReadonly])

  const setCell = useCallback((empId: string, field: keyof PayrollRow, val: number) => {
    setRows(prev => ({ ...prev, [empId]: { ...prev[empId], [field]: val } }))
    setDirty(true)
  }, [])

  const setCustomCell = useCallback((empId: string, category: 'EARNING' | 'DEDUCTION', code: string, val: number) => {
    setRows(previous => {
      const row = previous[empId]
      const key = category === 'EARNING' ? 'customIncome' : 'customDeduction'
      return { ...previous, [empId]: { ...row, [key]: { ...row[key], [code]: val } } }
    })
    setDirty(true)
  }, [])

  const pendingCellKeys = useMemo(
    () => new Set(pendingNotes.map(note => `${note.employee_id}:${note.field_code}`)),
    [pendingNotes],
  )

  const fieldLabel = useCallback((fieldCode: string) => (
    PAYROLL_FIELD_LABELS[fieldCode]
      ?? payItemTypes.find(item => item.code === fieldCode)?.name
      ?? fieldCode
  ), [payItemTypes])

  function initialValueForChange(change: PendingPayrollCellChange): number {
    const original = initialRows.current[change.empId]
    if (!original) return 0
    if (change.field && change.field !== 'empId' && change.field !== 'customIncome' && change.field !== 'customDeduction') {
      return Number(original[change.field])
    }
    const values = change.category === 'EARNING' ? original.customIncome : original.customDeduction
    return values?.[change.fieldCode] ?? 0
  }

  function isFirstDecemberEntry(change: PendingPayrollCellChange): boolean {
    return period.year === 2026 && period.month === 12
      && changeLogLoaded && !changeLogLoading
      && change.oldValue === 0 && change.newValue > 0
      && initialValueForChange(change) === 0
      && !savedNotes.some(note => note.employee_id === change.employeeId && note.field_code === change.fieldCode)
      && !pendingNotes.some(note => note.employee_id === change.employeeId && note.field_code === change.fieldCode)
  }

  function applyConfirmedCellChange(change: PendingPayrollCellChange, reason: string): void {
    if (change.field) setCell(change.empId, change.field, change.newValue)
    else if (change.category) setCustomCell(change.empId, change.category, change.fieldCode, change.newValue)
    setPendingNotes(current => {
      const appended = [...current, {
        employee_id: change.employeeId,
        field_code: change.fieldCode,
        old_value: change.oldValue,
        new_value: change.newValue,
        reason,
      }]
      if (change.newValue === initialValueForChange(change)) {
        return appended.filter(note => !(note.employee_id === change.employeeId && note.field_code === change.fieldCode))
      }
      return appended
    })
    setResetVersion(version => version + 1)
  }

  const requestStandardCellChange = useCallback((empId: string, field: keyof PayrollRow, newValue: number) => {
    const employeeId = employeeDatabaseIdByCode.get(empId)
    const row = rows[empId]
    if (!employeeId || !row || field === 'empId' || field === 'customIncome' || field === 'customDeduction') {
      showToast('ไม่พบข้อมูลช่องที่ต้องการแก้ไข', 'error')
      setResetVersion(version => version + 1)
      return
    }
    const fieldCode = PAYROLL_FIELD_CODES[field]
    if (!fieldCode) {
      showToast('ช่องนี้ไม่ใช่รายการรับหรือรายการหัก', 'error')
      return
    }
    const change: PendingPayrollCellChange = {
      empId, employeeId, fieldCode, field, label: fieldLabel(fieldCode),
      oldValue: Number(row[field]), newValue,
    }
    if (isFirstDecemberEntry(change)) {
      applyConfirmedCellChange(change, 'กรอกข้อมูลครั้งแรกในรอบธันวาคม 2569')
      return
    }
    setPendingCellChange(change)
    setChangeReason('')
  }, [employeeDatabaseIdByCode, fieldLabel, rows, showToast, changeLogLoaded, changeLogLoading, savedNotes, pendingNotes, period.year, period.month])

  const periodStartDate = toIsoDate(new Date(period.year, period.month - 1, 1))
  const periodEndDate = toIsoDate(new Date(period.year, period.month, 0))
  const configuredPayDate = (period.payDate ?? '').slice(0, 10)
  const defaultCalculationEndDate = configuredPayDate >= periodStartDate && configuredPayDate <= periodEndDate
    ? configuredPayDate
    : periodEndDate

  const openSalaryCalculation = (employee: Employee) => {
    const row = rows[employee.id] ?? makeDefaultRow(employee)
    const startDate = row.salaryCalculationStartDate ?? ''
    const endDate = row.salaryCalculationEndDate ?? defaultCalculationEndDate
    setFocusRow(employee.id)
    setSalaryCalculation({
      empId: employee.id,
      method: row.salaryCalculationMethod === 'DAILY' ? 'DAILY' : 'FULL_MONTH',
      baseDays: row.salaryCalculationBaseDays ?? 30,
      payableDays: startDate ? inclusiveCalendarDays(startDate, endDate) : 0,
      startDate,
      endDate,
      reason: row.salaryCalculationReason ?? '',
    })
  }

  const confirmSalaryCalculation = () => {
    if (!salaryCalculation) return
    const employee = emps.find(item => item.id === salaryCalculation.empId)
    if (!employee) { showToast('ไม่พบข้อมูลพนักงาน', 'error'); return }
    if (salaryCalculation.method === 'DAILY') {
      if (salaryCalculation.baseDays < 1 || salaryCalculation.baseDays > 31) { showToast('จำนวนวันฐานคำนวณต้องอยู่ระหว่าง 1 ถึง 31 วัน', 'error'); return }
      if (salaryCalculation.payableDays < 1 || salaryCalculation.payableDays > salaryCalculation.baseDays) { showToast('จำนวนวันที่ได้รับค่าจ้างไม่ถูกต้อง', 'error'); return }
      if (!salaryCalculation.startDate || !salaryCalculation.endDate) { showToast('กรุณาระบุวันที่เริ่มและวันที่สิ้นสุด', 'error'); return }
      if (salaryCalculation.startDate < periodStartDate || salaryCalculation.endDate > periodEndDate) { showToast('วันที่คำนวณต้องอยู่ภายในรอบเงินเดือนนี้', 'error'); return }
      if (salaryCalculation.startDate > salaryCalculation.endDate) { showToast('วันที่เริ่มต้องไม่เกินวันที่สิ้นสุด', 'error'); return }
      if (!salaryCalculation.reason.trim()) { showToast('กรุณาระบุเหตุผลการจ่ายเงินเดือนไม่เต็มเดือน', 'error'); return }
    }
    const periodBaseSalary = salaryCalculation.method === 'DAILY'
      ? dailySalary(employee.baseSalary, salaryCalculation.baseDays, salaryCalculation.payableDays)
      : employee.baseSalary
    const employeeId = employeeDatabaseIdByCode.get(employee.id)
    const oldValue = payrollBaseSalary(employee, rows[employee.id])
    setRows(current => ({
      ...current,
      [employee.id]: {
        ...current[employee.id],
        periodBaseSalary,
        salaryCalculationMethod: salaryCalculation.method,
        salaryCalculationBaseDays: salaryCalculation.method === 'DAILY' ? salaryCalculation.baseDays : undefined,
        salaryPayableDays: salaryCalculation.method === 'DAILY' ? salaryCalculation.payableDays : undefined,
        salaryCalculationStartDate: salaryCalculation.method === 'DAILY' ? salaryCalculation.startDate : undefined,
        salaryCalculationEndDate: salaryCalculation.method === 'DAILY' ? salaryCalculation.endDate : undefined,
        salaryCalculationReason: salaryCalculation.method === 'DAILY' ? salaryCalculation.reason.trim() : undefined,
      },
    }))
    setDirty(true)
    if (employeeId && oldValue !== periodBaseSalary) {
      setPendingNotes(current => {
        const next = [...current, {
          employee_id: employeeId,
          field_code: 'BASE_SALARY',
          old_value: oldValue,
          new_value: periodBaseSalary,
          reason: salaryCalculation.method === 'DAILY' ? salaryCalculation.reason.trim() : 'กลับมาใช้เงินเดือนเต็มเดือน',
        }]
        const originalEmployee = emps.find(item => item.id === employee.id)
        const originalValue = originalEmployee && initialRows.current[employee.id]
          ? payrollBaseSalary(originalEmployee, initialRows.current[employee.id])
          : employee.baseSalary
        return periodBaseSalary === originalValue
          ? next.filter(note => !(note.employee_id === employeeId && note.field_code === 'BASE_SALARY'))
          : next
      })
    }
    setSalaryCalculation(null)
  }

  const requestCustomCellChange = useCallback((empId: string, category: 'EARNING' | 'DEDUCTION', code: string, newValue: number) => {
    const employeeId = employeeDatabaseIdByCode.get(empId)
    const row = rows[empId]
    if (!employeeId || !row) {
      showToast('ไม่พบข้อมูลช่องที่ต้องการแก้ไข', 'error')
      setResetVersion(version => version + 1)
      return
    }
    const values = category === 'EARNING' ? row.customIncome : row.customDeduction
    const change: PendingPayrollCellChange = {
      empId, employeeId, fieldCode: code, category, label: fieldLabel(code),
      oldValue: values?.[code] ?? 0, newValue,
    }
    if (isFirstDecemberEntry(change)) {
      applyConfirmedCellChange(change, 'กรอกข้อมูลครั้งแรกในรอบธันวาคม 2569')
      return
    }
    setPendingCellChange(change)
    setChangeReason('')
  }, [employeeDatabaseIdByCode, fieldLabel, rows, showToast, changeLogLoaded, changeLogLoading, savedNotes, pendingNotes, period.year, period.month])

  const confirmCellChange = () => {
    const change = pendingCellChange
    const reason = changeReason.trim()
    if (!change) return
    if (!reason) {
      showToast('กรุณาระบุเหตุผลการเปลี่ยนแปลง', 'error')
      return
    }
    applyConfirmedCellChange(change, reason)
    setPendingCellChange(null)
    setChangeReason('')
  }

  const cancelCellChange = () => {
    setPendingCellChange(null)
    setChangeReason('')
    setResetVersion(version => version + 1)
  }

  const addPayItemType = async () => {
    if (!newItemName.trim()) { showToast('กรุณาระบุชื่อรายการ', 'error'); return }
    setCreatingItemType(true)
    try {
      const created = await createPayItemType({ name: newItemName.trim(), category: newItemCategory })
      setPayItemTypes(current => current.some(item => item.code === created.code) ? current : [...current, created])
      setDraftPayItemCodes(current => current.includes(created.code) ? current : [...current, created.code])
      setRows(current => Object.fromEntries(Object.entries(current).map(([employeeId, row]) => [employeeId, {
        ...row,
        [created.category === 'EARNING' ? 'customIncome' : 'customDeduction']: {
          ...(created.category === 'EARNING' ? row.customIncome : row.customDeduction),
          [created.code]: 0,
        },
      }])))
      setNewItemName('')
      showToast('เพิ่มรายการแล้วและเลือกไว้ในตาราง', 'success')
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'เพิ่มประเภทรายการเงินเดือนไม่สำเร็จ', 'error')
    } finally {
      setCreatingItemType(false)
    }
  }

  const mergeSource = payItemTypes.find(item => String(item.id) === mergeSourceId)
  const mergeTargetChoices = payItemTypes.filter(item => item.is_active && mergeSource && item.category === mergeSource.category && item.id !== mergeSource.id)

  const showMergePreview = async () => {
    if (!mergeSourceId || !mergeTargetId) return
    setMergeBusy(true)
    try { setMergePreview(await previewMergePayItemTypes(Number(mergeSourceId), Number(mergeTargetId))) }
    catch (error) { showToast(error instanceof Error ? error.message : 'ดูตัวอย่างไม่สำเร็จ', 'error') }
    finally { setMergeBusy(false) }
  }

  const confirmMerge = async () => {
    if (!mergePreview) return
    setMergeBusy(true)
    try {
      await mergePayItemTypes(mergePreview.source.id, mergePreview.target.id)
      showToast('รวมรายการแล้ว กำลังโหลดข้อมูลใหม่', 'success')
      window.setTimeout(() => window.location.reload(), 900)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'รวมรายการไม่สำเร็จ', 'error')
      setMergeBusy(false)
    }
  }

  const requestHideColumn = (item: PayItemType) => {
    const amounts = Object.values(rows).map(row => payItemAmountOf(row, item.code)).filter(value => value !== 0)
    if (amounts.length === 0) { setDraftPayItemCodes(current => current.filter(code => code !== item.code)); return }
    setHideColumnConfirm({ item, people: amounts.length, total: amounts.reduce((sum, value) => sum + value, 0) })
  }

  const confirmHideColumn = () => {
    if (!hideColumnConfirm) return
    const code = hideColumnConfirm.item.code
    setDraftPayItemCodes(current => current.filter(existing => existing !== code))
    setHideColumnConfirm(null)
  }

  const finishEditingPayItemColumns = async () => {
    if (!dept.databaseId) { showToast('ไม่พบข้อมูลรอบเงินเดือน', 'error'); return }
    setSavingColumns(true)
    try {
      const savedCodes = await savePayrollBatchColumns(dept.databaseId, draftPayItemCodes)
      setSelectedPayItemCodes(savedCodes)
      setPeriods(current => current.map(savedPeriod => savedPeriod.id !== period.id ? savedPeriod : {
        ...savedPeriod,
        depts: savedPeriod.depts.map(savedDept => savedDept.id === dept.id
          ? { ...savedDept, visiblePayItemCodes: savedCodes }
          : savedDept),
      }))
      setShowAddItemModal(false)
      showToast(`บันทึกคอลัมน์ที่ใช้ในตาราง ${savedCodes.length} รายการแล้ว`, 'success')
    } catch (error) {
      setDraftPayItemCodes(selectedPayItemCodes)
      showToast(error instanceof Error ? error.message : 'บันทึกคอลัมน์ไม่สำเร็จ', 'error')
    } finally {
      setSavingColumns(false)
    }
  }

  const savePayItemTypeName = async (item: PayItemType) => {
    const name = editingItemTypeName.trim()
    if (!name) { showToast('กรุณาระบุชื่อรายการ', 'error'); return }
    if (name === item.name) { setEditingItemTypeId(null); return }
    setRenamingItemTypeId(item.id)
    try {
      const updated = await renamePayItemType(item.id, name)
      setPayItemTypes(current => current.map(currentItem => currentItem.id === updated.id ? updated : currentItem))
      setEditingItemTypeId(null)
      setEditingItemTypeName('')
      showToast('แก้ไขชื่อประเภทรายการแล้ว', 'success')
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'แก้ชื่อประเภทรายการไม่สำเร็จ', 'error')
    } finally {
      setRenamingItemTypeId(null)
    }
  }

  const openHistory = async () => {
    if (!dept.databaseId) {
      showToast('ไม่พบข้อมูลรอบเงินเดือน', 'error')
      return
    }
    setHistoryOpen(true)
    setHistoryError('')
    setHistoryLoading(true)
    try {
      const records = await getPayrollBatchHistory(dept.databaseId)
      setHistoryBatches(records.map(record => mapPayrollHistoryBatch(record, period)))
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : 'ไม่สามารถโหลดประวัติฉบับเงินเดือนได้')
    } finally {
      setHistoryLoading(false)
    }
  }

  const restoreHistoricVersion = async (source: DeptPayroll) => {
    if (!dept.databaseId || !source.databaseId) {
      showToast('ไม่พบข้อมูลฉบับที่ต้องการกู้คืน', 'error')
      return
    }
    setRestoringHistoryId(source.databaseId)
    try {
      await restorePayrollBatchVersion(dept.databaseId, source.databaseId)
      setHistoricBatch(null)
      setHistoryOpen(false)
      showToast('กู้คืนฉบับที่เลือกเป็นฉบับร่างใหม่แล้ว', 'success')
      await reloadPayroll()
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'กู้คืนฉบับเงินเดือนไม่สำเร็จ', 'error')
    } finally {
      setRestoringHistoryId(null)
    }
  }

  const pendingChangeCount = useMemo(() => {
    const originalIds = new Set(initialIncludedEmployeeIds.current)
    const currentIds = new Set(includedEmployeeIds)
    const added = includedEmployeeIds.filter(id => !originalIds.has(id)).length
    const removed = initialIncludedEmployeeIds.current.filter(id => !currentIds.has(id)).length
    const editableFields: Array<keyof PayrollRow> = ['periodBaseSalary', 'extra', 'posAllowance', 'debtKTB', 'tax', 'social', 'funeral', 'ktb', 'gsb']
    const editedCells = includedEmployeeIds.reduce((count, id) => {
      if (!originalIds.has(id)) return count
      const original = initialRows.current[id]
      const current = rows[id]
      if (!original || !current) return count
      const customChanges = [...new Set([...Object.keys(original.customIncome ?? {}), ...Object.keys(current.customIncome ?? {}), ...Object.keys(original.customDeduction ?? {}), ...Object.keys(current.customDeduction ?? {})])]
        .filter(code => (original.customIncome?.[code] ?? original.customDeduction?.[code] ?? 0) !== (current.customIncome?.[code] ?? current.customDeduction?.[code] ?? 0)).length
      const calculationFields: Array<keyof PayrollRow> = ['salaryCalculationMethod', 'salaryCalculationBaseDays', 'salaryPayableDays', 'salaryCalculationStartDate', 'salaryCalculationEndDate', 'salaryCalculationReason']
      const calculationChanged = calculationFields.some(field => original[field] !== current[field])
      return count + editableFields.filter(field => original[field] !== current[field]).length + (calculationChanged ? 1 : 0) + customChanges
    }, 0)
    const reordered = includedEmployeeIds.join('|') !== initialIncludedEmployeeIds.current.join('|') ? 1 : 0
    return added + removed + editedCells + reordered
  }, [includedEmployeeIds, rows])
  const hasPendingChanges = pendingChangeCount > 0

  const persistRows = async () => {
    if (!payrollReferenceReady) throw new Error('ข้อมูลประเภทรายการรับ/หักยังโหลดไม่ครบ กรุณารีเฟรชก่อนบันทึก')
    if (!dept.databaseId) throw new Error('ไม่พบรหัสรายการฝ่ายในฐานข้อมูล')
    const payload = includedEmployeeIds.map(employeeCode => {
      const row = rows[employeeCode]
      const employeeId = employeeDatabaseIdByCode.get(employeeCode)
      if (!employeeId || !row) throw new Error('ไม่พบข้อมูลพนักงาน')
      return {
        employee_id: employeeId,
        base_salary: payrollBaseSalary(allDepartmentEmployees.find(employee => employee.id === employeeCode)!, row),
        calculation_method: row.salaryCalculationMethod ?? 'FULL_MONTH',
        calculation_base_days: row.salaryCalculationBaseDays ?? null,
        payable_days: row.salaryPayableDays ?? null,
        calculation_start_date: row.salaryCalculationStartDate ?? null,
        calculation_end_date: row.salaryCalculationEndDate ?? null,
        calculation_reason: row.salaryCalculationReason ?? null,
        lines: {
        EXTRA_PAY: row.extra, POS_ALLOW: row.posAllowance, KTB_LOAN: row.debtKTB,
        TAX: row.tax, SSF: row.social, FUNERAL_FUND: row.funeral,
        SAVINGS_BANK_LOAN: row.gsb,
        ...row.customIncome, ...row.customDeduction,
        },
      }
    })
    const result = await savePayrollBatchItems(dept.databaseId, payload, pendingNotes, editVersion)
    editVersionRef.current = result.edit_version
    setEditVersion(result.edit_version)
    return result.edit_version
  }

  const closeEditor = () => {
    setEditing(false)
    setInlineAddOpen(false)
    setInlineAddSearch('')
    setFocusRow(null)
  }

  const discardUnsavedChanges = () => {
    // Restore the exact last-saved snapshot.  Local table actions must never
    // survive merely because the editor was closed without saving.
    const savedIds = [...initialIncludedEmployeeIds.current]
    setIncludedEmployeeIds(savedIds)
    setRows(Object.fromEntries(
      savedIds
        .filter(id => initialRows.current[id])
        .map(id => [id, { ...initialRows.current[id] }])
    ))
    setExcludedEmployeeIds(dept.excludedEmployeeIds ?? [])
    setPendingNotes([])
    setResetVersion(version => version + 1)
    setDirty(false)
    setShowDiscardModal(false)
    closeEditor()
  }

  const requestCloseEditor = () => {
    if (hasPendingChanges) {
      setShowDiscardModal(true)
      return
    }
    closeEditor()
  }

  const save = async (): Promise<boolean> => {
    if (saving) return false
    setSaving(true)
    try {
      await persistRows()
      initialIncludedEmployeeIds.current = [...includedEmployeeIds]
      initialRows.current = Object.fromEntries(includedEmployeeIds.map(id => [id, { ...rows[id] }]))
      setPendingNotes([])
      setDirty(false)
      closeEditor()
      showToast('บันทึกข้อมูลแบบร่างเรียบร้อยแล้ว', 'success')
      // The table is already in its confirmed local state.  Refresh the rest of
      // the page in the background so saving is not delayed by several read APIs.
      void reloadPayroll().catch(() => undefined)
      void loadChangeLog()
      return true
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'บันทึกข้อมูลไม่สำเร็จ', 'error')
      if (error instanceof Error && error.message.includes('ผู้ใช้อื่น')) {
        closeEditor()
        setPendingNotes([])
        void reloadPayroll()
      }
      return false
    } finally {
      setSaving(false)
    }
  }

  useEffect(() => {
    const handleSystemUpdate = (event: Event) => {
      if (!dirty && pendingNotes.length === 0) return
      const detail = (event as CustomEvent<SystemUpdateEventDetail>).detail
      detail?.register(save())
    }
    window.addEventListener(SYSTEM_UPDATE_EVENT, handleSystemUpdate)
    return () => window.removeEventListener(SYSTEM_UPDATE_EVENT, handleSystemUpdate)
  }, [dirty, pendingNotes.length, save])

  const saveAndCloseEditor = async () => {
    const saved = await save()
    if (saved) setShowDiscardModal(false)
  }
  const createRevision = async () => {
    if (!revisionType) {
      showToast('กรุณาเลือกประเภทการแก้ไข', 'error')
      return
    }
    if (revisionReason.trim().length < 5) {
      showToast('กรุณาระบุเหตุผลการแก้ไขอย่างน้อย 5 ตัวอักษร', 'error')
      return
    }
    if (!dept.databaseId) {
      showToast('ไม่พบรหัสรายการฝ่ายในฐานข้อมูล', 'error')
      return
    }
    try { setCreatingRevision(true); await createPayrollRevision(dept.databaseId, revisionType, revisionReason.trim()); showToast('สร้างฉบับแก้ไขเพิ่มเติมแล้ว กรุณาแก้ไขและส่งอนุมัติใหม่', 'success'); setShowRevisionModal(false); await reloadPayroll() }
    catch (error) { showToast(error instanceof Error ? error.message : 'สร้างฉบับแก้ไขไม่สำเร็จ', 'error') }
    finally { setCreatingRevision(false) }
  }

  const addEmployeeToTable = (employee: Employee) => {
    const employeeId = employeeDatabaseIdByCode.get(employee.id)
    setRows(previous => ({ ...previous, [employee.id]: previous[employee.id] ?? initialRows.current[employee.id] ?? makeDefaultRow(employee) }))
    setIncludedEmployeeIds(previous => [...previous, employee.id])
    setExcludedEmployeeIds(previous => previous.filter(employeeId => employeeId !== employee.id))
    if (employeeId) {
      setPendingNotes(current => {
        const withoutRemoval = current.filter(note => !(note.employee_id === employeeId && note.field_code === '__EMPLOYEE_REMOVED__'))
        if (initialIncludedEmployeeIds.current.includes(employee.id)) return withoutRemoval
        if (withoutRemoval.some(note => note.employee_id === employeeId && note.field_code === '__EMPLOYEE_ADDED__')) return withoutRemoval
        return [...withoutRemoval, {
          employee_id: employeeId,
          field_code: '__EMPLOYEE_ADDED__',
          old_value: 0,
          new_value: 1,
          reason: 'เพิ่มพนักงานเข้าตารางเงินเดือน',
        }]
      })
    }
    setDirty(true)
    setEditing(true)
    setInlineAddSearch('')
    setInlineAddOpen(false)
    showToast(`เพิ่ม ${employee.firstName} ${employee.lastName} เข้าตารางแล้ว`, 'success')
  }

  const removeEmployeeFromTable = (employee: Employee) => {
    const employeeId = employeeDatabaseIdByCode.get(employee.id)
    setIncludedEmployeeIds(previous => previous.filter(employeeId => employeeId !== employee.id))
    setExcludedEmployeeIds(previous => Array.from(new Set([...previous, employee.id])))
    setRows(previous => {
      const next = { ...previous }
      delete next[employee.id]
      return next
    })
    if (employeeId) {
      setPendingNotes(current => {
        const withoutAddition = current.filter(note => !(note.employee_id === employeeId && note.field_code === '__EMPLOYEE_ADDED__'))
        if (!initialIncludedEmployeeIds.current.includes(employee.id)) return withoutAddition
        if (withoutAddition.some(note => note.employee_id === employeeId && note.field_code === '__EMPLOYEE_REMOVED__')) return withoutAddition
        return [...withoutAddition, {
          employee_id: employeeId,
          field_code: '__EMPLOYEE_REMOVED__',
          old_value: 1,
          new_value: 0,
          reason: 'นำพนักงานออกจากรอบเงินเดือนนี้',
        }]
      })
    }
    setDirty(true)
    showToast(`นำ ${employee.firstName} ${employee.lastName} ออกจากตารางแล้ว`, 'success')
  }

  const submitForApproval = async () => {
    if (submitting) return
    setSubmitting(true)
    try {
      if (!dept.databaseId) throw new Error('ไม่พบรหัสรายการฝ่ายในฐานข้อมูล')
      const submittedVersion = await persistRows()
      await payrollBatchAction(dept.databaseId, 'submit', submittedVersion)
      setPeriods(current => current.map(savedPeriod => savedPeriod.id !== period.id ? savedPeriod : {
        ...savedPeriod,
        depts: savedPeriod.depts.map(savedDept => savedDept.id === dept.id ? { ...savedDept, status: 'review_pending', submittedById: currentUserId ?? undefined, submittedBy: currentUserName, submittedAt: new Date().toISOString() } : savedDept),
      }))
      setDirty(false)
      setShowSubmitModal(false)
      showToast('บันทึกและส่งให้ผู้ตรวจสอบแล้ว', 'success')
      setPage('dept-table')
      void reloadPayroll().catch(() => undefined)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'ส่งอนุมัติไม่สำเร็จ', 'error')
    } finally {
      setSubmitting(false)
    }
  }

  const totals = useMemo(() => {
    let base = 0, extra = 0, pos = 0, gross = 0, debtKTB = 0, tax = 0, social = 0, funeral = 0, ktb = 0, gsb = 0, deduct = 0, net = 0
    emps.forEach(e => {
      const r = rows[e.id]
      base += payrollBaseSalary(e, r)
      extra += r.extra; pos += r.posAllowance; gross += rowGross(e, r)
      debtKTB += r.debtKTB; tax += r.tax; social += r.social; funeral += r.funeral; ktb += r.ktb; gsb += r.gsb
      deduct += rowDeduct(r); net += rowNet(e, r)
    })
    return { base, extra, pos, gross, debtKTB, tax, social, funeral, ktb, gsb, deduct, net }
  }, [rows, emps])

  const salaryCalculationEmployee = salaryCalculation
    ? emps.find(employee => employee.id === salaryCalculation.empId)
    : undefined
  const salaryCalculationAmount = salaryCalculation && salaryCalculationEmployee
    ? salaryCalculation.method === 'DAILY'
      ? dailySalary(salaryCalculationEmployee.baseSalary, Math.max(1, salaryCalculation.baseDays), salaryCalculation.payableDays)
      : salaryCalculationEmployee.baseSalary
    : 0

  const handleFocus = useCallback((id: string) => setFocusRow(id), [])
  const handleCommit = useCallback((id: string, field: keyof PayrollRow, val: number) => {
    requestStandardCellChange(id, field, val)
  }, [requestStandardCellChange])

  const exportExcel = () => {
    const entries = emps.map(employee => ({ employee: { ...employee, baseSalary: payrollBaseSalary(employee, rows[employee.id]) }, row: rows[employee.id] }))
    const visiblePayItemTypes = payItemTypes.filter(item => item.is_active && selectedPayItemCodes.includes(item.code))
    return exportPayrollWorkbookWithCustomItems({ period, department: dept.department, entries, payItemTypes: visiblePayItemTypes })
  }

  const legacyExportExcel = () => {
    const numberCell = (value: number, style = 'Number') => `<Cell ss:StyleID="${style}"><Data ss:Type="Number">${value}</Data></Cell>`
    const textCell = (value: unknown, style = 'Text') => `<Cell ss:StyleID="${style}"><Data ss:Type="String">${escapeMarkup(value)}</Data></Cell>`
    const totalValues = [totals.base, totals.extra, totals.pos, totals.gross, totals.debtKTB, totals.tax, totals.social, totals.funeral, totals.gsb, totals.deduct, totals.net]
    const dataRows = emps.map((employee, index) => {
      const row = rows[employee.id]
      const gross = rowGross(employee, row)
      const deduct = rowDeduct(row)
      const net = rowNet(employee, row)
      return `<Row>${textCell(index + 1, 'Center')}${textCell(`${employee.title}${employee.firstName} ${employee.lastName}`)}${textCell(employee.position)}${numberCell(employee.baseSalary)}${numberCell(row.extra)}${numberCell(row.posAllowance)}${numberCell(gross)}${numberCell(row.debtKTB)}${numberCell(row.tax)}${numberCell(row.social)}${numberCell(row.funeral)}${numberCell(row.gsb)}${numberCell(deduct)}${numberCell(net)}</Row>`
    }).join('')
    const workbook = `<?xml version="1.0" encoding="UTF-8"?>
<?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Styles>
  <Style ss:ID="Default" ss:Name="Normal"><Font ss:FontName="Tahoma" ss:Size="10"/><Alignment ss:Vertical="Center"/></Style>
  <Style ss:ID="Title"><Font ss:FontName="Tahoma" ss:Size="16" ss:Bold="1"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="Subtitle"><Font ss:FontName="Tahoma" ss:Size="12" ss:Bold="1"/><Alignment ss:Horizontal="Center"/></Style>
  <Style ss:ID="Header"><Font ss:FontName="Tahoma" ss:Bold="1"/><Alignment ss:Horizontal="Center" ss:Vertical="Center" ss:WrapText="1"/><Interior ss:Color="#E8E8E8" ss:Pattern="Solid"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="Text"><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="Center"><Alignment ss:Horizontal="Center"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="Number"><NumberFormat ss:Format="#,##0.00"/><Alignment ss:Horizontal="Right"/><Borders><Border ss:Position="Bottom" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Left" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Right" ss:LineStyle="Continuous" ss:Weight="1"/><Border ss:Position="Top" ss:LineStyle="Continuous" ss:Weight="1"/></Borders></Style>
  <Style ss:ID="Total" ss:Parent="Number"><Font ss:Bold="1"/><Interior ss:Color="#F0F0F0" ss:Pattern="Solid"/></Style>
</Styles>
<Worksheet ss:Name="เงินเดือน ${escapeMarkup(MONTH_TH[period.month])}"><Table>
  <Row><Cell ss:MergeAcross="14" ss:StyleID="Title"><Data ss:Type="String">เทศบาลเมืองตาคลี</Data></Cell></Row>
  <Row><Cell ss:MergeAcross="14" ss:StyleID="Subtitle"><Data ss:Type="String">บัญชีรายละเอียดการจ่ายเงินเดือน ประจำเดือน${escapeMarkup(periodLabel(period))}</Data></Cell></Row>
  <Row><Cell ss:MergeAcross="14" ss:StyleID="Subtitle"><Data ss:Type="String">${escapeMarkup(dept.department)}</Data></Cell></Row>
  <Row></Row>
  <Row><Cell ss:MergeAcross="4" ss:StyleID="Header"><Data ss:Type="String">ข้อมูลพนักงาน</Data></Cell><Cell ss:MergeAcross="2" ss:StyleID="Header"><Data ss:Type="String">รายการรับ</Data></Cell><Cell ss:MergeAcross="5" ss:StyleID="Header"><Data ss:Type="String">รายการหัก</Data></Cell><Cell ss:StyleID="Header"><Data ss:Type="String">ยอดรับสุทธิ</Data></Cell></Row>
  <Row>${['ลำดับ','ชื่อ-นามสกุล','ตำแหน่ง','ฐานเงินเดือน','เงินเพิ่ม','เงินประจำตำแหน่ง','รวมรายการรับ','ชำระหนี้ KTB','ภาษีหัก ณ ที่จ่าย','ประกันสังคม','ฌาปนกิจ','ธนาคารออมสิน','รวมรายการหัก','ยอดรับสุทธิ'].map(value => textCell(value, 'Header')).join('')}</Row>
  ${dataRows}
  <Row><Cell ss:MergeAcross="3" ss:StyleID="Header"><Data ss:Type="String">รวมทั้งสิ้น</Data></Cell>${totalValues.map(value => numberCell(value, 'Total')).join('')}</Row>
</Table><WorksheetOptions xmlns="urn:schemas-microsoft-com:office:excel"><Selected/><FreezePanes/><FrozenNoSplit/><SplitHorizontal>6</SplitHorizontal><TopRowBottomPane>6</TopRowBottomPane><ActivePane>2</ActivePane><PageSetup><Layout x:Orientation="Landscape" xmlns:x="urn:schemas-microsoft-com:office:excel"/></PageSetup></WorksheetOptions></Worksheet>
</Workbook>`
    const blob = new Blob([workbook], { type: 'application/vnd.ms-excel;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const anchor = document.createElement('a')
    anchor.href = url
    const safeDepartmentName = dept.department.replace(/[\\/:*?"<>|]/g, '-')
    anchor.download = `ตารางรอบเดือน_${safeDepartmentName}_${MONTH_EN_SHORT[period.month]}.xls`
    anchor.click()
    URL.revokeObjectURL(url)
  }

  const printPayrollTable = () => {
    const entries = emps.map(employee => ({ employee: { ...employee, baseSalary: payrollBaseSalary(employee, rows[employee.id]) }, row: rows[employee.id] }))
    const visiblePayItemTypes = payItemTypes.filter(item => item.is_active && selectedPayItemCodes.includes(item.code))
    const printed = printPayrollWithCustomItems({ period, department: dept.department, entries, payItemTypes: visiblePayItemTypes, paperSize: printPaperSize })
    if (!printed) {
      showToast('เบราว์เซอร์บล็อกหน้าต่างพิมพ์ กรุณาอนุญาต Pop-up', 'error')
    }
  }

  const legacyPrintPayrollTable = () => {
    const printTotalValues = [totals.base, totals.extra, totals.pos, totals.gross, totals.debtKTB, totals.tax, totals.social, totals.funeral, totals.gsb, totals.deduct, totals.net]
    const printRows = emps.map((employee, index) => {
      const row = rows[employee.id]
      const values = [employee.baseSalary, row.extra, row.posAllowance, rowGross(employee, row), row.debtKTB, row.tax, row.social, row.funeral, row.gsb, rowDeduct(row), rowNet(employee, row)]
      return `<tr><td class="center">${index + 1}</td><td class="employee-name">${escapeMarkup(`${employee.title}${employee.firstName} ${employee.lastName}`)}</td><td>${escapeMarkup(employee.position)}</td>${values.map(value => `<td class="num">${thb(value)}</td>`).join('')}</tr>`
    }).join('')
    const printWindow = window.open('', '_blank', 'width=1200,height=800')
    if (!printWindow) {
      showToast('เบราว์เซอร์บล็อกหน้าต่างพิมพ์ กรุณาอนุญาต Pop-up', 'error')
      return
    }
    printWindow.opener = null
    printWindow.document.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>บัญชีรายละเอียดการจ่ายเงินเดือน</title><style>
      @page{size:297mm 210mm!important;margin:8mm 7mm!important}@media print{html,body{width:auto!important;height:auto!important;min-width:0!important;min-height:0!important;overflow:visible!important}body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}*{box-sizing:border-box}body{margin:0;color:#000;background:#fff;font-family:Thonburi,Tahoma,sans-serif;font-size:7.2pt}h1,h2,p{margin:0}h1{text-align:center;font-size:13pt;line-height:1.25}h2{text-align:center;font-size:11pt;line-height:1.25}.department{text-align:center;font-size:8.5pt;margin-top:2px}.meta{display:grid;grid-template-columns:repeat(3,1fr);margin:5mm 0 2mm}.meta div:nth-child(2){text-align:center}.meta div:last-child{text-align:right}table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:.45pt solid #000;padding:3px 2px;vertical-align:middle;overflow-wrap:anywhere}thead th{background:#ececec;text-align:center;font-weight:600;line-height:1.15;font-size:7pt}thead tr:last-child th:first-child{white-space:nowrap;overflow-wrap:normal;word-break:keep-all;font-size:6.6pt}tbody td,tfoot td{font-size:6.6pt;line-height:1.15;white-space:nowrap;overflow-wrap:normal;word-break:keep-all}td.num{text-align:right;font-variant-numeric:tabular-nums}td.center{text-align:center}tfoot td{background:#f3f3f3;font-weight:600;border-top:1pt solid #000;border-bottom:1pt solid #000}.signatures{display:grid;grid-template-columns:repeat(3,1fr);gap:16mm;margin-top:9mm;text-align:center;line-height:1.65}col.c1{width:3.4%}col.c2{width:4.8%}col.c3{width:11.5%}col.c4{width:7.6%}col.c5{width:7.3%}col.c6{width:6.4%}col.c7{width:7.4%}col.c8{width:7.4%}col.c9{width:6.4%}col.c10{width:6.4%}col.c11{width:6.4%}col.c12{width:6.4%}col.c13{width:6.4%}col.c14{width:6.4%}col.c15{width:7.4%}col.c16{width:7.7%}
    </style></head><body><h1>เทศบาลเมืองตาคลี</h1><h2>รายงานการปรับปรุงข้อมูลเงินเดือน</h2><p class="department">${escapeMarkup(dept.department)} · ประจำเดือน ${escapeMarkup(periodLabel(period))}</p><div class="meta"><div><b>วันที่จ่าย:</b> ${escapeMarkup(new Date(period.payDate).toLocaleDateString('th-TH', { dateStyle: 'long' }))}</div><div><b>จำนวนพนักงาน:</b> ${emps.length} คน</div><div><b>สถานะ:</b> ${escapeMarkup(statusLabel[dept.status])}</div></div><table><colgroup>${Array.from({ length: 16 }, (_, index) => `<col class="c${index + 1}">`).join('')}</colgroup><thead><tr><th colspan="5">ข้อมูลพนักงาน</th><th colspan="3">รายการรับ</th><th colspan="6">รายการหัก</th><th>ยอดรับสุทธิ</th></tr><tr>${PAYROLL_REPORT_COLUMNS.map(value => `<th>${value}</th>`).join('')}</tr></thead><tbody>${printRows}</tbody><tfoot><tr><td colspan="4">รวมทั้งสิ้น</td>${printTotalValues.map(value => `<td class="num">${thb(value)}</td>`).join('')}</tr></tfoot></table><div class="signatures"><div>ลงชื่อ ........................................................<br>(........................................................)<br>ผู้จัดทำ</div><div>ลงชื่อ ........................................................<br>(........................................................)<br>ผู้ตรวจสอบ</div><div>ลงชื่อ ........................................................<br>(........................................................)<br>ผู้อนุมัติ</div></div><script>window.addEventListener('load',()=>{window.print();window.addEventListener('afterprint',()=>window.close())})<\/script></body></html>`)
    printWindow.document.close()
  }

  if (historicBatch) {
    return <HistoricPayrollView period={period} dept={historicBatch} payItemTypes={payItemTypes} versions={historyBatches} currentBatchId={dept.databaseId} onSelectVersion={setHistoricBatch} onBack={() => setHistoricBatch(null)} onRestore={() => restoreHistoricVersion(historicBatch)} restoring={restoringHistoryId === historicBatch.databaseId} />
  }

  return (
    <div className="anim">
      <PageHeader
        title={dept.department}
        breadcrumb={<Crumb items={[
          { label: 'รอบเงินเดือน', onClick: () => setPage('periods') },
          { label: periodLabel(period), onClick: () => setPage('periods') },
          { label: dept.department },
        ]} />}
        actions={!isReadonly ? (
          <>
            {dept.status !== 'pending' && dept.status !== 'review_pending' ? <button className="btn btn-primary" aria-busy={saving} onClick={() => void save().then(saved => { if (saved) setShowSubmitModal(true) })} disabled={saving}><BusyLabel busy={saving} label="กำลังบันทึก…">บันทึกและส่งตรวจ</BusyLabel></button> : <StatusBadge s={dept.status} />}
          </>
        ) : <StatusBadge s={dept.status} />}
      />

      <PayrollApprovalSteps status={dept.status} reviewedBy={dept.reviewedBy} reviewedAt={dept.reviewedAt} />

      {/* Rejection notice */}
      {dept.status === 'rejected' && dept.rejectionReason && (
        <div style={{ background: 'var(--status-rejected-bg)', border: '1px solid var(--status-rejected-border)', borderRadius: 'var(--radius-sm)', padding: '12px 16px', marginBottom: 16, fontSize: 13, color: 'var(--status-rejected-text)' }}>
          <strong>เหตุผลที่ไม่อนุมัติ:</strong> {dept.rejectionReason}
        </div>
      )}
      {(dept.revisionNumber ?? 0) > 0 && (
        <div style={{ background: '#F6F3FF', border: '1px solid #D9CBFF', borderRadius: 'var(--radius-sm)', padding: '12px 16px', marginBottom: 16, fontSize: 13, color: '#4D3A78' }}>
          <strong>ฉบับแก้ไขเพิ่มเติม ครั้งที่ {dept.revisionNumber}</strong>
          {dept.revisionType ? <> · {dept.revisionType}</> : null}
          {dept.revisionReason ? <><br />เหตุผล: {dept.revisionReason}</> : null}
          {dept.revisionCreatedBy ? <> · สร้างโดย {dept.revisionCreatedBy}</> : null}
        </div>
      )}
      {latestVersionAvailable !== null && (
        <div style={{ background: '#FFF8E8', border: '1px solid #E9C96B', borderRadius: 'var(--radius-sm)', padding: '11px 14px', marginBottom: 16, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12, flexWrap: 'wrap' }}>
          <span><strong>มีผู้ใช้อื่นบันทึกฉบับใหม่แล้ว</strong> ข้อมูลที่เปิดอยู่อาจไม่ใช่ฉบับล่าสุด</span>
          <div className="flex gap-2">
            <button className="btn btn-secondary" onClick={() => setNoteOpen(true)}>📒 ดูรายการแก้ไข</button>
            <button className="btn btn-primary" onClick={() => setShowLatestVersionModal(true)}>ดูฉบับล่าสุด</button>
          </div>
        </div>
      )}

      <div className="card" style={{ padding: '12px 14px', marginBottom: 16 }}>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap" style={{ flex: 1 }}>
            <input className="inp" style={{ maxWidth: 300 }} value={search} onChange={event => setSearch(event.target.value)} placeholder="🔍 ค้นหาชื่อพนักงาน" />
            <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>{visibleEmployees.length} รายการ</span>
            {payrollSort.key !== 'manual' && <button type="button" className="btn btn-secondary btn-sm" onClick={() => setPayrollSort({ key: 'manual', direction: 'asc' })}>↺ เรียงตามลำดับที่กรอก</button>}
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button className="btn btn-secondary" aria-busy={historyLoading} disabled={historyLoading} onClick={() => void openHistory()}>
              <BusyLabel busy={historyLoading} label="กำลังโหลด…">🗂️ ดูประวัติฉบับก่อน</BusyLabel>
            </button>
            <label className="flex items-center gap-2" style={{ fontSize: 12.5 }}>กระดาษ
              <select className="inp" aria-label="ขนาดกระดาษสำหรับพิมพ์ตาราง" value={printPaperSize} onChange={event => setPrintPaperSize(event.target.value as 'A4' | 'Legal')} style={{ width: 100 }}>
                <option value="A4">A4</option><option value="Legal">Legal</option>
              </select>
            </label>
            <button className="btn btn-secondary" onClick={printPayrollTable}>🖨️ พิมพ์ตาราง</button>
            <button className="btn btn-secondary" onClick={exportExcel}>📥 ส่งออก Excel</button>
            <button className="btn btn-secondary" onClick={() => {
              if (dept.status === 'approved') {
                setRevisionType('')
                setRevisionReason('')
                setShowRevisionModal(true)
                return
              }
              if (isReadonly) {
                setShowLockedEditModal(true)
                return
              }
              if (editing) requestCloseEditor()
              else setEditing(true)
            }} title={isReadonly ? 'รอบนี้ถูกล็อก ไม่สามารถแก้ไขข้อมูลได้' : undefined} style={editing ? {
              color: '#A85B00',
              border: '2px solid #E4A11B',
              background: '#FFF8E8',
              boxShadow: '0 1px 4px rgba(168,91,0,.12)',
            } : undefined}>
              {dept.status === 'approved'
                ? '✏️ แก้ไขเพิ่มเติม'
                : editing
                ? `✏️ ปิดการแก้ไข${hasPendingChanges ? ` · ${pendingChangeCount} รายการแก้ไข` : ''}`
                : '✏️ แก้ไขข้อมูล'}
            </button>
            <button className="btn btn-primary" aria-busy={saving} onClick={() => void save()} disabled={isReadonly || !hasPendingChanges || saving} title={isReadonly ? 'รอบนี้ถูกล็อก ไม่สามารถบันทึกข้อมูลได้' : undefined}><BusyLabel busy={saving} label="กำลังบันทึก…">💾 บันทึก</BusyLabel></button>
          </div>
        </div>
      </div>

      {/* Compact period metadata */}
      <div className="payroll-period-meta">
        <span>📅 วันที่จ่าย {formatBuddhistDate(period.payDate)}</span>
        <span>👥 {emps.length} คน</span>
        <span>🕘 แก้ไขล่าสุดโดย {dept.lastEditedBy ?? dept.submittedBy ?? '–'} · {formatBuddhistDateTime(dept.lastEditedAt ?? dept.updatedAt)}</span>
        <button className="btn btn-ghost btn-sm" aria-busy={changeLogLoading} onClick={() => setNoteOpen(true)} title="ดูรายละเอียดการแก้ไข">
          <BusyLabel busy={changeLogLoading} label="กำลังโหลด…">📒 Note{pendingNotes.length ? ` · ${pendingNotes.length}` : ''}</BusyLabel>
        </button>
        <StatusBadge s={dept.status} />
      </div>

      {/* Table */}
      <div className="card" style={{ padding: 0, overflow: 'auto', maxHeight: 'calc(100vh - 320px)' }}>
        <table className="tbl payroll-detail-table" style={{ minWidth: 1200 }}>
          <thead>
            <tr>
              <th colSpan={6} className="th-group th-group-emp">ข้อมูลพนักงาน</th>
              <th colSpan={visibleIncomeColumnCount} className="th-group th-group-income">รายการรับ</th>
              <th colSpan={visibleDeductionColumnCount} className="th-group th-group-deduct">
                รายการหัก
                {!isReadonly && (
                  <button
                    type="button"
                    className="payroll-add-item-button"
                    onClick={() => {
                      setEditing(true)
                      setDraftPayItemCodes(selectedPayItemCodes)
                      setShowAddItemModal(true)
                    }}
                    title="เลือก เพิ่ม หรือนำประเภทรายการออกจากตาราง"
                  >
                    แก้ไขประเภทรายการรับ/หัก
                  </button>
                )}
              </th>
              <th colSpan={1} className="th-group th-group-net">ยอดรับสุทธิ</th>
              {editing && !isReadonly && <th rowSpan={2} className="th-group th-group-emp" style={{ minWidth: 88 }}>ดำเนินการ</th>}
            </tr>
            <tr>
              {/* Emp */}
              <th className="th-emp">ลำดับ</th>
              <SortableTh label="ชื่อ–นามสกุล" sortKey="name" activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} className="th-emp" />
              <SortableTh label="ตำแหน่ง" sortKey="position" activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} className="th-emp" />
              <SortableTh label="หน่วยงาน" sortKey="organization" activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} className="th-emp" />
              <SortableTh label="ประเภทพนักงาน" sortKey="employeeType" activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} className="th-emp" />
              <SortableTh label="เงินเดือน" sortKey="salary" activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} align="right" className="th-emp" />
              {/* Income */}
              {showsPayItem('EXTRA_PAY') && <SortableTh label="เงินเพิ่ม/ค่าตอบแทน" sortKey="EXTRA_PAY" activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} align="right" className="th-income" />}
              {showsPayItem('POS_ALLOW') && <SortableTh label="เงินประจำตำแหน่ง" sortKey="POS_ALLOW" activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} align="right" className="th-income" />}
              {customIncomeTypes.map(item => <SortableTh key={item.code} label={item.name} sortKey={item.code} activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} align="right" className="th-income" />)}
              <SortableTh label="รวมรายการรับ" sortKey="gross" activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} align="right" className="th-income" />
              {/* Deduct */}
              {showsPayItem('KTB_LOAN') && <SortableTh label="เพื่อชำระหนี้ธนาคารกรุงไทย" sortKey="KTB_LOAN" activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} align="right" className="th-deduct" />}
              {showsPayItem('TAX') && <SortableTh label="ภาษีหัก ณ ที่จ่าย" sortKey="TAX" activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} align="right" className="th-deduct" />}
              {showsPayItem('SSF') && <SortableTh label="ประกันสังคม" sortKey="SSF" activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} align="right" className="th-deduct" />}
              {showsPayItem('FUNERAL_FUND') && <SortableTh label="ฌาปนกิจ" sortKey="FUNERAL_FUND" activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} align="right" className="th-deduct" />}
              {showsPayItem('SAVINGS_BANK_LOAN') && <SortableTh label="ธนาคารออมสิน สาขาตาคลี" sortKey="SAVINGS_BANK_LOAN" activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} align="right" className="th-deduct" />}
              {customDeductionTypes.map(item => <SortableTh key={item.code} label={item.name} sortKey={item.code} activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} align="right" className="th-deduct" />)}
              <SortableTh label="รวมรายการหัก" sortKey="deduct" activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} align="right" className="th-deduct" />
              {/* Net */}
              <SortableTh label="ยอดรับสุทธิ" sortKey="net" activeKey={payrollSort.key} direction={payrollSort.direction} onSort={togglePayrollSort} align="right" className="th-net" />
            </tr>
          </thead>
          <tbody>
            {visibleEmployees.map((e, idx) => {
              const r = rows[e.id]
              const g = rowGross(e, r), d = rowDeduct(r), n = rowNet(e, r)
              const employeeDatabaseId = employeeDatabaseIdByCode.get(e.id)
              const isActive = focusRow === e.id
              return (
                <tr key={e.id} className={isActive ? 'editing' : ''} onDragOver={event => { if (draggedEmployeeId.current) event.preventDefault() }} onDrop={event => { event.preventDefault(); moveEmployeeBefore(e.id) }}>
                  <td className="readonly" style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>
                    {editing && !isReadonly && <span draggable onDragStart={event => { draggedEmployeeId.current = e.id; event.dataTransfer.effectAllowed = 'move' }} onDragEnd={() => { draggedEmployeeId.current = null }} title="กดค้างแล้วลากเพื่อย้ายแถว" aria-label={`ลากเพื่อย้ายแถวของ ${e.title}${e.firstName} ${e.lastName}`} style={{ cursor: 'grab', marginRight: 5, userSelect: 'none' }}>⠿</span>}{idx + 1}
                  </td>
                  <td style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>{e.title}{e.firstName} {e.lastName}</td>
                  <td className="readonly" style={{ fontSize: 12.5, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{e.position}</td>
                  <td className="readonly" style={{ fontSize: 12.5, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{e.organization}</td>
                  <td className="readonly" style={{ fontSize: 12.5, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{e.employeeType ?? '–'}</td>
                  <td className="num readonly" style={r.salaryCalculationMethod === 'DAILY' ? { background: '#F7F3FF' } : undefined}>
                    <div className="flex items-center justify-end gap-1" style={{ whiteSpace: 'nowrap' }}>
                      <span>{thb(payrollBaseSalary(e, r))}</span>
                      {editing && !isReadonly && (
                        <button
                          type="button"
                          className="btn btn-ghost btn-xs"
                          aria-label={`แก้ไขกรณีจ่ายไม่เต็มเดือนของ ${e.title}${e.firstName} ${e.lastName}`}
                          title="แก้ไขกรณีจ่ายไม่เต็มเดือน"
                          onClick={() => openSalaryCalculation(e)}
                          style={{ width: 26, height: 26, padding: 0, color: 'var(--purple-600)' }}
                        >✎</button>
                      )}
                    </div>
                    {r.salaryCalculationMethod === 'DAILY' && <div style={{ marginTop: 2, color: 'var(--purple-600)', fontSize: 10, fontWeight: 700 }}>จ่าย {r.salaryPayableDays}/{r.salaryCalculationBaseDays} วัน</div>}
                  </td>
                  {showsPayItem('EXTRA_PAY') && <CellInput empId={e.id} field="extra" value={r.extra} isReadonly={isReadonly || !editing} resetVersion={resetVersion} isChanged={!!employeeDatabaseId && pendingCellKeys.has(`${employeeDatabaseId}:EXTRA_PAY`)} onFocus={handleFocus} onCommit={handleCommit} />}
                  {showsPayItem('POS_ALLOW') && <CellInput empId={e.id} field="posAllowance" value={r.posAllowance} isReadonly={isReadonly || !editing} resetVersion={resetVersion} isChanged={!!employeeDatabaseId && pendingCellKeys.has(`${employeeDatabaseId}:POS_ALLOW`)} onFocus={handleFocus} onCommit={handleCommit} />}
                  {customIncomeTypes.map(item => <CustomPayItemCell key={item.code} empId={e.id} code={item.code} category="EARNING" value={r.customIncome?.[item.code] ?? 0} isReadonly={isReadonly || !editing} resetVersion={resetVersion} isChanged={!!employeeDatabaseId && pendingCellKeys.has(`${employeeDatabaseId}:${item.code}`)} onFocus={handleFocus} onCommit={requestCustomCellChange} />)}
                  <td className="num total" style={{ background: '#F0FDF4', color: '#15803D' }}>{thb(g)}</td>
                  {showsPayItem('KTB_LOAN') && <CellInput empId={e.id} field="debtKTB" value={r.debtKTB} isReadonly={isReadonly || !editing} resetVersion={resetVersion} isChanged={!!employeeDatabaseId && pendingCellKeys.has(`${employeeDatabaseId}:KTB_LOAN`)} onFocus={handleFocus} onCommit={handleCommit} />}
                  {showsPayItem('TAX') && <CellInput empId={e.id} field="tax" value={r.tax} isReadonly={isReadonly || !editing} resetVersion={resetVersion} isChanged={!!employeeDatabaseId && pendingCellKeys.has(`${employeeDatabaseId}:TAX`)} onFocus={handleFocus} onCommit={handleCommit} />}
                  {showsPayItem('SSF') && <CellInput empId={e.id} field="social" value={r.social} isReadonly={isReadonly || !editing} resetVersion={resetVersion} isChanged={!!employeeDatabaseId && pendingCellKeys.has(`${employeeDatabaseId}:SSF`)} onFocus={handleFocus} onCommit={handleCommit} />}
                  {showsPayItem('FUNERAL_FUND') && <CellInput empId={e.id} field="funeral" value={r.funeral} isReadonly={isReadonly || !editing} resetVersion={resetVersion} isChanged={!!employeeDatabaseId && pendingCellKeys.has(`${employeeDatabaseId}:FUNERAL_FUND`)} onFocus={handleFocus} onCommit={handleCommit} />}
                  {showsPayItem('SAVINGS_BANK_LOAN') && <CellInput empId={e.id} field="gsb" value={r.gsb} isReadonly={isReadonly || !editing} resetVersion={resetVersion} isChanged={!!employeeDatabaseId && pendingCellKeys.has(`${employeeDatabaseId}:SAVINGS_BANK_LOAN`)} onFocus={handleFocus} onCommit={handleCommit} />}
                  {customDeductionTypes.map(item => <CustomPayItemCell key={item.code} empId={e.id} code={item.code} category="DEDUCTION" value={r.customDeduction?.[item.code] ?? 0} isReadonly={isReadonly || !editing} resetVersion={resetVersion} isChanged={!!employeeDatabaseId && pendingCellKeys.has(`${employeeDatabaseId}:${item.code}`)} onFocus={handleFocus} onCommit={requestCustomCellChange} />)}
                  <td className="num total" style={{ background: '#FFF8F6', color: '#B91C1C' }}>{thb(d)}</td>
                  <td className="num total" style={{ background: '#F5F3FF', color: 'var(--purple-600)', fontFamily: 'var(--font-display)' }}>{thb(n)}</td>
                  {editing && !isReadonly && (
                    <td className="readonly" style={{ textAlign: 'center', whiteSpace: 'nowrap' }}>
                      <button className="btn btn-danger btn-xs" onClick={() => removeEmployeeFromTable(e)}>ลบ</button>
                    </td>
                  )}
                </tr>
              )
            })}
            {editing && !isReadonly && (
              <tr className="payroll-inline-add-row" style={{ background: 'rgba(240,236,251,0.35)', borderTop: '2px dashed rgba(124,92,191,0.25)' }}>
                <td colSpan={2} style={{ padding: '10px 12px' }}>
                  <div style={{ fontSize: 11, color: 'var(--purple-600)', marginBottom: 6, fontWeight: 700 }}>+ เพิ่มพนักงาน</div>
                  <div ref={inlineAddRef} style={{ position: 'relative', width: '100%' }}>
                    <input
                      className="inp"
                      placeholder="พิมพ์ชื่อพนักงาน"
                      value={inlineAddSearch}
                      onChange={event => { setInlineAddSearch(event.target.value); openInlineDropdown() }}
                      onFocus={() => inlineAddSearch && openInlineDropdown()}
                      style={{ fontSize: 12, padding: '7px 10px', width: '100%' }}
                    />
                  </div>
                </td>
                <td colSpan={17 + customIncomeTypes.length + customDeductionTypes.length} />
              </tr>
            )}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={5} style={{ fontWeight: 700 }}>รวมทั้งสิ้น</td>
              <td className="num">{thb(totals.base)}</td>
              {showsPayItem('EXTRA_PAY') && <td className="num">{thb(totals.extra)}</td>}
              {showsPayItem('POS_ALLOW') && <td className="num">{thb(totals.pos)}</td>}
              {customIncomeTypes.map(item => <td key={item.code} className="num">{thb(emps.reduce((sum, employee) => sum + (rows[employee.id].customIncome?.[item.code] ?? 0), 0))}</td>)}
              <td className="num" style={{ color: '#15803D' }}>{thb(totals.gross)}</td>
              {showsPayItem('KTB_LOAN') && <td className="num">{thb(totals.debtKTB)}</td>}
              {showsPayItem('TAX') && <td className="num">{thb(totals.tax)}</td>}
              {showsPayItem('SSF') && <td className="num">{thb(totals.social)}</td>}
              {showsPayItem('FUNERAL_FUND') && <td className="num">{thb(totals.funeral)}</td>}
              {showsPayItem('SAVINGS_BANK_LOAN') && <td className="num">{thb(totals.gsb)}</td>}
              {customDeductionTypes.map(item => <td key={item.code} className="num">{thb(emps.reduce((sum, employee) => sum + (rows[employee.id].customDeduction?.[item.code] ?? 0), 0))}</td>)}
              <td className="num" style={{ color: '#B91C1C' }}>{thb(totals.deduct)}</td>
              <td className="num" style={{ color: 'var(--purple-600)' }}>{thb(totals.net)}</td>
              <td />
              {editing && !isReadonly && <td />}
            </tr>
          </tfoot>
        </table>
      </div>

      {inlineAddOpen && inlineAddPosition && createPortal(
        <div ref={inlineDropdownRef} style={{
          position: 'fixed', top: inlineAddPosition.top, left: inlineAddPosition.left,
          width: inlineAddPosition.width, maxHeight: 230, overflowY: 'auto', zIndex: 1000,
          background: 'rgba(255,255,255,.98)', backdropFilter: 'blur(16px)',
          border: '1px solid rgba(196,181,240,.5)', borderRadius: 12,
          boxShadow: '0 8px 24px rgba(124,92,191,.18)',
        }}>
          {!inlineAddSearch.trim() ? (
            <div style={{ padding: '12px 14px', fontSize: 12, color: 'var(--text-muted)', textAlign: 'center' }}>
              พิมพ์ชื่อพนักงานเพื่อค้นหา
            </div>
          ) : inlineCandidates.length === 0 ? (
            <div style={{ padding: '12px 14px', fontSize: 12, color: 'var(--text-muted)', textAlign: 'center' }}>
              ไม่พบพนักงานที่ยังไม่อยู่ในตาราง
            </div>
          ) : inlineCandidates.map(employee => (
            <button key={employee.id} type="button" onMouseDown={() => addEmployeeToTable(employee)} style={{
              display: 'block', width: '100%', border: 0, borderBottom: '1px solid rgba(200,190,240,.18)',
              background: 'transparent', padding: '10px 14px', textAlign: 'left', cursor: 'pointer',
            }}>
              <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-primary)' }}>{employee.title}{employee.firstName} {employee.lastName}</div>
              <div style={{ display: 'flex', gap: 8, marginTop: 2, fontSize: 11, color: 'var(--text-muted)' }}>
                <span>{employee.position}</span>
              </div>
            </button>
          ))}
        </div>,
        document.body,
      )}

      {showLatestVersionModal && (
        <Modal title="พบข้อมูลฉบับใหม่" onClose={() => setShowLatestVersionModal(false)}>
          <p style={{ marginTop: 0 }}>มีผู้ใช้อื่นบันทึกข้อมูลหลังจากที่คุณเปิดหน้านี้</p>
          {hasPendingChanges && <div className="alert alert-warning">หากใช้ฉบับล่าสุด ข้อมูลที่คุณกำลังแก้แต่ยังไม่ได้บันทึกจะถูกยกเลิก</div>}
          <div className="flex justify-end gap-2" style={{ marginTop: 18 }}>
            <button className="btn btn-secondary" onClick={() => setShowLatestVersionModal(false)}>กลับไปตรวจสอบ</button>
            <button className="btn btn-primary" onClick={() => {
              setShowLatestVersionModal(false)
              setLatestVersionAvailable(null)
              void reloadPayroll().catch(() => showToast('โหลดฉบับล่าสุดไม่สำเร็จ', 'error'))
            }}>ใช้ฉบับล่าสุด</button>
          </div>
        </Modal>
      )}
      {salaryCalculation && salaryCalculationEmployee && (
        <Modal title="คำนวณเงินเดือนเฉพาะรอบนี้" onClose={() => setSalaryCalculation(null)}>
          <div className="flex flex-col gap-4">
            <div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>
              {salaryCalculationEmployee.title}{salaryCalculationEmployee.firstName} {salaryCalculationEmployee.lastName} · {salaryCalculationEmployee.position}
            </div>
            <div style={{ display: 'flex', gap: 8 }} role="group" aria-label="รูปแบบการคำนวณเงินเดือน">
              <button type="button" className={salaryCalculation.method === 'FULL_MONTH' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'} onClick={() => setSalaryCalculation(current => current ? { ...current, method: 'FULL_MONTH' } : current)}>เต็มเดือน</button>
              <button type="button" className={salaryCalculation.method === 'DAILY' ? 'btn btn-primary btn-sm' : 'btn btn-secondary btn-sm'} onClick={() => setSalaryCalculation(current => current ? { ...current, method: 'DAILY' } : current)}>คำนวณรายวัน</button>
            </div>
            <div style={{ background: '#F6F3FF', border: '1px solid #E4DBFF', borderRadius: 10, padding: '11px 13px', fontSize: 12.5, lineHeight: 1.65 }}>
              <strong>มีผลเฉพาะรอบ {periodLabel(period)}</strong><br />ไม่เปลี่ยนฐานเงินเดือนในข้อมูลพนักงาน และเดือนถัดไปจะกลับมาใช้เงินเดือนเต็มเดือน {thb(salaryCalculationEmployee.baseSalary)} บาท
            </div>
            {salaryCalculation.method === 'DAILY' && (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
                  <FormField label="เงินเดือนเต็มเดือน"><input className="inp inp-calculated" value={thb(salaryCalculationEmployee.baseSalary)} readOnly /></FormField>
                  <FormField label="จำนวนวันสำหรับหารเงินเดือน" required><input className="inp" type="number" min={1} max={31} value={salaryCalculation.baseDays} onChange={event => setSalaryCalculation(current => current ? { ...current, baseDays: Number(event.target.value) } : current)} /></FormField>
                  <FormField label="วันแรกของช่วงที่คิดค่าจ้าง" required><input className="inp" type="date" min={periodStartDate} max={periodEndDate} value={salaryCalculation.startDate} onChange={event => setSalaryCalculation(current => {
                    if (!current) return current
                    const startDate = event.target.value
                    return { ...current, startDate, payableDays: inclusiveCalendarDays(startDate, current.endDate) }
                  })} /></FormField>
                  <FormField label="วันสุดท้ายของช่วงที่คิดค่าจ้าง" required><input className="inp" type="date" min={periodStartDate} max={periodEndDate} value={salaryCalculation.endDate} onChange={event => setSalaryCalculation(current => {
                    if (!current) return current
                    const endDate = event.target.value
                    return { ...current, endDate, payableDays: inclusiveCalendarDays(current.startDate, endDate) }
                  })} /></FormField>
                  <FormField label="จำนวนวันที่คิดค่าจ้าง"><input className="inp inp-calculated" type="number" value={salaryCalculation.payableDays || ''} readOnly /></FormField>
                  <FormField label="ค่าจ้างต่อวัน"><input className="inp inp-calculated" value={thb(salaryCalculationEmployee.baseSalary / Math.max(1, salaryCalculation.baseDays))} readOnly /></FormField>
                </div>
                <FormField label="เหตุผลที่จ่ายไม่เต็มเดือน" required><textarea className="inp" rows={3} maxLength={1000} value={salaryCalculation.reason} onChange={event => setSalaryCalculation(current => current ? { ...current, reason: event.target.value } : current)} placeholder="เช่น เริ่มงานกลางเดือน หรือลาออกกลางเดือน" /></FormField>
              </>
            )}
            <div className="flex justify-between items-center gap-3" style={{ background: '#FAF8FF', borderRadius: 10, padding: '12px 14px' }}>
              <span style={{ color: 'var(--text-secondary)', fontSize: 12 }}>{salaryCalculation.method === 'DAILY' ? `${thb(salaryCalculationEmployee.baseSalary)} ÷ ${Math.max(1, salaryCalculation.baseDays)} วัน × ${salaryCalculation.payableDays} วัน` : 'ใช้ฐานเงินเดือนเต็มเดือน'}</span>
              <strong style={{ color: 'var(--purple-600)' }}>{thb(salaryCalculationAmount)} บาท</strong>
            </div>
            <div className="flex justify-end gap-3"><button className="btn btn-secondary" onClick={() => setSalaryCalculation(null)}>ยกเลิก</button><button className="btn btn-primary" onClick={confirmSalaryCalculation}>ยืนยัน</button></div>
          </div>
        </Modal>
      )}

      {pendingCellChange && (
        <Modal title="ระบุเหตุผลการเปลี่ยนแปลงยอด" onClose={cancelCellChange}>
          <div className="flex flex-col gap-4">
            <div style={{ background: '#F7F4FF', border: '1px solid #E2D8FF', borderRadius: 12, padding: '13px 15px', fontSize: 13, lineHeight: 1.7 }}>
              <div style={{ fontWeight: 700 }}>{pendingCellChange.label}</div>
              <div>เดิม: <strong>{thb(pendingCellChange.oldValue)} บาท</strong> → ใหม่: <strong>{thb(pendingCellChange.newValue)} บาท</strong></div>
              <div style={{ color: pendingCellChange.newValue - pendingCellChange.oldValue >= 0 ? '#15803D' : '#B42318', fontWeight: 700 }}>
                ส่วนต่าง: {pendingCellChange.newValue - pendingCellChange.oldValue > 0 ? '+' : ''}{thb(pendingCellChange.newValue - pendingCellChange.oldValue)} บาท
              </div>
            </div>
            <FormField label="เหตุผลการแก้ไข" required>
              <textarea className="inp" rows={3} autoFocus maxLength={1000} value={changeReason} onChange={event => setChangeReason(event.target.value)} placeholder="ระบุเหตุผลที่เปลี่ยนแปลงยอด" />
            </FormField>
            <div className="flex justify-end gap-3">
              <button className="btn btn-secondary" onClick={cancelCellChange}>ยกเลิก</button>
              <button className="btn btn-primary" disabled={!changeReason.trim()} onClick={confirmCellChange}>ยืนยัน</button>
            </div>
          </div>
        </Modal>
      )}

      {noteOpen && createPortal(
        <div style={{ position: 'fixed', inset: 0, zIndex: 70, display: 'flex', justifyContent: 'flex-end', background: 'rgba(28, 21, 46, 0.22)' }} onMouseDown={() => setNoteOpen(false)}>
          <aside role="dialog" aria-modal="true" aria-label="บันทึกการแก้ไข" onMouseDown={event => event.stopPropagation()} style={{ width: 'min(470px, 100%)', height: '100%', background: '#FFFFFF', boxShadow: '-14px 0 36px rgba(36, 25, 66, 0.18)', padding: 22, overflowY: 'auto' }}>
            <div className="flex justify-between items-start gap-3" style={{ paddingBottom: 15, borderBottom: '1px solid var(--border)' }}>
              <div><div style={{ fontFamily: 'var(--font-display)', fontSize: 18, fontWeight: 700 }}>📒 Note การแก้ไข</div><div style={{ marginTop: 3, color: 'var(--text-secondary)', fontSize: 12.5 }}>{dept.department} · {periodLabel(period)}</div></div>
              <button className="btn btn-ghost btn-sm" aria-label="ปิด" onClick={() => setNoteOpen(false)}>✕</button>
            </div>
            {changeLogLoading ? <div className="flex items-center gap-2" style={{ padding: '26px 0', color: 'var(--purple-600)', fontSize: 13, fontWeight: 600 }}><span className="btn-spinner" />กำลังโหลดรายการแก้ไข…</div>
              : pendingNotes.length === 0 && savedNotes.length === 0 ? <div style={{ padding: '30px 8px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>ยังไม่มีรายการแก้ไข</div>
              : <div className="flex flex-col gap-3" style={{ marginTop: 16 }}>
                {[...pendingNotes.map(note => ({ ...note, pending: true })), ...savedNotes.map(note => ({ ...note, pending: false }))].map((note, index) => {
                  const employee = allDepartmentEmployees.find(item => employeeDatabaseIdByCode.get(item.id) === note.employee_id)
                  const rowNumber = employee ? emps.findIndex(item => item.id === employee.id) + 1 : 0
                  const employeeName = note.employee_name ?? (employee ? `${employee.title}${employee.firstName} ${employee.lastName}` : 'พนักงาน')
                  const membershipText = note.field_code === '__EMPLOYEE_ADDED__'
                    ? `เพิ่ม ${employeeName} เข้าตาราง`
                    : note.field_code === '__EMPLOYEE_REMOVED__'
                    ? `นำ ${employeeName} ออกจากตาราง`
                    : null
                  return <div key={`${note.id ?? 'pending'}-${index}`} style={{ border: `1px solid ${note.pending ? '#CDBBFF' : '#E5E3EB'}`, background: note.pending ? '#F8F5FF' : '#FFF', borderRadius: 12, padding: 13 }}>
                    <div className="flex justify-between gap-3"><strong style={{ fontSize: 13 }}>{membershipText ?? `${rowNumber > 0 ? `แถวที่ ${rowNumber} · ` : ''}${employeeName}`}</strong>{note.pending && <span style={{ color: '#7651DC', fontSize: 11, fontWeight: 700 }}>รอบันทึก</span>}</div>
                    {!membershipText && <><div style={{ marginTop: 5, fontSize: 12.5 }}><strong>{fieldLabel(note.field_code)}</strong> · {thb(Number(note.old_value))} → {thb(Number(note.new_value))}</div>
                    <div style={{ marginTop: 5, color: 'var(--text-secondary)', fontSize: 12.5, lineHeight: 1.55 }}>เหตุผล: {note.reason}</div></>}
                    <div style={{ marginTop: 7, color: 'var(--text-muted)', fontSize: 11.5 }}>{note.pending ? 'ผู้แก้ไข: กำลังแก้ไขในหน้านี้' : `ผู้แก้ไข: ${note.changed_by_name ?? '–'} · ${note.changed_at ? formatBuddhistDateTime(note.changed_at) : '–'}`}</div>
                  </div>
                })}
              </div>}
          </aside>
        </div>, document.body
      )}

      {showAddItemModal && (
        <Modal size="xl" title="แก้ไขประเภทรายการรับ/หัก" onClose={() => !creatingItemType && !savingColumns && setShowAddItemModal(false)}>
          <div className="flex flex-col gap-4">
            <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.65 }}>จัดรายการระหว่างสองฝั่งเพื่อกำหนดคอลัมน์ของตารางรอบเงินเดือนนี้ การนำออกจะไม่ลบยอดหรือประวัติเดิม</div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 16 }}>
              {[
                { title: 'รายการที่แสดงในตาราง', selected: true },
                { title: 'รายการที่ยังไม่แสดง', selected: false },
              ].map(group => {
                const items = payItemTypes.filter(item => item.is_active && draftPayItemCodes.includes(item.code) === group.selected)
                return <section key={group.title} style={{ border: '1px solid var(--border)', borderRadius: 12, minWidth: 0, overflow: 'hidden' }}>
                  <div style={{ padding: '11px 13px', background: group.selected ? '#F3EEFF' : '#F7F7FA', fontWeight: 700, fontSize: 13 }}>{group.title} <span style={{ color: 'var(--text-muted)', fontWeight: 500 }}>({items.length})</span></div>
                  <div className="flex flex-col gap-2" style={{ padding: 10, minHeight: 210, maxHeight: 330, overflowY: 'auto' }}>
                    {items.length === 0 ? <div style={{ padding: '34px 10px', textAlign: 'center', fontSize: 12.5, color: 'var(--text-muted)' }}>ไม่มีรายการ</div> : items.map(item => (
                      <div key={item.code} className="flex items-center justify-between gap-3" style={{ minHeight: 42, padding: '7px 9px', borderRadius: 9, background: '#FAFAFC' }}>
                        {editingItemTypeId === item.id ? (
                          <div className="flex items-center gap-2" style={{ flex: 1, minWidth: 0 }}>
                            <input className="inp" autoFocus style={{ height: 36, minWidth: 0 }} maxLength={100} value={editingItemTypeName} onChange={event => setEditingItemTypeName(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void savePayItemTypeName(item); if (event.key === 'Escape') setEditingItemTypeId(null) }} />
                            <button type="button" className="btn btn-primary btn-sm" style={{ height: 36 }} aria-busy={renamingItemTypeId === item.id} disabled={renamingItemTypeId === item.id || !editingItemTypeName.trim()} onClick={() => void savePayItemTypeName(item)}><BusyLabel busy={renamingItemTypeId === item.id} label="กำลังบันทึก…">บันทึก</BusyLabel></button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-2" style={{ flex: 1, minWidth: 0 }}>
                            <div style={{ minWidth: 0 }}><div style={{ fontSize: 13, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{item.code === 'KTB_LOAN' ? 'เพื่อชำระหนี้ธนาคารกรุงไทย' : item.name}</div><div style={{ fontSize: 11, color: item.category === 'EARNING' ? '#15803D' : '#B91C1C' }}>{item.category === 'EARNING' ? 'รายการรับ' : 'รายการหัก'}</div></div>
                            {item.code.startsWith('CUSTOM_') && <button type="button" aria-label={`แก้ไขชื่อ ${item.name}`} title="แก้ไขชื่อรายการ" onClick={() => { setEditingItemTypeId(item.id); setEditingItemTypeName(item.name) }} style={{ border: 0, background: 'transparent', color: '#161616', cursor: 'pointer', padding: 4, display: 'inline-grid', placeItems: 'center', flexShrink: 0 }}><PencilIcon /></button>}
                          </div>
                        )}
                        <button type="button" className={group.selected ? 'btn btn-danger btn-xs' : 'btn btn-secondary btn-xs'} style={{ minWidth: 32 }} aria-label={group.selected ? `นำ ${item.code === 'KTB_LOAN' ? 'เพื่อชำระหนี้ธนาคารกรุงไทย' : item.name} ออกจากตาราง` : `เพิ่ม ${item.code === 'KTB_LOAN' ? 'เพื่อชำระหนี้ธนาคารกรุงไทย' : item.name} เข้าตาราง`} onClick={() => group.selected ? requestHideColumn(item) : setDraftPayItemCodes(current => [...current, item.code])}>{group.selected ? '−' : '+'}</button>
                      </div>
                    ))}
                  </div>
                </section>
              })}
            </div>
            <div style={{ borderTop: '1px solid var(--border)', paddingTop: 16 }}>
              <div style={{ fontWeight: 700, marginBottom: 10 }}>เพิ่มประเภทรายการใหม่</div>
              <div style={{ display: 'grid', gridTemplateColumns: 'minmax(0, 1fr) 220px 110px', gap: 12, alignItems: 'end' }}>
                <FormField label="ชื่อรายการ" required><input className="inp" style={{ height: 42 }} value={newItemName} maxLength={100} onChange={event => setNewItemName(event.target.value)} placeholder="เช่น เงินพิเศษ" /></FormField>
                <FormField label="ประเภท" required><AppSelect className="inp" style={{ height: 42 }} value={newItemCategory} onChange={event => setNewItemCategory(event.target.value as PayItemType['category'])}><option value="EARNING">รายการรับ</option><option value="DEDUCTION">รายการหัก</option></AppSelect></FormField>
                <button className="btn btn-secondary" style={{ height: 42 }} aria-busy={creatingItemType} disabled={creatingItemType || !newItemName.trim()} onClick={() => void addPayItemType()}><BusyLabel busy={creatingItemType} label="กำลังเพิ่ม…">+ เพิ่ม</BusyLabel></button>
              </div>
            </div>
            <div className="flex justify-between items-center gap-3">
              <div className="flex items-center gap-3"><span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>แสดงในตาราง {draftPayItemCodes.filter(code => allActivePayItemCodes.includes(code)).length} คอลัมน์</span>
              {canMergePayItemTypes && <button type="button" className="btn btn-secondary btn-sm" disabled={dirty || creatingItemType || savingColumns} title={dirty ? 'บันทึกการแก้ไขในตารางก่อน' : undefined} onClick={() => { setMergePreview(null); setMergeSourceId(''); setMergeTargetId(''); setMergeOpen(true) }}>รวมรายการซ้ำ</button>}</div>
              <div className="flex gap-3"><button className="btn btn-secondary" disabled={creatingItemType || savingColumns} onClick={() => setShowAddItemModal(false)}>ยกเลิก</button><button className="btn btn-primary" aria-busy={savingColumns} disabled={creatingItemType || savingColumns} onClick={() => void finishEditingPayItemColumns()}><BusyLabel busy={savingColumns} label="กำลังบันทึก…">เสร็จสิ้น</BusyLabel></button></div>
            </div>
          </div>
        </Modal>
      )}

      {mergeOpen && (
        <Modal title="รวมรายการซ้ำ" onClose={() => !mergeBusy && setMergeOpen(false)}>
          <div className="flex flex-col gap-4">
            <div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.65 }}>ย้ายยอดเงินทั้งหมดของรายการที่กรอกผิดไปยังรายการที่ถูกต้อง ใช้กับทุกฝ่ายและทุกรอบ รวมได้เฉพาะรายการรับกับรายการรับ หรือรายการหักกับรายการหัก</div>
            <FormField label="รายการที่กรอกผิด (ย้ายออก)" required><AppSelect className="inp" style={{ height: 42 }} value={mergeSourceId} disabled={mergeBusy} onChange={event => { setMergeSourceId(event.target.value); setMergeTargetId(''); setMergePreview(null) }}><option value="">เลือกรายการ</option>{payItemTypes.filter(item => item.is_active).map(item => <option key={item.id} value={item.id}>{item.code === 'KTB_LOAN' ? 'เพื่อชำระหนี้ธนาคารกรุงไทย' : item.name} ({item.category === 'EARNING' ? 'รับ' : 'หัก'})</option>)}</AppSelect></FormField>
            <FormField label="รายการที่ถูกต้อง (ย้ายเข้า)" required><AppSelect className="inp" style={{ height: 42 }} value={mergeTargetId} disabled={mergeBusy || !mergeSource} onChange={event => { setMergeTargetId(event.target.value); setMergePreview(null) }}><option value="">เลือกรายการ</option>{mergeTargetChoices.map(item => <option key={item.id} value={item.id}>{item.code === 'KTB_LOAN' ? 'เพื่อชำระหนี้ธนาคารกรุงไทย' : item.name}</option>)}</AppSelect></FormField>
            {mergePreview && <div style={{ background: '#F8F5FF', border: '1px solid #CDBBFF', borderRadius: 10, padding: '13px 15px', fontSize: 13, lineHeight: 1.7 }}>
              ย้าย <strong>{mergePreview.source.name}</strong> → <strong>{mergePreview.target.name}</strong><br />
              {mergePreview.employees} คน · {mergePreview.lines} รายการ · รวม {thb(Number(mergePreview.total_amount))} บาท{mergePreview.collisions > 0 && <> · มี {mergePreview.collisions} คนที่มียอดทั้งสองรายการ ระบบจะนำมารวมกัน</>}
              {mergePreview.departments.length > 0 && <ul style={{ margin: '8px 0 0', paddingLeft: 18 }}>{mergePreview.departments.map(entry => <li key={`${entry.name}-${entry.status}`}>{entry.name} · {entry.status} · {entry.batches} ฉบับ</li>)}</ul>}
            </div>}
            <div className="flex justify-end gap-3">
              <button className="btn btn-secondary" disabled={mergeBusy} onClick={() => setMergeOpen(false)}>ยกเลิก</button>
              {mergePreview
                ? <button className="btn btn-danger" aria-busy={mergeBusy} disabled={mergeBusy} onClick={() => void confirmMerge()}><BusyLabel busy={mergeBusy} label="กำลังรวม…">ยืนยันรวมรายการ</BusyLabel></button>
                : <button className="btn btn-primary" aria-busy={mergeBusy} disabled={mergeBusy || !mergeSourceId || !mergeTargetId} onClick={() => void showMergePreview()}><BusyLabel busy={mergeBusy} label="กำลังตรวจ…">ดูตัวอย่าง</BusyLabel></button>}
            </div>
          </div>
        </Modal>
      )}

      {hideColumnConfirm && (
        <Modal title="ซ่อนคอลัมน์ที่มียอดเงิน" onClose={() => setHideColumnConfirm(null)}>
          <div className="flex flex-col gap-4">
            <div style={{ background: '#FFF8E6', border: '1px solid #F5D98B', borderRadius: 10, padding: '13px 15px', color: '#7A4B00', fontSize: 13, lineHeight: 1.65 }}>
              คอลัมน์ <strong>{hideColumnConfirm.item.name}</strong> มียอดของ <strong>{hideColumnConfirm.people} คน</strong> รวม <strong>{thb(hideColumnConfirm.total)} บาท</strong><br />
              การซ่อนไม่ลบยอดเงิน และยอดนี้ยังถูกรวมในยอดรวมของตาราง ต้องการซ่อนคอลัมน์นี้จริงหรือไม่
            </div>
            <div className="flex justify-end gap-3"><button className="btn btn-secondary" onClick={() => setHideColumnConfirm(null)}>ยกเลิก</button><button className="btn btn-primary" onClick={confirmHideColumn}>ยืนยันการซ่อน</button></div>
          </div>
        </Modal>
      )}

      {historyOpen && createPortal(
        <div style={{ position: 'fixed', inset: 0, zIndex: 70, display: 'flex', justifyContent: 'flex-end', background: 'rgba(28, 21, 46, 0.22)' }} onMouseDown={() => setHistoryOpen(false)}>
          <aside role="dialog" aria-modal="true" aria-label="ประวัติฉบับเงินเดือน" onMouseDown={event => event.stopPropagation()} style={{ width: 'min(390px, 100%)', height: '100%', background: '#FFFFFF', boxShadow: '-14px 0 36px rgba(36, 25, 66, 0.18)', padding: 22, overflowY: 'auto' }}>
            <div className="flex justify-between items-start gap-3" style={{ paddingBottom: 15, borderBottom: '1px solid var(--border)' }}>
              <div><div style={{ fontFamily: 'var(--font-display)', fontSize: 18, fontWeight: 700 }}>ประวัติฉบับเงินเดือน</div><div style={{ marginTop: 3, color: 'var(--text-secondary)', fontSize: 12.5 }}>{dept.department} · {periodLabel(period)}</div></div>
              <button className="btn btn-ghost btn-sm" aria-label="ปิด" onClick={() => setHistoryOpen(false)}>✕</button>
            </div>
            {historyLoading ? <div className="flex items-center gap-2" style={{ padding: '26px 0', color: 'var(--purple-600)', fontSize: 13, fontWeight: 600 }}><span className="btn-spinner" />กำลังโหลดประวัติ…</div>
              : historyError ? <div style={{ padding: '22px 0', color: '#B42318', fontSize: 13 }}>{historyError}</div>
              : <div style={{ position: 'relative', marginTop: 20, paddingLeft: 25 }}>
                <div style={{ position: 'absolute', left: 6, top: 7, bottom: 23, width: 2, background: '#E3DDF7' }} />
                {historyBatches.map(batch => {
                  const isCurrent = batch.databaseId === dept.databaseId
                  return <div key={batch.id} style={{ position: 'relative', paddingBottom: 18 }}>
                    <span style={{ position: 'absolute', left: -23, top: 6, width: 12, height: 12, borderRadius: '50%', border: `3px solid ${isCurrent ? '#7651DC' : '#A8A5B3'}`, background: '#FFF' }} />
                    <div style={{ border: `1px solid ${isCurrent ? '#D6C7FF' : '#E5E3EB'}`, background: isCurrent ? '#F7F4FF' : '#FFF', borderRadius: 10, padding: 12 }}>
                      <div className="flex justify-between gap-2"><strong style={{ fontSize: 13 }}>{isCurrent ? `ฉบับปัจจุบัน · ครั้งที่ ${batch.revisionNumber ?? 0}` : batch.revisionNumber ? `ฉบับแก้ไข ครั้งที่ ${batch.revisionNumber}` : 'ฉบับเดิม · รอบปกติ'}</strong><StatusBadge s={batch.status} /></div>
                      {batch.revisionReason && <div style={{ marginTop: 4, fontSize: 12, color: 'var(--text-secondary)' }}>เหตุผล: {batch.revisionReason}</div>}
                      <div style={{ marginTop: 7, fontSize: 11.5, color: 'var(--text-muted)' }}>{batch.approvedAt ? `อนุมัติ ${formatBuddhistDateTime(batch.approvedAt)}` : `สร้าง ${formatBuddhistDateTime(batch.updatedAt)}`}</div>
                      {!isCurrent && <button className="btn btn-secondary btn-sm" style={{ width: '100%', marginTop: 10 }} onClick={() => { setHistoricBatch(batch); setHistoryOpen(false) }}>ดูตารางฉบับนี้</button>}
                    </div>
                  </div>
                })}
              </div>}
          </aside>
        </div>, document.body
      )}

      {showDiscardModal && (
        <Modal title="มีรายการแก้ไขที่ยังไม่ได้บันทึก" onClose={() => setShowDiscardModal(false)}>
          <div className="flex flex-col gap-4">
            <div style={{ background: 'var(--status-pending-bg)', border: '1px solid var(--status-pending-border)', borderRadius: 10, padding: '12px 14px', fontSize: 13, color: 'var(--status-pending-text)' }}>
              คุณมี <strong>{pendingChangeCount} รายการ</strong> ที่ยังไม่ได้บันทึก หากปิดการแก้ไขโดยไม่บันทึก ระบบจะคืนตารางเป็นข้อมูลล่าสุดที่บันทึกไว้
            </div>
            <div className="flex gap-3 justify-end flex-wrap">
              <button className="btn btn-secondary" onClick={() => setShowDiscardModal(false)}>กลับไปแก้ไข</button>
              <button className="btn btn-secondary" onClick={discardUnsavedChanges}>ไม่บันทึก</button>
              <button className="btn btn-primary" aria-busy={saving} disabled={saving} onClick={() => void saveAndCloseEditor()}><BusyLabel busy={saving} label="กำลังบันทึก…">💾 บันทึกและออก</BusyLabel></button>
            </div>
          </div>
        </Modal>
      )}

      {showLockedEditModal && (
        <Modal title={dept.status === 'pending' ? 'กำลังรอการอนุมัติ' : 'รอบเงินเดือนถูกล็อก'} onClose={() => setShowLockedEditModal(false)}>
          <div className="flex flex-col gap-4">
            <div style={{ background: 'var(--status-pending-bg)', border: '1px solid var(--status-pending-border)', borderRadius: 10, padding: '14px 16px', fontSize: 13, lineHeight: 1.7, color: 'var(--status-pending-text)' }}>
              {dept.status === 'pending'
                ? <>รอบเงินเดือนของ <strong>{dept.department}</strong> ถูกส่งให้ผู้บริหารพิจารณาแล้ว จึงยังไม่สามารถแก้ไขข้อมูลได้<br />กรุณารอผลการอนุมัติ หรือรอให้ส่งกลับมาแก้ไขก่อน</>
                : <>รอบเงินเดือนนี้อยู่ในสถานะ <strong>{statusLabel[dept.status]}</strong> จึงไม่สามารถแก้ไขข้อมูลได้</>}
            </div>
            <div className="flex justify-end">
              <button className="btn btn-primary" onClick={() => setShowLockedEditModal(false)}>รับทราบ</button>
            </div>
          </div>
        </Modal>
      )}

      {showRevisionModal && <Modal title="แก้ไขเพิ่มเติมหลังอนุมัติ" onClose={() => !creatingRevision && setShowRevisionModal(false)}><div className="flex flex-col gap-4"><div style={{ background: '#F6F3FF', borderRadius: 10, padding: 13, fontSize: 13, lineHeight: 1.65 }}>ระบบจะสร้างฉบับแก้ไขใหม่เฉพาะ <strong>{dept.department}</strong> ของรอบ <strong>{periodLabel(period)}</strong> โดยเก็บฉบับเดิมไว้เป็นประวัติ</div><FormField label="ประเภทการแก้ไข" required><AppSelect className="inp" value={revisionType} onChange={e => setRevisionType(e.target.value)}><option value="">เลือกประเภทการแก้ไข</option><option>เพิ่มพนักงานกลางเดือน</option><option>แก้ไขรายการรับหรือรายการหัก</option><option>พนักงานลาออกหรือปรับยอดสุดท้าย</option><option>อื่น ๆ</option></AppSelect></FormField><FormField label="เหตุผลการแก้ไข" required><textarea className="inp" rows={3} value={revisionReason} onChange={e => setRevisionReason(e.target.value)} placeholder="ระบุเหตุผลอย่างน้อย 5 ตัวอักษร" /></FormField><div className="flex justify-end gap-3"><button className="btn btn-secondary" disabled={creatingRevision} onClick={() => setShowRevisionModal(false)}>ยกเลิก</button><button className="btn btn-primary" aria-busy={creatingRevision} disabled={creatingRevision} onClick={() => void createRevision()}><BusyLabel busy={creatingRevision} label="กำลังสร้าง…">สร้างฉบับแก้ไข</BusyLabel></button></div></div></Modal>}

      {/* Submit modal */}
      {showSubmitModal && (
        <Modal title="ยืนยันการส่งอนุมัติ" onClose={() => setShowSubmitModal(false)}>
          <div className="flex flex-col gap-4">
            <div style={{ background: '#F8F9FC', borderRadius: 12, padding: 16 }}>
              {[
                ['ฝ่าย', dept.department],
                ['รอบเงินเดือน', periodLabel(period)],
                ['จำนวนพนักงาน', `${emps.length} คน`],
                ['รายการรับรวม', `${thb(totals.gross)} บาท`],
                ['รายการหักรวม', `${thb(totals.deduct)} บาท`],
                ['ยอดรับสุทธิรวม', `${thb(totals.net)} บาท`],
              ].map(([k, v]) => (
                <div key={k} className="flex justify-between items-center py-1.5" style={{ borderBottom: '1px solid rgba(0,0,0,0.05)' }}>
                  <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{k}</span>
                  <span style={{ fontSize: 13, fontWeight: 600, color: '#1A1A1A' }}>{v}</span>
                </div>
              ))}
            </div>
            <div style={{ background: 'var(--status-pending-bg)', border: '1px solid var(--status-pending-border)', borderRadius: 10, padding: '10px 14px', fontSize: 12.5, color: 'var(--status-pending-text)' }}>
              ระบบจะส่งข้อมูลไปให้ผู้ตรวจสอบก่อน จากนั้นจึงส่งต่อผู้บริหารเพื่ออนุมัติ
            </div>
            <div className="flex gap-3 justify-end">
              <button className="btn btn-secondary" disabled={submitting} onClick={() => setShowSubmitModal(false)}>ยกเลิก</button>
              <button className="btn btn-primary" aria-busy={submitting} disabled={submitting} onClick={submitForApproval}><BusyLabel busy={submitting} label="กำลังส่ง…">ยืนยันส่งตรวจ</BusyLabel></button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

// ─── Director Approvals ───────────────────────────────────────────────────────

function DirectorApprovals({ periods, setPage, setActivePeriodId, setActiveDeptId, reviewer = false }: {
  periods: PayrollPeriod[]; setPage: (p: Page) => void; setActivePeriodId: (id: string) => void; setActiveDeptId: (id: string) => void; reviewer?: boolean;
}) {
  const [filterPeriod, setFilterPeriod] = useState('all')
  const [filterDept, setFilterDept] = useState('all')
  const [filterStatus, setFilterStatus] = useState<DeptStatus | 'all'>(reviewer ? 'review_pending' : 'pending')
  const [search, setSearch] = useState('')

  const allDepts = useMemo(() =>
    periods.flatMap(p => p.depts.filter(d => reviewer ? d.status === 'review_pending' : (d.status === 'pending' || d.status === 'approved' || d.status === 'closed' || (d.status === 'rejected' && Boolean(d.reviewedAt)))).map(d => ({ period: p, dept: d }))),
    [periods, reviewer]
  )

  const filtered = useMemo(() => allDepts.filter(({ period: p, dept: d }) => {
    if (filterPeriod !== 'all' && p.id !== filterPeriod) return false
    if (filterDept !== 'all' && d.department !== filterDept) return false
    if (filterStatus !== 'all' && d.status !== filterStatus) return false
    if (search.trim() && !d.department.toLocaleLowerCase('th-TH').includes(search.trim().toLocaleLowerCase('th-TH'))) return false
    return true
  }), [allDepts, filterPeriod, filterDept, filterStatus, search])

  return (
    <div className="anim">
      <PageHeader title={reviewer ? 'ตรวจเงินเดือน' : 'อนุมัติเงินเดือน'} subtitle={reviewer ? 'ตรวจข้อมูลเงินเดือนทุกฝ่ายก่อนส่งต่อผู้บริหาร' : 'ตรวจสอบและอนุมัติข้อมูลเงินเดือนแยกตามฝ่าย'} />
      {/* Filters */}
      <div className="card" style={{ padding: '14px 18px', marginBottom: 16 }}>
        <div className="flex items-center gap-3 flex-wrap">
          <input className="inp" style={{ maxWidth: 200 }} placeholder="ค้นหาฝ่าย..." value={search} onChange={e => setSearch(e.target.value)} />
          <AppSelect className="inp" style={{ maxWidth: 180 }} value={filterPeriod} onChange={e => setFilterPeriod(e.target.value)}>
            <option value="all">ทุกรอบ</option>
            {periods.map(p => <option key={p.id} value={p.id}>{periodLabel(p)}</option>)}
          </AppSelect>
          <AppSelect className="inp" style={{ maxWidth: 220 }} value={filterDept} onChange={e => setFilterDept(e.target.value)}>
            <option value="all">ทุกฝ่าย</option>
            {[...new Set(allDepts.map(({ dept }) => dept.department))].map(d => <option key={d} value={d}>{d}</option>)}
          </AppSelect>
          <AppSelect className="inp" style={{ maxWidth: 160 }} value={filterStatus} onChange={e => setFilterStatus(e.target.value as DeptStatus | 'all')}>
            <option value="all">ทุกสถานะ</option>
            <option value={reviewer ? 'review_pending' : 'pending'}>{reviewer ? 'รอผู้ตรวจสอบ' : 'รอผู้บริหารอนุมัติ'}</option>
            {!reviewer && <option value="approved">อนุมัติแล้ว</option>}
            {!reviewer && <option value="rejected">ส่งกลับแก้ไข</option>}
          </AppSelect>
          <button className="btn btn-ghost btn-sm" onClick={() => { setSearch(''); setFilterPeriod('all'); setFilterDept('all'); setFilterStatus(reviewer ? 'review_pending' : 'pending') }}>ล้างตัวกรอง</button>
        </div>
      </div>
      {/* Table */}
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <table className="tbl">
          <thead>
            <tr>
              <th>รอบเงินเดือน</th>
              <th>ฝ่าย</th>
              <th style={{ textAlign: 'center' }}>พนักงาน</th>
              <th style={{ textAlign: 'right' }}>รายการรับรวม</th>
              <th style={{ textAlign: 'right' }}>รายการหักรวม</th>
              <th style={{ textAlign: 'right' }}>ยอดรับสุทธิรวม</th>
              <th>ผู้ส่งอนุมัติ</th>
              <th>วันที่ส่ง</th>
              <th>สถานะ</th>
              <th>ดำเนินการ</th>
            </tr>
          </thead>
          <tbody>
            {filtered.length === 0 && (
              <tr><td colSpan={10}><div className="empty-state"><div className="empty-icon">◫</div><div>ไม่พบรายการที่ตรงกับเงื่อนไข</div></div></td></tr>
            )}
            {filtered.map(({ period: p, dept: d }) => {
              const t = deptTotals(d)
              return (
                <tr key={d.id}>
                  <td style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{periodLabel(p)}</td>
                  <td style={{ fontWeight: 600 }}>{d.department}</td>
                  <td style={{ textAlign: 'center' }}>{t.count}</td>
                  <td className="num">{thb(t.totalGross)}</td>
                  <td className="num">{thb(t.totalDeduct)}</td>
                  <td className="num total">{thb(t.totalNet)}</td>
                  <td style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{d.submittedBy ?? '–'}</td>
                  <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{d.submittedAt ? formatBuddhistDate(d.submittedAt) : '–'}</td>
                  <td><StatusBadge s={d.status} /></td>
                  <td>
                    <button className="btn btn-secondary btn-xs" onClick={() => { setActivePeriodId(p.id); setActiveDeptId(d.id); setPage('director-detail') }}>ดูรายละเอียด</button>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </table>
      </div>
    </div>
  )
}

// ─── Director Detail ──────────────────────────────────────────────────────────

function PayrollApprovalSteps({ status, reviewedBy, reviewedAt }: { status: DeptStatus; reviewedBy?: string; reviewedAt?: string }) {
  const current = status === 'review_pending' ? 1 : status === 'pending' ? 2 : status === 'approved' || status === 'closed' ? 3 : 0
  const finished = status === 'approved' || status === 'closed'
  // Batches submitted before the reviewer step existed never passed through it.
  const skippedReview = current >= 2 && !reviewedAt
  const labels = [status === 'rejected' ? 'ส่งกลับแก้ไข' : 'แบบร่าง', 'รอผู้ตรวจสอบ', 'รอผู้บริหารอนุมัติ', 'อนุมัติแล้ว']
  return <ol className="workflow-steps" aria-label="ขั้นตอนการพิจารณารอบเงินเดือน">
    {labels.map((label, index) => {
      const skipped = index === 1 && skippedReview
      const done = !skipped && (index < current || finished)
      const mark = skipped ? '–' : done ? '✓' : index === current ? (status === 'rejected' ? '↩' : '●') : '○'
      const title = skipped ? 'รอบนี้ส่งก่อนมีขั้นผู้ตรวจสอบ' : index === 1 && done && reviewedBy ? `ตรวจโดย ${reviewedBy}` : undefined
      return <li key={label} className={done ? 'done' : undefined} aria-current={index === current && !finished ? 'step' : undefined} title={title}>{mark} {label}</li>
    })}
  </ol>
}

function DirectorDetail({ period, dept, setPeriods, setPage, showToast, reloadPayroll, payItemTypes, canApprovePayroll, currentUserId, canManagePayroll, reviewer = false }: {
  period: PayrollPeriod; dept: DeptPayroll; setPeriods: React.Dispatch<React.SetStateAction<PayrollPeriod[]>>;
  setPage: (p: Page) => void; showToast: (msg: string, t?: 'success' | 'error') => void; reloadPayroll: () => Promise<void>; payItemTypes: PayItemType[]; canApprovePayroll: boolean; currentUserId: number | null; canManagePayroll: boolean; reviewer?: boolean;
}) {
  const emps = useMemo(() => deptEmps(dept), [dept])
  const [showApproveModal, setShowApproveModal] = useState(false)
  const [showRejectModal, setShowRejectModal] = useState(false)
  const [rejectReason, setRejectReason] = useState('')
  const [search, setSearch] = useState('')
  const [processingDecision, setProcessingDecision] = useState(false)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [historyLoading, setHistoryLoading] = useState(false)
  const [historyError, setHistoryError] = useState('')
  const [historyBatches, setHistoryBatches] = useState<DeptPayroll[]>([])
  const [historicBatch, setHistoricBatch] = useState<DeptPayroll | null>(null)
  const [noteOpen, setNoteOpen] = useState(false)
  const [changeNotes, setChangeNotes] = useState<PayrollChangeNote[]>([])
  const [changeNotesLoading, setChangeNotesLoading] = useState(false)
  const [showRevisionModal, setShowRevisionModal] = useState(false)
  const [revisionType, setRevisionType] = useState('')
  const [revisionReason, setRevisionReason] = useState('')
  const [creatingRevision, setCreatingRevision] = useState(false)
  const [tableSort, setTableSort] = useState<{ key: string; direction: SortDirection }>({ key: 'manual', direction: 'asc' })

  const t = useMemo(() => deptTotals(dept), [dept])
  const customIncomeColumns = usedCustomPayItems(dept, payItemTypes, 'customIncome')
  const customDeductionColumns = usedCustomPayItems(dept, payItemTypes, 'customDeduction')
  const visibleEmployees = useMemo(() => {
    const keyword = search.trim().toLowerCase()
    return [...filterEmployeeNames(emps, keyword, employee => employee.firstName, employee => employee.lastName)].sort((left, right) => {
      if (tableSort.key === 'manual') return 0
      const value = (employee: Employee) => {
        const row = dept.rows[employee.id] ?? makeDefaultRow(employee)
        const values: Record<string, string | number> = { name: `${employee.title}${employee.firstName} ${employee.lastName}`, position: employee.position, employeeType: employee.employeeType ?? '', salary: payrollBaseSalary(employee, row), extra: row.extra, positionAllowance: row.posAllowance, gross: rowGross(employee, row), debtKTB: row.debtKTB, tax: row.tax, social: row.social, funeral: row.funeral, gsb: row.gsb, deduct: rowDeduct(row), net: rowNet(employee, row) }
        return values[tableSort.key]
      }
      return compareTableValues(value(left), value(right)) * (tableSort.direction === 'asc' ? 1 : -1)
    })
  }, [emps, search, dept.rows, tableSort])
  const toggleTableSort = (key: string) => setTableSort(current => ({ key, direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc' }))

  const exportExcel = () => exportPayrollWorkbookWithCustomItems({
    period,
    department: dept.department,
    entries: visibleEmployees.map(employee => { const row = dept.rows[employee.id] ?? makeDefaultRow(employee); return { employee: { ...employee, baseSalary: payrollBaseSalary(employee, row) }, row } }),
    payItemTypes,
  })

  const legacyExportExcel = () => {
    const escapeCell = (value: unknown) => String(value ?? '').replace(/[\t\r\n]/g, ' ')
    const columns = ['ลำดับ', 'ชื่อ-นามสกุล', 'ตำแหน่ง', 'ฐานเงินเดือน', 'เงินเพิ่ม', 'เงินประจำตำแหน่ง', 'รวมรายการรับ', 'ชำระหนี้ KTB', 'ภาษีหัก ณ ที่จ่าย', 'ประกันสังคม', 'ฌาปนกิจ', 'ธนาคารออมสิน', 'รวมรายการหัก', 'ยอดรับสุทธิ']
    const rows = visibleEmployees.map((employee, index) => {
      const row = dept.rows[employee.id] ?? makeDefaultRow(employee)
      return [index + 1, `${employee.title}${employee.firstName} ${employee.lastName}`, employee.position, employee.baseSalary, row.extra, row.posAllowance, rowGross(employee, row), row.debtKTB, row.tax, row.social, row.funeral, row.gsb, rowDeduct(row), rowNet(employee, row)]
    })
    const content = `\ufeff${[columns, ...rows].map(row => row.map(escapeCell).join('\t')).join('\n')}`
    const url = URL.createObjectURL(new Blob([content], { type: 'application/vnd.ms-excel;charset=utf-8' }))
    const anchor = document.createElement('a')
    anchor.href = url
    anchor.download = `payroll-${period.year}-${String(period.month).padStart(2, '0')}-${dept.department}.xls`
    anchor.click()
    URL.revokeObjectURL(url)
  }

  const printPayrollTable = () => {
    if (!printPayrollWithCustomItems({ period, department: dept.department, entries: visibleEmployees.map(employee => { const row = dept.rows[employee.id] ?? makeDefaultRow(employee); return { employee: { ...employee, baseSalary: payrollBaseSalary(employee, row) }, row } }), payItemTypes: printablePayItemTypes(dept, payItemTypes) })) {
      showToast('เบราว์เซอร์บล็อกหน้าต่างพิมพ์ กรุณาอนุญาต Pop-up', 'error')
    }
  }

  const legacyPrintPayrollTable = () => {
    const printWindow = window.open('', '_blank', 'width=1200,height=800')
    if (!printWindow) { showToast('เบราว์เซอร์บล็อกหน้าต่างพิมพ์ กรุณาอนุญาต Pop-up', 'error'); return }
    const escapeMarkup = (value: unknown) => String(value ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    const body = visibleEmployees.map((employee, index) => {
      const row = dept.rows[employee.id] ?? makeDefaultRow(employee)
      const values = [employee.baseSalary, row.extra, row.posAllowance, rowGross(employee, row), row.debtKTB, row.tax, row.social, row.funeral, row.gsb, rowDeduct(row), rowNet(employee, row)]
      return `<tr><td>${index + 1}</td><td>${escapeMarkup(`${employee.title}${employee.firstName} ${employee.lastName}`)}</td><td>${escapeMarkup(employee.position)}</td>${values.map(value => `<td class="num">${thb(value)}</td>`).join('')}</tr>`
    }).join('')
    printWindow.document.write(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>บัญชีรายละเอียดการจ่ายเงินเดือน</title><style>@page{size:A4 landscape;margin:10mm}body{font-family:Tahoma,sans-serif;color:#000;font-size:8pt}h1,h2,p{text-align:center;margin:0}h1{font-size:14pt}h2{font-size:11pt}.meta{margin:5mm 0}table{width:100%;border-collapse:collapse}th,td{border:.5pt solid #000;padding:3px}th{background:#eee;text-align:center}.num{text-align:right}tfoot td{font-weight:bold;background:#eee}</style></head><body><h1>เทศบาลเมืองตาคลี</h1><h2>บัญชีรายละเอียดการจ่ายเงินเดือน ประจำเดือน${escapeMarkup(periodLabel(period))}</h2><p>${escapeMarkup(dept.department)}</p><p class="meta">วันที่จ่าย ${escapeMarkup(new Date(period.payDate).toLocaleDateString('th-TH'))} · จำนวนพนักงาน ${visibleEmployees.length} คน</p><table><thead><tr><th>#</th><th>ชื่อ-นามสกุล</th><th>ตำแหน่ง</th><th>ฐานเงินเดือน</th><th>เงินเพิ่ม</th><th>เงินประจำตำแหน่ง</th><th>รวมรายการรับ</th><th>ชำระหนี้ KTB</th><th>ภาษี</th><th>ประกันสังคม</th><th>ฌาปนกิจ</th><th>ธ.ออมสิน</th><th>รวมรายการหัก</th><th>ยอดสุทธิ</th></tr></thead><tbody>${body}</tbody></table><script>window.addEventListener('load',()=>window.print())<\/script></body></html>`)
    printWindow.document.close()
  }

  const handleApprove = async () => {
    if (processingDecision) return
    setProcessingDecision(true)
    try {
      if (!dept.databaseId) throw new Error('ไม่พบรหัสรายการฝ่ายในฐานข้อมูล')
      await payrollBatchAction(dept.databaseId, reviewer ? 'review' : 'approve', dept.editVersion ?? 0)
      setPeriods(current => current.map(savedPeriod => savedPeriod.id !== period.id ? savedPeriod : {
        ...savedPeriod,
        depts: savedPeriod.depts.map(savedDept => savedDept.id === dept.id ? { ...savedDept, status: reviewer ? 'pending' : 'approved' } : savedDept),
      }))
      setShowApproveModal(false)
      showToast(reviewer ? 'ตรวจสอบและส่งต่อผู้บริหารแล้ว' : 'อนุมัติเรียบร้อยแล้ว และบันทึกสถานะอีเมลลงฐานข้อมูลแล้ว', 'success')
      setPage('dashboard')
      void reloadPayroll().catch(() => undefined)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'อนุมัติไม่สำเร็จ', 'error')
    } finally {
      setProcessingDecision(false)
    }
  }

  const handleReject = async () => {
    if (!rejectReason.trim()) return
    if (processingDecision) return
    setProcessingDecision(true)
    try {
      if (!dept.databaseId) throw new Error('ไม่พบรหัสรายการฝ่ายในฐานข้อมูล')
      await payrollBatchAction(dept.databaseId, 'reject', dept.editVersion ?? 0, rejectReason)
      setPeriods(current => current.map(savedPeriod => savedPeriod.id !== period.id ? savedPeriod : {
        ...savedPeriod,
        depts: savedPeriod.depts.map(savedDept => savedDept.id === dept.id ? { ...savedDept, status: 'rejected', rejectionReason: rejectReason } : savedDept),
      }))
      setShowRejectModal(false)
      showToast('ส่งกลับไปให้พนักงานฝ่ายธุรการแก้ไขแล้ว', 'error')
      setPage('dashboard')
      void reloadPayroll().catch(() => undefined)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'ส่งกลับแก้ไขไม่สำเร็จ', 'error')
    } finally {
      setProcessingDecision(false)
    }
  }

  const createRevision = async () => {
    if (!revisionType) { showToast('กรุณาเลือกประเภทการแก้ไข', 'error'); return }
    if (revisionReason.trim().length < 5) { showToast('กรุณาระบุเหตุผลการแก้ไขอย่างน้อย 5 ตัวอักษร', 'error'); return }
    if (!dept.databaseId) { showToast('ไม่พบรหัสรายการฝ่ายในฐานข้อมูล', 'error'); return }
    setCreatingRevision(true)
    try {
      await createPayrollRevision(dept.databaseId, revisionType, revisionReason.trim())
      await reloadPayroll()
      setShowRevisionModal(false)
      showToast('สร้างฉบับแก้ไขเพิ่มเติมแล้ว', 'success')
      setPage('dept-table')
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'สร้างฉบับแก้ไขไม่สำเร็จ', 'error')
    } finally {
      setCreatingRevision(false)
    }
  }

  const openHistory = async () => {
    if (!dept.databaseId) return
    setHistoryOpen(true)
    setHistoryError('')
    setHistoryLoading(true)
    try {
      const records = await getPayrollBatchHistory(dept.databaseId)
      setHistoryBatches(records.map(record => mapPayrollHistoryBatch(record, period)))
    } catch (error) {
      setHistoryError(error instanceof Error ? error.message : 'ไม่สามารถโหลดประวัติฉบับเงินเดือนได้')
    } finally {
      setHistoryLoading(false)
    }
  }

  const openChangeNotes = async () => {
    if (!dept.databaseId) return
    setNoteOpen(true)
    setChangeNotesLoading(true)
    try {
      const result = await getPayrollChangeNotes(dept.databaseId)
      setChangeNotes(result.notes)
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'โหลดรายการแก้ไขไม่สำเร็จ', 'error')
    } finally {
      setChangeNotesLoading(false)
    }
  }

  if (historicBatch) {
    return <HistoricPayrollView period={period} dept={historicBatch} payItemTypes={payItemTypes} versions={historyBatches} currentBatchId={dept.databaseId} onSelectVersion={setHistoricBatch} onBack={() => setHistoricBatch(null)} />
  }

  return (
    <div className="anim">
      <PageHeader
        title={dept.department}
        subtitle={`${periodLabel(period)} · ส่งโดย ${dept.submittedBy ?? '–'} · ${dept.submittedAt ? formatBuddhistDate(dept.submittedAt) : ''}`}
        breadcrumb={<Crumb items={[{ label: 'หน้าหลัก', onClick: () => setPage('dashboard') }, { label: dept.department }]} />}
        actions={(reviewer && dept.status === 'review_pending') || (dept.status === 'pending' && canApprovePayroll) ? (
          <>
            <button className="btn btn-danger" onClick={() => setShowRejectModal(true)}>↩ ส่งกลับแก้ไข</button>
            <button className="btn btn-approve" onClick={() => setShowApproveModal(true)}>{reviewer ? '✓ ตรวจสอบและส่งต่อ' : '✓ อนุมัติ'}</button>
          </>
        ) : (dept.status === 'approved' || dept.status === 'closed') && canManagePayroll ? (
          <div className="flex items-center gap-2"><StatusBadge s={dept.status} /><button className="btn btn-secondary" onClick={() => { setRevisionType(''); setRevisionReason(''); setShowRevisionModal(true) }}>✏️ แก้ไขเพิ่มเติม</button></div>
        ) : <StatusBadge s={dept.status} />}
      />

      <PayrollApprovalSteps status={dept.status} reviewedBy={dept.reviewedBy} reviewedAt={dept.reviewedAt} />
      {(dept.revisionNumber ?? 0) > 0 && (
        <div style={{ background: '#F6F3FF', border: '1px solid #D9CBFF', borderRadius: 'var(--radius-sm)', padding: '12px 16px', marginBottom: 16, fontSize: 13, color: '#4D3A78', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 14, flexWrap: 'wrap' }}>
          <div><strong>ฉบับแก้ไขเพิ่มเติม ครั้งที่ {dept.revisionNumber}</strong>
            {dept.revisionType ? <> · {dept.revisionType}</> : null}
            {dept.revisionReason ? <><br />เหตุผล: {dept.revisionReason}</> : null}
            {dept.revisionCreatedBy ? <> · สร้างโดย {dept.revisionCreatedBy}</> : null}
          </div>
        </div>
      )}

      <div className="card" style={{ padding: '12px 14px', marginBottom: 16 }}>
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 flex-wrap" style={{ flex: 1 }}>
            <input className="inp" style={{ maxWidth: 300 }} value={search} onChange={event => setSearch(event.target.value)} placeholder="🔍 ค้นหาชื่อพนักงาน" />
            <span style={{ fontSize: 12.5, color: 'var(--text-muted)' }}>{visibleEmployees.length} รายการ</span>
          </div>
          <div className="flex items-center gap-2 flex-wrap">
            <button className="btn btn-secondary" aria-busy={historyLoading} disabled={historyLoading} onClick={() => void openHistory()}>
              <BusyLabel busy={historyLoading} label="กำลังโหลด…">🗂️ ดูประวัติฉบับก่อน</BusyLabel>
            </button>
            <button className="btn btn-secondary" onClick={printPayrollTable}>🖨️ พิมพ์ตาราง</button>
            <button className="btn btn-secondary" onClick={exportExcel}>📥 ส่งออก Excel</button>
          </div>
        </div>
      </div>

      <div className="payroll-period-meta">
        <span>📅 วันที่จ่าย {formatBuddhistDate(period.payDate)}</span>
        <span>👥 {emps.length} คน</span>
        <span>🕘 แก้ไขล่าสุดโดย {dept.lastEditedBy ?? dept.submittedBy ?? '–'} · {formatBuddhistDateTime(dept.lastEditedAt ?? dept.updatedAt)}</span>
        <button className="btn btn-ghost btn-sm" aria-busy={changeNotesLoading} onClick={() => void openChangeNotes()}><BusyLabel busy={changeNotesLoading} label="กำลังโหลด…">📒 Note</BusyLabel></button>
        <StatusBadge s={dept.status} />
      </div>

      {/* Read-only table */}
      <div className="card" style={{ padding: 0, overflow: 'auto', maxHeight: 'calc(100vh - 320px)' }}>
        <table className="tbl payroll-detail-table" style={{ minWidth: 1200 }}>
          <thead>
            <tr>
              <th colSpan={5} className="th-group th-group-emp">ข้อมูลพนักงาน</th>
              <th colSpan={3 + customIncomeColumns.length} className="th-group th-group-income">รายการรับ</th>
              <th colSpan={6 + customDeductionColumns.length} className="th-group th-group-deduct">รายการหัก</th>
              <th colSpan={1} className="th-group th-group-net">ยอดรับสุทธิ</th>
            </tr>
            <tr>
              <th className="th-emp">ลำดับ</th>
              <SortableTh label="ชื่อ–นามสกุล" sortKey="name" activeKey={tableSort.key} direction={tableSort.direction} onSort={toggleTableSort} className="th-emp" />
              <SortableTh label="ตำแหน่ง" sortKey="position" activeKey={tableSort.key} direction={tableSort.direction} onSort={toggleTableSort} className="th-emp" />
              <SortableTh label="ประเภทพนักงาน" sortKey="employeeType" activeKey={tableSort.key} direction={tableSort.direction} onSort={toggleTableSort} className="th-emp" />
              <SortableTh label="เงินเดือน" sortKey="salary" activeKey={tableSort.key} direction={tableSort.direction} onSort={toggleTableSort} align="right" className="th-emp" />
              <SortableTh label="เงินเพิ่ม/ค่าตอบแทน" sortKey="extra" activeKey={tableSort.key} direction={tableSort.direction} onSort={toggleTableSort} align="right" className="th-income" />
              <SortableTh label="เงินประจำตำแหน่ง" sortKey="positionAllowance" activeKey={tableSort.key} direction={tableSort.direction} onSort={toggleTableSort} align="right" className="th-income" />
              {customIncomeColumns.map(item => <th key={item.code} className="th-income" style={{ textAlign: 'right' }}>{item.name}</th>)}
              <SortableTh label="รวมรายการรับ" sortKey="gross" activeKey={tableSort.key} direction={tableSort.direction} onSort={toggleTableSort} align="right" className="th-income" />
              <SortableTh label="เพื่อชำระหนี้ธนาคารกรุงไทย" sortKey="debtKTB" activeKey={tableSort.key} direction={tableSort.direction} onSort={toggleTableSort} align="right" className="th-deduct" />
              <SortableTh label="ภาษีหัก ณ ที่จ่าย" sortKey="tax" activeKey={tableSort.key} direction={tableSort.direction} onSort={toggleTableSort} align="right" className="th-deduct" />
              <SortableTh label="ประกันสังคม" sortKey="social" activeKey={tableSort.key} direction={tableSort.direction} onSort={toggleTableSort} align="right" className="th-deduct" />
              <SortableTh label="ฌาปนกิจ" sortKey="funeral" activeKey={tableSort.key} direction={tableSort.direction} onSort={toggleTableSort} align="right" className="th-deduct" />
              <SortableTh label="ธนาคารออมสิน สาขาตาคลี" sortKey="gsb" activeKey={tableSort.key} direction={tableSort.direction} onSort={toggleTableSort} align="right" className="th-deduct" />
              {customDeductionColumns.map(item => <th key={item.code} className="th-deduct" style={{ textAlign: 'right' }}>{item.name}</th>)}
              <SortableTh label="รวมรายการหัก" sortKey="deduct" activeKey={tableSort.key} direction={tableSort.direction} onSort={toggleTableSort} align="right" className="th-deduct" />
              <SortableTh label="ยอดรับสุทธิ" sortKey="net" activeKey={tableSort.key} direction={tableSort.direction} onSort={toggleTableSort} align="right" className="th-net" />
            </tr>
          </thead>
          <tbody>
            {visibleEmployees.map((e, idx) => {
              const r = dept.rows[e.id] ?? makeDefaultRow(e)
              const g = rowGross(e, r), d = rowDeduct(r), n = rowNet(e, r)
              return (
                <tr key={e.id}>
                  <td className="readonly" style={{ textAlign: 'center', color: 'var(--text-muted)', fontSize: 12 }}>{idx + 1}</td>
                  <td style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>{e.title}{e.firstName} {e.lastName}</td>
                  <td className="readonly" style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{e.position}</td>
                  <td className="readonly" style={{ fontSize: 12.5, color: 'var(--text-secondary)', whiteSpace: 'nowrap' }}>{e.employeeType ?? '–'}</td>
                  <td className="num readonly">{thb(payrollBaseSalary(e, r))}</td>
                  <td className="num readonly">{thb(r.extra)}</td>
                  <td className="num readonly">{thb(r.posAllowance)}</td>
                  {customIncomeColumns.map(item => <td key={item.code} className="num readonly">{thb(r.customIncome?.[item.code] ?? 0)}</td>)}
                  <td className="num total" style={{ background: '#F0FDF4', color: '#15803D' }}>{thb(g)}</td>
                  <td className="num readonly">{thb(r.debtKTB)}</td>
                  <td className="num readonly">{thb(r.tax)}</td>
                  <td className="num readonly">{thb(r.social)}</td>
                  <td className="num readonly">{thb(r.funeral)}</td>
                  <td className="num readonly">{thb(r.gsb)}</td>
                  {customDeductionColumns.map(item => <td key={item.code} className="num readonly">{thb(r.customDeduction?.[item.code] ?? 0)}</td>)}
                  <td className="num total" style={{ background: '#FFF8F6', color: '#B91C1C' }}>{thb(d)}</td>
                  <td className="num total" style={{ background: '#F5F3FF', color: 'var(--purple-600)', fontFamily: 'var(--font-display)' }}>{thb(n)}</td>
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr>
              <td colSpan={4} style={{ fontWeight: 700 }}>รวมทั้งสิ้น</td>
              <td className="num">{thb(t.totalBase)}</td>
              <td className="num">{thb(t.totalExtra)}</td>
              <td className="num">{thb(t.totalPos)}</td>
              {customIncomeColumns.map(item => <td key={item.code} className="num">{thb(item.total)}</td>)}
              <td className="num" style={{ color: '#15803D' }}>{thb(t.totalGross)}</td>
              <td className="num">{thb(t.totalDebtKTB)}</td>
              <td className="num">{thb(t.totalTax)}</td>
              <td className="num">{thb(t.totalSocial)}</td>
              <td className="num">{thb(t.totalFuneral)}</td>
              <td className="num">{thb(t.totalGSB)}</td>
              {customDeductionColumns.map(item => <td key={item.code} className="num">{thb(item.total)}</td>)}
              <td className="num" style={{ color: '#B91C1C' }}>{thb(t.totalDeduct)}</td>
              <td className="num" style={{ color: 'var(--purple-600)' }}>{thb(t.totalNet)}</td>
            </tr>
          </tfoot>
        </table>
      </div>

      {/* Approve modal */}
      {showApproveModal && (
        <Modal title={reviewer ? 'ยืนยันการส่งต่อผู้บริหาร' : 'ยืนยันการอนุมัติข้อมูลเงินเดือน'} onClose={() => setShowApproveModal(false)}>
          <div className="flex flex-col gap-4">
            <div style={{ background: '#F0FDF4', border: '1px solid #86EFAC', borderRadius: 12, padding: 16 }}>
              {[['ฝ่าย', dept.department], ['รอบเงินเดือน', periodLabel(period)], ['จำนวนพนักงาน', `${t.count} คน`], ['ยอดรับสุทธิรวม', `${thb(t.totalNet)} บาท`]]
                .map(([k, v]) => (
                  <div key={k} className="flex justify-between py-1.5" style={{ borderBottom: '1px solid rgba(0,0,0,0.05)' }}>
                    <span style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{k}</span>
                    <span style={{ fontSize: 13, fontWeight: 600 }}>{v}</span>
                  </div>
                ))}
            </div>
            <div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>{reviewer ? 'ยืนยันว่าตรวจสอบข้อมูลแล้วและส่งต่อให้ผู้บริหารพิจารณา? ขั้นตอนนี้ยังไม่ใช่การอนุมัติ' : 'ยืนยันการอนุมัติข้อมูลเงินเดือนของฝ่ายนี้หรือไม่? หลังอนุมัติ ให้ไปกดส่งสลิปที่หน้า “สถานะการส่งอีเมล” (ระบบยังไม่ส่งอีเมลอัตโนมัติ)'}</div>
            {!reviewer && dept.submittedById === currentUserId && <div style={{ background: '#FFF8E8', border: '1px solid #E9C96B', borderRadius: 10, padding: '11px 13px', color: '#815400', fontSize: 13, lineHeight: 1.6 }}><strong>คุณเป็นผู้จัดทำและผู้อนุมัติรายการนี้</strong><br />ระบบจะบันทึกข้อมูลดังกล่าวไว้ในประวัติการทำรายการ</div>}
            <div className="flex gap-3 justify-end">
              <button className="btn btn-secondary" disabled={processingDecision} onClick={() => setShowApproveModal(false)}>ยกเลิก</button>
              <button className="btn btn-approve" aria-busy={processingDecision} disabled={processingDecision} onClick={handleApprove}><BusyLabel busy={processingDecision} label="กำลังดำเนินการ…">{reviewer ? 'ยืนยันส่งต่อ' : '✓ ยืนยันอนุมัติ'}</BusyLabel></button>
            </div>
          </div>
        </Modal>
      )}

      {/* Reject modal */}
      {showRejectModal && (
        <Modal title="ส่งกลับแก้ไขข้อมูลเงินเดือน" onClose={() => setShowRejectModal(false)}>
          <div className="flex flex-col gap-4">
            <div style={{ fontSize: 13.5, color: 'var(--text-secondary)' }}>
              ฝ่าย: <strong style={{ color: '#1A1A1A' }}>{dept.department}</strong> · รอบ: <strong style={{ color: '#1A1A1A' }}>{periodLabel(period)}</strong>
            </div>
            <div>
              <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6 }}>เหตุผลที่ไม่อนุมัติ <span style={{ color: 'red' }}>*</span></label>
              <textarea className="inp" rows={4} style={{ resize: 'none' }} placeholder="กรุณาระบุเหตุผลที่ชัดเจน..." value={rejectReason} onChange={e => setRejectReason(e.target.value)} />
              <div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 4 }}>{rejectReason.length} ตัวอักษร · เหตุผลจะถูกส่งกลับไปให้พนักงานฝ่ายธุรการแก้ไข</div>
            </div>
            <div className="flex gap-3 justify-end">
              <button className="btn btn-secondary" disabled={processingDecision} onClick={() => setShowRejectModal(false)}>ยกเลิก</button>
              <button className="btn btn-danger" aria-busy={processingDecision} onClick={handleReject} disabled={!rejectReason.trim() || processingDecision}><BusyLabel busy={processingDecision} label="กำลังส่งกลับ…">✕ ยืนยันไม่อนุมัติ</BusyLabel></button>
            </div>
          </div>
        </Modal>
      )}
      {showRevisionModal && <Modal title="แก้ไขเพิ่มเติมหลังอนุมัติ" onClose={() => !creatingRevision && setShowRevisionModal(false)}><div className="flex flex-col gap-4"><div style={{ background: '#F6F3FF', borderRadius: 10, padding: 13, fontSize: 13, lineHeight: 1.65 }}>ระบบจะสร้างฉบับแก้ไขใหม่เฉพาะ <strong>{dept.department}</strong> ของรอบ <strong>{periodLabel(period)}</strong> โดยเก็บฉบับที่อนุมัติแล้วไว้เป็นประวัติ</div><FormField label="ประเภทการแก้ไข" required><AppSelect className="inp" value={revisionType} onChange={event => setRevisionType(event.target.value)}><option value="">เลือกประเภทการแก้ไข</option><option>เพิ่มพนักงานกลางเดือน</option><option>แก้ไขรายการรับหรือรายการหัก</option><option>พนักงานลาออกหรือปรับยอดสุดท้าย</option><option>อื่น ๆ</option></AppSelect></FormField><FormField label="เหตุผลการแก้ไข" required><textarea className="inp" rows={3} value={revisionReason} onChange={event => setRevisionReason(event.target.value)} placeholder="ระบุเหตุผลอย่างน้อย 5 ตัวอักษร" /></FormField><div className="flex justify-end gap-3"><button className="btn btn-secondary" disabled={creatingRevision} onClick={() => setShowRevisionModal(false)}>ยกเลิก</button><button className="btn btn-primary" aria-busy={creatingRevision} disabled={creatingRevision} onClick={() => void createRevision()}><BusyLabel busy={creatingRevision} label="กำลังสร้าง…">สร้างฉบับแก้ไข</BusyLabel></button></div></div></Modal>}

      {historyOpen && createPortal(
        <div style={{ position: 'fixed', inset: 0, zIndex: 70, display: 'flex', justifyContent: 'flex-end', background: 'rgba(28, 21, 46, 0.22)' }} onMouseDown={() => setHistoryOpen(false)}>
          <aside role="dialog" aria-modal="true" aria-label="ประวัติฉบับเงินเดือน" onMouseDown={event => event.stopPropagation()} style={{ width: 'min(390px, 100%)', height: '100%', background: '#FFFFFF', boxShadow: '-14px 0 36px rgba(36, 25, 66, 0.18)', padding: 22, overflowY: 'auto' }}>
            <div className="flex justify-between items-start gap-3" style={{ paddingBottom: 15, borderBottom: '1px solid var(--border)' }}>
              <div><div style={{ fontFamily: 'var(--font-display)', fontSize: 18, fontWeight: 700 }}>ประวัติฉบับเงินเดือน</div><div style={{ marginTop: 3, color: 'var(--text-secondary)', fontSize: 12.5 }}>{dept.department} · {periodLabel(period)}</div></div>
              <button className="btn btn-ghost btn-sm" aria-label="ปิด" onClick={() => setHistoryOpen(false)}>✕</button>
            </div>
            {historyLoading ? <div className="flex items-center gap-2" style={{ padding: '26px 0', color: 'var(--purple-600)', fontSize: 13, fontWeight: 600 }}><span className="btn-spinner" />กำลังโหลดประวัติ…</div>
              : historyError ? <div style={{ padding: '22px 0', color: '#B42318', fontSize: 13 }}>{historyError}</div>
              : <div style={{ position: 'relative', marginTop: 20, paddingLeft: 25 }}>
                <div style={{ position: 'absolute', left: 6, top: 7, bottom: 23, width: 2, background: '#E3DDF7' }} />
                {historyBatches.map(batch => {
                  const isCurrent = batch.databaseId === dept.databaseId
                  const isOldVersion = !isCurrent
                  return <div key={batch.id} style={{ position: 'relative', paddingBottom: 18 }}>
                    <span style={{ position: 'absolute', left: -23, top: 6, width: 12, height: 12, borderRadius: '50%', border: `3px solid ${isCurrent ? '#7651DC' : '#A8A5B3'}`, background: '#FFF' }} />
                    <div style={{ border: `1px solid ${isCurrent ? '#D6C7FF' : '#E5E3EB'}`, background: isCurrent ? '#F7F4FF' : '#FFF', borderRadius: 10, padding: 12 }}>
                      <div className="flex justify-between gap-2"><strong style={{ fontSize: 13 }}>{isCurrent ? `ฉบับปัจจุบัน · ครั้งที่ ${batch.revisionNumber ?? 0}` : batch.revisionNumber ? `ฉบับแก้ไข ครั้งที่ ${batch.revisionNumber}` : 'ฉบับเดิม · รอบปกติ'}</strong><StatusBadge s={batch.status} /></div>
                      {batch.revisionType && <div style={{ marginTop: 7, fontSize: 12, color: 'var(--text-secondary)' }}>{batch.revisionType}</div>}
                      {batch.revisionReason && <div style={{ marginTop: 3, fontSize: 12, color: 'var(--text-secondary)' }}>เหตุผล: {batch.revisionReason}</div>}
                      <div style={{ marginTop: 7, fontSize: 11.5, color: 'var(--text-muted)' }}>{batch.approvedAt ? `อนุมัติ ${formatBuddhistDateTime(batch.approvedAt)}` : `สร้าง ${formatBuddhistDateTime(batch.updatedAt)}`}</div>
                      {isOldVersion && <button className="btn btn-secondary btn-sm" style={{ width: '100%', marginTop: 10 }} onClick={() => { setHistoricBatch(batch); setHistoryOpen(false) }}>ดูตารางฉบับนี้</button>}
                    </div>
                  </div>
                })}
              </div>}
          </aside>
        </div>, document.body
      )}

      {noteOpen && createPortal(
        <div style={{ position: 'fixed', inset: 0, zIndex: 70, display: 'flex', justifyContent: 'flex-end', background: 'rgba(28, 21, 46, 0.22)' }} onMouseDown={() => setNoteOpen(false)}>
          <aside role="dialog" aria-modal="true" aria-label="บันทึกการแก้ไข" onMouseDown={event => event.stopPropagation()} style={{ width: 'min(470px, 100%)', height: '100%', background: '#FFFFFF', boxShadow: '-14px 0 36px rgba(36, 25, 66, 0.18)', padding: 22, overflowY: 'auto' }}>
            <div className="flex justify-between items-start gap-3" style={{ paddingBottom: 15, borderBottom: '1px solid var(--border)' }}><div><div style={{ fontFamily: 'var(--font-display)', fontSize: 18, fontWeight: 700 }}>📒 Note การแก้ไข</div><div style={{ marginTop: 3, color: 'var(--text-secondary)', fontSize: 12.5 }}>{dept.department} · {periodLabel(period)}</div></div><button className="btn btn-ghost btn-sm" onClick={() => setNoteOpen(false)}>✕</button></div>
            {changeNotesLoading ? <div className="flex items-center gap-2" style={{ padding: '26px 0', color: 'var(--purple-600)', fontSize: 13, fontWeight: 600 }}><span className="btn-spinner" />กำลังโหลดรายการแก้ไข…</div>
              : changeNotes.length === 0 ? <div style={{ padding: '30px 8px', textAlign: 'center', color: 'var(--text-muted)', fontSize: 13 }}>ยังไม่มีรายการแก้ไข</div>
              : <div className="flex flex-col gap-3" style={{ marginTop: 16 }}>{changeNotes.map((note, index) => {
                const employeeName = note.employee_name ?? 'พนักงาน'
                const membershipText = note.field_code === '__EMPLOYEE_ADDED__'
                  ? `เพิ่ม ${employeeName} เข้าตาราง`
                  : note.field_code === '__EMPLOYEE_REMOVED__'
                  ? `นำ ${employeeName} ออกจากตาราง`
                  : null
                return <div key={`${note.id ?? index}`} style={{ border: '1px solid #E5E3EB', borderRadius: 12, padding: 13 }}><strong style={{ fontSize: 13 }}>{membershipText ?? employeeName}</strong>{!membershipText && <><div style={{ marginTop: 5, fontSize: 12.5 }}><strong>{PAYROLL_FIELD_LABELS[note.field_code] ?? note.field_code}</strong> · {thb(Number(note.old_value))} → {thb(Number(note.new_value))}</div><div style={{ marginTop: 5, color: 'var(--text-secondary)', fontSize: 12.5 }}>เหตุผล: {note.reason}</div></>}<div style={{ marginTop: 7, color: 'var(--text-muted)', fontSize: 11.5 }}>ผู้แก้ไข: {note.changed_by_name ?? '–'} · {note.changed_at ? formatBuddhistDateTime(note.changed_at) : '–'}</div></div>
              })}</div>}
          </aside>
        </div>, document.body
      )}
    </div>
  )
}

function HistoricPayrollView({ period, dept, payItemTypes, versions, currentBatchId, onSelectVersion, onBack, onRestore, restoring = false }: { period: PayrollPeriod; dept: DeptPayroll; payItemTypes: PayItemType[]; versions: DeptPayroll[]; currentBatchId?: number; onSelectVersion: (version: DeptPayroll) => void; onBack: () => void; onRestore?: () => Promise<void>; restoring?: boolean }) {
  const [showRestoreConfirm, setShowRestoreConfirm] = useState(false)
  const employees = useMemo(() => deptEmps(dept), [dept])
  const totals = useMemo(() => deptTotals(dept), [dept])
  const customIncomeColumns = usedCustomPayItems(dept, payItemTypes, 'customIncome')
  const customDeductionColumns = usedCustomPayItems(dept, payItemTypes, 'customDeduction')
  const entries = employees.map(employee => { const row = dept.rows[employee.id] ?? makeDefaultRow(employee); return { employee: { ...employee, baseSalary: payrollBaseSalary(employee, row) }, row } })
  const selectedVersionLabel = (dept.revisionNumber ?? 0) === 0 ? 'ฉบับเดิม · รอบปกติ' : `ฉบับแก้ไข ครั้งที่ ${dept.revisionNumber}`
  const print = () => {
    if (!printPayrollWithCustomItems({ period, department: dept.department, entries, payItemTypes: printablePayItemTypes(dept, payItemTypes) })) window.alert('เบราว์เซอร์บล็อกหน้าต่างพิมพ์ กรุณาอนุญาต Pop-up')
  }
  return <div className="anim" style={{ paddingRight: 330 }}>
    <button type="button" onClick={onBack} style={{ border: 0, background: 'transparent', color: '#4A3A78', cursor: 'pointer', fontSize: 14, fontWeight: 700, padding: '2px 0', display: 'inline-flex', alignItems: 'center', gap: 6, marginBottom: 14 }}><span style={{ fontSize: 20, lineHeight: 1 }}>←</span>กลับไปฉบับปัจจุบัน</button>
    <PageHeader title={`${dept.department} · ${selectedVersionLabel}`} subtitle={`${periodLabel(period)} · ${dept.approvedAt ? `อนุมัติเมื่อ ${formatBuddhistDateTime(dept.approvedAt)}` : `สร้างเมื่อ ${formatBuddhistDateTime(dept.updatedAt)}`}`} breadcrumb={<Crumb items={[{ label: 'รอบเงินเดือน' }, { label: 'ประวัติฉบับเงินเดือน' }]} />} actions={<div className="flex items-center gap-2">{onRestore && <button className="btn btn-primary" aria-busy={restoring} disabled={restoring} onClick={() => setShowRestoreConfirm(true)}><BusyLabel busy={restoring} label="กำลังกู้คืน…">กู้คืนฉบับนี้</BusyLabel></button>}<StatusBadge s={dept.status} /></div>} />
    <div style={{ background: '#F6F3FF', border: '1px solid #D9CBFF', borderRadius: 'var(--radius-sm)', padding: '12px 16px', marginBottom: 16, fontSize: 13, color: '#4D3A78' }}><strong>{(dept.revisionNumber ?? 0) === 0 ? 'รอบปกติ (ฉบับเดิม)' : `ฉบับแก้ไขเพิ่มเติม ครั้งที่ ${dept.revisionNumber}`}</strong><br />ข้อมูลฉบับนี้เป็นประวัติ เปิดดู พิมพ์ และส่งออกได้เท่านั้น ไม่สามารถแก้ไขได้</div>
    <div className="card" style={{ padding: '12px 14px', marginBottom: 16 }}><div className="flex justify-between items-center gap-3 flex-wrap"><span style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>👥 {employees.length} คน · ข้อมูล ณ เวลาของฉบับนี้</span><div className="flex gap-2"><button className="btn btn-secondary" onClick={print}>🖨️ พิมพ์ตาราง</button><button className="btn btn-secondary" onClick={() => exportPayrollWorkbookWithCustomItems({ period, department: dept.department, entries, payItemTypes })}>📥 ส่งออก Excel</button></div></div></div>
    <div className="card" style={{ padding: 0, overflow: 'auto', maxHeight: 'calc(100vh - 310px)' }}><table className="tbl payroll-detail-table" style={{ minWidth: 1200 }}><thead><tr><th colSpan={5} className="th-group th-group-emp">ข้อมูลพนักงาน</th><th colSpan={3 + customIncomeColumns.length} className="th-group th-group-income">รายการรับ</th><th colSpan={6 + customDeductionColumns.length} className="th-group th-group-deduct">รายการหัก</th><th className="th-group th-group-net">ยอดรับสุทธิ</th></tr><tr><th className="th-emp">#</th><th className="th-emp">รหัส</th><th className="th-emp">ชื่อ–นามสกุล</th><th className="th-emp">ตำแหน่ง</th><th className="th-emp" style={{ textAlign: 'right' }}>ฐานเงินเดือน</th><th className="th-income" style={{ textAlign: 'right' }}>เงินเพิ่ม</th><th className="th-income" style={{ textAlign: 'right' }}>เงินประจำตำแหน่ง</th>{customIncomeColumns.map(item => <th key={item.code} className="th-income" style={{ textAlign: 'right' }}>{item.name}</th>)}<th className="th-income" style={{ textAlign: 'right' }}>รวมรายการรับ</th><th className="th-deduct" style={{ textAlign: 'right' }}>ชำระหนี้ KTB</th><th className="th-deduct" style={{ textAlign: 'right' }}>ภาษีหัก ณ ที่จ่าย</th><th className="th-deduct" style={{ textAlign: 'right' }}>ประกันสังคม</th><th className="th-deduct" style={{ textAlign: 'right' }}>ฌาปนกิจ</th><th className="th-deduct" style={{ textAlign: 'right' }}>ธนาคารออมสิน</th>{customDeductionColumns.map(item => <th key={item.code} className="th-deduct" style={{ textAlign: 'right' }}>{item.name}</th>)}<th className="th-deduct" style={{ textAlign: 'right' }}>รวมรายการหัก</th><th className="th-net" style={{ textAlign: 'right' }}>ยอดรับสุทธิ</th></tr></thead><tbody>{employees.map((employee, index) => { const row = dept.rows[employee.id] ?? makeDefaultRow(employee); return <tr key={employee.id}><td className="readonly" style={{ textAlign: 'center' }}>{index + 1}</td><td className="readonly">{employee.id}</td><td style={{ fontWeight: 500, whiteSpace: 'nowrap' }}>{employee.title}{employee.firstName} {employee.lastName}</td><td className="readonly">{employee.position}</td><td className="num readonly">{thb(payrollBaseSalary(employee, row))}</td><td className="num readonly">{thb(row.extra)}</td><td className="num readonly">{thb(row.posAllowance)}</td>{customIncomeColumns.map(item => <td key={item.code} className="num readonly">{thb(row.customIncome?.[item.code] ?? 0)}</td>)}<td className="num total" style={{ background: '#F0FDF4', color: '#15803D' }}>{thb(rowGross(employee, row))}</td><td className="num readonly">{thb(row.debtKTB)}</td><td className="num readonly">{thb(row.tax)}</td><td className="num readonly">{thb(row.social)}</td><td className="num readonly">{thb(row.funeral)}</td><td className="num readonly">{thb(row.gsb)}</td>{customDeductionColumns.map(item => <td key={item.code} className="num readonly">{thb(row.customDeduction?.[item.code] ?? 0)}</td>)}<td className="num total" style={{ background: '#FFF8F6', color: '#B91C1C' }}>{thb(rowDeduct(row))}</td><td className="num total" style={{ background: '#F5F3FF', color: 'var(--purple-600)' }}>{thb(rowNet(employee, row))}</td></tr> })}</tbody><tfoot><tr><td colSpan={4} style={{ fontWeight: 700 }}>รวมทั้งสิ้น</td><td className="num">{thb(totals.totalBase)}</td><td className="num">{thb(totals.totalExtra)}</td><td className="num">{thb(totals.totalPos)}</td>{customIncomeColumns.map(item => <td key={item.code} className="num">{thb(item.total)}</td>)}<td className="num" style={{ color: '#15803D' }}>{thb(totals.totalGross)}</td><td className="num">{thb(totals.totalDebtKTB)}</td><td className="num">{thb(totals.totalTax)}</td><td className="num">{thb(totals.totalSocial)}</td><td className="num">{thb(totals.totalFuneral)}</td><td className="num">{thb(totals.totalGSB)}</td>{customDeductionColumns.map(item => <td key={item.code} className="num">{thb(item.total)}</td>)}<td className="num" style={{ color: '#B91C1C' }}>{thb(totals.totalDeduct)}</td><td className="num" style={{ color: 'var(--purple-600)' }}>{thb(totals.totalNet)}</td></tr></tfoot></table></div>
    {showRestoreConfirm && onRestore && <Modal title="ยืนยันการกู้คืนฉบับนี้" onClose={() => !restoring && setShowRestoreConfirm(false)}><div className="flex flex-col gap-4"><div style={{ background: '#F6F3FF', border: '1px solid #D9CBFF', borderRadius: 12, padding: 15, color: '#4D3A78', fontSize: 13.5, lineHeight: 1.7 }}><strong>{(dept.revisionNumber ?? 0) === 0 ? 'รอบปกติ (ฉบับเดิม)' : `ฉบับแก้ไข ครั้งที่ ${dept.revisionNumber}`}</strong><br />ระบบจะคัดลอกข้อมูลฉบับนี้กลับมาเป็นฉบับร่างล่าสุด โดยไม่ลบฉบับปัจจุบันหรือประวัติเดิม</div><div style={{ fontSize: 13, color: 'var(--text-secondary)', lineHeight: 1.65 }}>หลังจากกู้คืนแล้ว ต้องตรวจสอบข้อมูลและส่งให้ผู้บริหารอนุมัติใหม่อีกครั้ง</div><div className="flex justify-end gap-3"><button className="btn btn-secondary" disabled={restoring} onClick={() => setShowRestoreConfirm(false)}>ยกเลิก</button><button className="btn btn-primary" aria-busy={restoring} disabled={restoring} onClick={() => void onRestore()}><BusyLabel busy={restoring} label="กำลังกู้คืน…">ยืนยันกู้คืนฉบับนี้</BusyLabel></button></div></div></Modal>}
    <aside aria-label="ประวัติฉบับเงินเดือน" style={{ position: 'fixed', right: 0, top: 56, bottom: 0, width: 310, padding: '22px 16px', overflowY: 'auto', background: '#F7F7FB', borderLeft: '1px solid #E3DFEB', zIndex: 18 }}>
      <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 17 }}>ประวัติฉบับเงินเดือน</div>
      <div style={{ marginTop: 3, color: 'var(--text-muted)', fontSize: 12 }}>{dept.department} · {periodLabel(period)}</div>
      <div className="flex flex-col gap-2" style={{ marginTop: 18 }}>
        {versions.map(version => {
          const selected = version.databaseId === dept.databaseId
          const current = version.databaseId === currentBatchId
          return <button key={version.id} type="button" onClick={() => current ? onBack() : onSelectVersion(version)} style={{ border: selected ? '1px solid #BFAAFF' : '1px solid transparent', background: selected ? '#FFFFFF' : 'transparent', borderRadius: 12, padding: '12px 13px', textAlign: 'left', cursor: 'pointer', boxShadow: selected ? '0 4px 14px rgba(70,48,120,.08)' : 'none' }}>
            <div style={{ fontWeight: 700, fontSize: 13 }}>{current ? 'ฉบับปัจจุบัน' : (version.revisionNumber ? 'ฉบับแก้ไข ครั้งที่ ' + version.revisionNumber : 'ฉบับเดิม · รอบปกติ')}</div>
            <div style={{ marginTop: 4, color: 'var(--text-muted)', fontSize: 11.5 }}>{version.approvedAt ? formatBuddhistDateTime(version.approvedAt) : formatBuddhistDateTime(version.updatedAt)}</div>
            {version.revisionCreatedBy && <div style={{ marginTop: 3, color: '#6B6480', fontSize: 11 }}>โดย {version.revisionCreatedBy}</div>}
          </button>
        })}
      </div>
    </aside>
  </div>
}

// ─── Employees ────────────────────────────────────────────────────────────────

const exportEmployeesExcel = async (employees: DatabaseEmployee[], departmentById: Map<number, string>, positionById: Map<number, string>, statusLabel: Record<DatabaseEmployee['status'], string>) => {
  const ExcelJS = (await import('exceljs')).default
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'PayFlow'
  const sheet = workbook.addWorksheet('ข้อมูลพนักงาน')
  const headers = ['ลำดับ', 'ชื่อ-นามสกุล', 'ตำแหน่ง', 'ฝ่าย', 'หน่วยงาน', 'ฐานเงินเดือน', 'อีเมล', 'สถานะ']
  const border = { top: { style: 'thin' as const }, left: { style: 'thin' as const }, bottom: { style: 'thin' as const }, right: { style: 'thin' as const } }
  const headerFill = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFE5E7EB' } }
  sheet.pageSetup = { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: .3, right: .3, top: .4, bottom: .4, header: .2, footer: .2 } }
  sheet.columns = [{ width: 8 }, { width: 30 }, { width: 24 }, { width: 24 }, { width: 25 }, { width: 16 }, { width: 30 }, { width: 16 }]
  sheet.mergeCells('A1:H1'); sheet.getCell('A1').value = 'เทศบาลเมืองตาคลี'; sheet.getCell('A1').font = { name: 'Tahoma', size: 15, bold: true }; sheet.getCell('A1').alignment = { horizontal: 'center' }
  sheet.mergeCells('A2:H2'); sheet.getCell('A2').value = 'รายงานข้อมูลพนักงาน'; sheet.getCell('A2').font = { name: 'Tahoma', size: 12, bold: true }; sheet.getCell('A2').alignment = { horizontal: 'center' }
  sheet.mergeCells('A3:H3'); sheet.getCell('A3').value = `วันที่พิมพ์ ${formatBuddhistDate(new Date(), true)} · จำนวน ${employees.length} ราย`; sheet.getCell('A3').font = { name: 'Tahoma', size: 9 }; sheet.getCell('A3').alignment = { horizontal: 'center' }
  const headerRow = sheet.addRow(headers)
  headerRow.height = 24
  headerRow.eachCell(cell => { cell.font = { name: 'Tahoma', size: 10, bold: true }; cell.fill = headerFill; cell.border = border; cell.alignment = { horizontal: 'center', vertical: 'middle' } })
  employees.forEach((employee, index) => {
    const row = sheet.addRow([index + 1, `${employee.prefix ?? ''}${employee.first_name} ${employee.last_name}`, employee.position_id ? positionById.get(employee.position_id) ?? '–' : '–', employee.department_id ? departmentById.get(employee.department_id) ?? '–' : '–', employee.organization_name ?? '–', Number(employee.base_salary), employee.email ?? '–', statusLabel[employee.status]])
    row.height = 30
    row.eachCell({ includeEmpty: true }, (cell, column) => { cell.font = { name: 'Tahoma', size: 9 }; cell.border = border; cell.alignment = { horizontal: column === 1 ? 'center' : column === 6 ? 'right' : 'left', vertical: 'middle', wrapText: column !== 1 && column !== 6 }; if (column === 6) cell.numFmt = '#,##0.00' })
  })
  const raw = await workbook.xlsx.writeBuffer()
  const url = URL.createObjectURL(new Blob([raw], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = `รายงานข้อมูลพนักงาน_${localDateInput(new Date())}.xlsx`; anchor.click(); URL.revokeObjectURL(url)
}

const printHtmlInHiddenFrame = (html: string) => {
  const frame = document.createElement('iframe')
  frame.setAttribute('aria-hidden', 'true')
  Object.assign(frame.style, { position: 'fixed', left: '-10000px', top: '0', width: '1px', height: '1px', border: '0', pointerEvents: 'none' })
  document.body.appendChild(frame)
  const printWindow = frame.contentWindow
  const printDocument = frame.contentDocument
  if (!printWindow || !printDocument) { frame.remove(); return false }
  printDocument.open()
  printDocument.write(html)
  printDocument.close()
  let removed = false
  const cleanup = () => { if (!removed) { removed = true; frame.remove() } }
  printWindow.addEventListener('afterprint', cleanup, { once: true })
  window.setTimeout(() => {
    printWindow.focus()
    printWindow.print()
  }, 0)
  window.setTimeout(cleanup, 60000)
  return true
}

const printEmployeesReport = (employees: DatabaseEmployee[], departmentById: Map<number, string>, positionById: Map<number, string>, statusLabel: Record<DatabaseEmployee['status'], string>) => {
  const rows = employees.map((employee, index) => `<tr><td class="center">${index + 1}</td><td>${escapeMarkup(`${employee.prefix ?? ''}${employee.first_name} ${employee.last_name}`)}</td><td>${escapeMarkup(employee.position_id ? positionById.get(employee.position_id) ?? '–' : '–')}</td><td>${escapeMarkup(employee.department_id ? departmentById.get(employee.department_id) ?? '–' : '–')}</td><td>${escapeMarkup(employee.organization_name ?? '–')}</td><td class="num">${thb(Number(employee.base_salary))}</td><td>${escapeMarkup(employee.email ?? '–')}</td><td class="center">${escapeMarkup(statusLabel[employee.status])}</td></tr>`).join('') || '<tr><td colspan="8" class="empty">ไม่พบข้อมูลพนักงานตามเงื่อนไขที่เลือก</td></tr>'
  return printHtmlInHiddenFrame(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>รายงานข้อมูลพนักงาน</title><style>@page{size:A4 landscape;margin:10mm 8mm}@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}*{box-sizing:border-box}body{margin:0;font-family:Tahoma,sans-serif;color:#111;font-size:7.4pt}.head{text-align:center;margin-bottom:5mm}.head h1,.head h2,.head p{margin:0}.head h1{font-size:15pt}.head h2{font-size:12pt;margin-top:1mm}.head p{font-size:8pt;margin-top:2mm}table{width:100%;border-collapse:collapse;table-layout:fixed}th,td{border:.45pt solid #555;padding:3px;vertical-align:middle;line-height:1.2;white-space:normal;overflow-wrap:anywhere}th{background:#e5e7eb;font-size:7.4pt;text-align:center}td.center{text-align:center;white-space:nowrap}td.num{text-align:right;font-variant-numeric:tabular-nums;white-space:nowrap}.empty{text-align:center;padding:14px;color:#64748b}.c-no{width:4%}.c-name{width:19%}.c-pos{width:15%}.c-dept{width:14%}.c-org{width:15%}.c-salary{width:11%}.c-email{width:15%}.c-status{width:8%}</style></head><body><div class="head"><h1>เทศบาลเมืองตาคลี</h1><h2>รายงานข้อมูลพนักงาน</h2><p>วันที่พิมพ์ ${escapeMarkup(formatBuddhistDate(new Date(), true))} · จำนวน ${employees.length} ราย</p></div><table><colgroup><col class="c-no"><col class="c-name"><col class="c-pos"><col class="c-dept"><col class="c-org"><col class="c-salary"><col class="c-email"><col class="c-status"></colgroup><thead><tr><th>ลำดับ</th><th>ชื่อ-นามสกุล</th><th>ตำแหน่ง</th><th>ฝ่าย</th><th>หน่วยงาน</th><th>ฐานเงินเดือน</th><th>อีเมล</th><th>สถานะ</th></tr></thead><tbody>${rows}</tbody></table></body></html>`)
}

function EmployeesPage({ employees, departments, positions, loading, error, role, setPage, setEditEmpId, onChanged, showToast }: {
  employees: DatabaseEmployee[]
  departments: Department[]
  positions: Position[]
  loading: boolean
  error: string
  role: Role
  setPage: (page: Page) => void
  setEditEmpId: (id: number | null) => void
  onChanged: (employeeId: number) => void
  showToast: (message: string, type?: 'success' | 'error') => void
}) {
  const [search, setSearch] = useState('')
  const [filterDept, setFilterDept] = useState(() => sessionStorage.getItem('payflow-employees-filter-dept') || 'all')
  useEffect(() => { sessionStorage.setItem('payflow-employees-filter-dept', filterDept) }, [filterDept])
  const [detailEmployee, setDetailEmployee] = useState<DatabaseEmployee | null>(null)
  const [employeeToDeactivate, setEmployeeToDeactivate] = useState<DatabaseEmployee | null>(null)
  const [deactivating, setDeactivating] = useState(false)
  const [exporting, setExporting] = useState(false)
  const [deactivateError, setDeactivateError] = useState('')
  const [sort, setSort] = useState<{ key: string; direction: SortDirection }>({ key: 'name', direction: 'asc' })

  const departmentById = useMemo(
    () => new Map(departments.map(department => [department.id, department.name])),
    [departments]
  )
  const positionById = useMemo(
    () => new Map(positions.map(position => [position.id, position.name])),
    [positions]
  )

  const filtered = useMemo(() => filterEmployeeNames(
    employees.filter(e => filterDept === 'all' || String(e.department_id) === filterDept),
    search, e => e.first_name, e => e.last_name,
  ).sort((left, right) => {
    const value = (employee: DatabaseEmployee) => sort.key === 'name' ? `${employee.prefix ?? ''}${employee.first_name} ${employee.last_name}` : sort.key === 'position' ? (employee.position_id ? positionById.get(employee.position_id) : '') : sort.key === 'department' ? (employee.department_id ? departmentById.get(employee.department_id) : '') : sort.key === 'organization' ? employee.organization_name : sort.key === 'salary' ? Number(employee.base_salary) : sort.key === 'email' ? employee.email : employee.status
    return compareTableValues(value(left), value(right)) * (sort.direction === 'asc' ? 1 : -1)
  }), [employees, search, filterDept, sort, positionById, departmentById])

  const toggleSort = (key: string) => setSort(current => ({ key, direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc' }))
  const departmentCounts = useMemo(() => {
    const counts = new Map<number, number>()
    employees.forEach(employee => { if (employee.department_id) counts.set(employee.department_id, (counts.get(employee.department_id) ?? 0) + 1) })
    return counts
  }, [employees])
  const selectedDepartment = filterDept === 'all' ? null : departments.find(department => String(department.id) === filterDept) ?? null
  const selectedDepartmentName = selectedDepartment?.name ?? 'ทุกฝ่าย'
  const selectedDepartmentCount = selectedDepartment ? departmentCounts.get(selectedDepartment.id) ?? 0 : employees.length

  const activeCount = employees.filter(employee => employee.status === 'ACTIVE').length

  const statusLabel: Record<DatabaseEmployee['status'], string> = {
    ACTIVE: 'ปกติ',
    ON_LEAVE: 'ลา',
    RESIGNED: 'ลาออก',
    RETIRED: 'เกษียณ',
    TERMINATED: 'สิ้นสุดการจ้าง',
  }

  const employeeTypeLabel = (employee: DatabaseEmployee) =>
    employee.employee_type === 'OTHER'
      ? employee.employee_type_other || 'อื่นๆ'
      : EMPLOYEE_TYPE_OPTIONS.find(option => option.value === employee.employee_type)?.label || employee.employee_type

  const handleExportExcel = async () => {
    if (exporting || loading || error) return
    setExporting(true)
    try { await exportEmployeesExcel(filtered, departmentById, positionById, statusLabel) }
    catch { showToast('ส่งออก Excel ไม่สำเร็จ', 'error') }
    finally { setExporting(false) }
  }

  const handleDeactivate = async () => {
    if (!employeeToDeactivate) return
    try {
      setDeactivating(true)
      setDeactivateError('')
      await deactivateEmployee(employeeToDeactivate.id)
      // The API has committed at this point.  Update the visible directory
      // immediately instead of making the user wait for another full GET.
      onChanged(employeeToDeactivate.id)
      showToast(`ลบ ${employeeToDeactivate.first_name} ${employeeToDeactivate.last_name} ออกจากรายการพนักงานแล้ว`, 'success')
      setEmployeeToDeactivate(null)
    } catch (deactivateFailure) {
      setDeactivateError(deactivateFailure instanceof Error ? deactivateFailure.message : 'ไม่สามารถลบข้อมูลพนักงานได้')
    } finally {
      setDeactivating(false)
    }
  }

  return (
    <div className="anim">
      <PageHeader
        title="พนักงาน"
        subtitle={`พนักงานที่ใช้งานอยู่ ${activeCount} คน จากทั้งหมด ${employees.length} คน`}
        actions={<div className="flex gap-2 flex-wrap"><button className="btn btn-secondary" disabled={loading || Boolean(error)} onClick={() => { if (!printEmployeesReport(filtered, departmentById, positionById, statusLabel)) showToast('ไม่สามารถเปิดหน้าต่างพิมพ์ได้ กรุณาลองใหม่', 'error') }}>🖨️ พิมพ์</button><button className="btn btn-secondary" aria-busy={exporting} disabled={loading || Boolean(error) || exporting} onClick={() => void handleExportExcel()}><BusyLabel busy={exporting} label="กำลังส่งออก…">📥 ส่งออก Excel</BusyLabel></button>{role !== 'reviewer' && <button className="btn btn-primary" onClick={() => { setEditEmpId(null); setPage('employee-form') }}>+ เพิ่มพนักงาน</button>}</div>}
      />
      <div className="card" style={{ padding: '14px 18px', marginBottom: 14 }}>
        <div className="flex items-center gap-3">
          <input className="inp" style={{ maxWidth: 240 }} placeholder="ค้นหาชื่อพนักงาน..." value={search} onChange={e => setSearch(e.target.value)} />
          <AppSelect className="inp" style={{ maxWidth: 220 }} value={filterDept} onChange={e => setFilterDept(e.target.value)}>
            <option value="all">ทุกฝ่าย ({employees.length} คน)</option>
            {departments.filter(d => d.is_active).map(d => <option key={d.id} value={d.id}>{d.name} ({departmentCounts.get(d.id) ?? 0} คน)</option>)}
          </AppSelect>
        </div>
      </div>
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="employee-department-heading">
          <div><span>ฝ่าย</span><strong>{selectedDepartmentName}</strong></div>
          <b>{selectedDepartmentCount} คน</b>
        </div>
        <table className="tbl">
          <thead>
            <tr>
              <SortableTh label="ชื่อ–นามสกุล" sortKey="name" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} />
              <SortableTh label="ตำแหน่ง" sortKey="position" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} />
              <SortableTh label="ฝ่าย" sortKey="department" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} />
              <SortableTh label="หน่วยงาน" sortKey="organization" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} />
              <SortableTh label="ฐานเงินเดือน" sortKey="salary" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} align="right" />
              <SortableTh label="อีเมล" sortKey="email" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} />
              <SortableTh label="สถานะ" sortKey="status" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} />
              <th>ดำเนินการ</th>
            </tr>
          </thead>
          <tbody>
            {loading && <tr><td colSpan={8}><div className="empty-state">กำลังโหลดข้อมูลพนักงานจากฐานข้อมูล...</div></td></tr>}
            {!loading && error && <tr><td colSpan={8}><div className="empty-state" style={{ color: '#B42318' }}>ไม่สามารถโหลดข้อมูลพนักงานได้: {error}</div></td></tr>}
            {!loading && !error && filtered.length === 0 && <tr><td colSpan={8}><div className="empty-state">ไม่พบพนักงานที่ตรงกับเงื่อนไข</div></td></tr>}
            {filtered.map(e => (
              <tr key={e.id}>
                <td style={{ fontWeight: 500 }}>{e.prefix}{e.first_name} {e.last_name}</td>
                <td style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>{e.position_id ? positionById.get(e.position_id) ?? 'ไม่พบตำแหน่ง' : '–'}</td>
                <td style={{ fontSize: 12.5 }}>{e.department_id ? departmentById.get(e.department_id) ?? 'ไม่พบหน่วยงาน' : '–'}</td>
                <td style={{ fontSize: 12.5 }}>{e.organization_name ?? '–'}</td>
                <td className="num" style={{ fontWeight: 600 }}>{thb(Number(e.base_salary))}</td>
                <td style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{e.email ?? '–'}</td>
                <td><span className={`badge ${e.status === 'ACTIVE' ? 'badge-approved' : 'badge-rejected'}`}>● {statusLabel[e.status]}</span></td>
                <td>
                  <div className="flex gap-2 flex-wrap">
                    <button className="btn btn-ghost btn-xs" onClick={() => setDetailEmployee(e)}>ดูรายละเอียด</button>
                    {role !== 'reviewer' && <button className="btn btn-ghost btn-xs" onClick={() => { setEditEmpId(e.id); setPage('employee-form') }}>แก้ไข</button>}
                    {role !== 'reviewer' && <button className="btn btn-danger btn-xs" onClick={() => { setDeactivateError(''); setEmployeeToDeactivate(e) }}>ลบ</button>}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {detailEmployee && (
        <Modal title="รายละเอียดพนักงาน" onClose={() => setDetailEmployee(null)}>
          <div className="flex flex-col gap-4">
            <div style={{ padding: 14, borderRadius: 10, background: 'var(--purple-100)' }}>
              <div style={{ fontFamily: 'var(--font-display)', fontSize: 17, fontWeight: 700 }}>{detailEmployee.prefix}{detailEmployee.first_name} {detailEmployee.last_name}</div>
              <div style={{ color: 'var(--text-secondary)', fontSize: 12.5, marginTop: 3 }}>{detailEmployee.status === 'ACTIVE' ? 'ปกติ' : statusLabel[detailEmployee.status]}</div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '10px 18px' }}>
              {[
                ['ฝ่าย', detailEmployee.department_id ? departmentById.get(detailEmployee.department_id) ?? '–' : '–'],
                ['ตำแหน่ง', detailEmployee.position_id ? positionById.get(detailEmployee.position_id) ?? '–' : '–'],
                ['ประเภทพนักงาน', employeeTypeLabel(detailEmployee)],
                ['ฐานเงินเดือน', `${thb(Number(detailEmployee.base_salary))} บาท`],
                ['อีเมล', detailEmployee.email ?? '–'],
                ['โทรศัพท์', detailEmployee.phone ?? '–'],
                ['ธนาคาร', detailEmployee.bank_name ?? '–'],
                ['เลขบัญชี', detailEmployee.bank_account_no ?? '–'],
              ].map(([label, value]) => (
                <div key={label as string} style={{ borderBottom: '1px solid var(--border)', paddingBottom: 8 }}>
                  <div style={{ color: 'var(--text-muted)', fontSize: 11.5 }}>{label}</div>
                  <div style={{ fontSize: 13, fontWeight: 600, marginTop: 3 }}>{value}</div>
                </div>
              ))}
            </div>
            <div className="flex justify-end gap-3">
              <button className="btn btn-secondary" onClick={() => setDetailEmployee(null)}>ปิด</button>
              <button className="btn btn-primary" onClick={() => { setDetailEmployee(null); setEditEmpId(detailEmployee.id); setPage('employee-form') }}>แก้ไขข้อมูล</button>
            </div>
          </div>
        </Modal>
      )}

      {employeeToDeactivate && (
        <Modal title="ยืนยันการลบข้อมูลพนักงาน" onClose={() => !deactivating && setEmployeeToDeactivate(null)}>
          <div className="flex flex-col gap-4">
            <div style={{ padding: 14, borderRadius: 10, border: '1px solid #FECACA', background: '#FEF2F2', color: '#991B1B', fontSize: 13, lineHeight: 1.6 }}>
              ลบ <strong>{employeeToDeactivate.prefix}{employeeToDeactivate.first_name} {employeeToDeactivate.last_name}</strong> ออกจากรายการพนักงานหรือไม่?
            </div>
            <div style={{ color: 'var(--text-secondary)', fontSize: 13, lineHeight: 1.6 }}>
              ระบบจะปิดใช้งานพนักงานในฐานข้อมูลและซ่อนจากรายการนี้ โดยไม่ลบข้อมูลหรือประวัติเงินเดือนเดิม
            </div>
            {deactivateError && <div style={{ color: '#B42318', fontSize: 13 }}>{deactivateError}</div>}
            <div className="flex justify-end gap-3">
              <button className="btn btn-secondary" disabled={deactivating} onClick={() => setEmployeeToDeactivate(null)}>ยกเลิก</button>
              <button className="btn btn-danger" aria-busy={deactivating} disabled={deactivating} onClick={handleDeactivate}><BusyLabel busy={deactivating} label="กำลังลบ…">ลบข้อมูลพนักงาน</BusyLabel></button>
            </div>
          </div>
        </Modal>
      )}

    </div>
  )
}

// ─── Employee Form ────────────────────────────────────────────────────────────

function EmployeeForm({ empId, employees, departments, positions, organizations, setPage, showToast, onSaved, onOrganizationCreated }: {
  empId: number | null
  employees: DatabaseEmployee[]
  departments: Department[]
  positions: Position[]
  organizations: Organization[]
  setPage: (p: Page) => void
  showToast: (msg: string, t?: 'success' | 'error') => void
  onSaved: (optimisticEmployee: DatabaseEmployee, createdPosition?: Position) => Promise<void>
  onOrganizationCreated: (organization: Organization) => void
}) {
  const emp = empId ? employees.find(employee => employee.id === empId) : null
  const initialPrefix = emp?.prefix ?? ''
  const [nationalId, setNationalId] = useState(emp?.national_id ?? '')
  const [prefixChoice, setPrefixChoice] = useState(
    EMPLOYEE_PREFIXES.includes(initialPrefix as typeof EMPLOYEE_PREFIXES[number]) ? initialPrefix : initialPrefix ? 'OTHER' : ''
  )
  const [customPrefix, setCustomPrefix] = useState(
    EMPLOYEE_PREFIXES.includes(initialPrefix as typeof EMPLOYEE_PREFIXES[number]) ? '' : initialPrefix
  )
  const [firstName, setFirstName] = useState(emp?.first_name ?? '')
  const [lastName, setLastName] = useState(emp?.last_name ?? '')
  const [email, setEmail] = useState(emp?.email ?? '')
  const [phone, setPhone] = useState(emp?.phone ?? '')
  const [departmentId, setDepartmentId] = useState(String(emp?.department_id ?? departments.find(d => d.is_active)?.id ?? ''))
  const [organizationName, setOrganizationName] = useState(emp?.organization_name ?? '')
  const [positionName, setPositionName] = useState(positions.find(position => position.id === emp?.position_id)?.name ?? '')
  const [employeeType, setEmployeeType] = useState<DatabaseEmployee['employee_type']>(emp?.employee_type ?? 'CIVIL_SERVANT')
  const [employeeTypeOther, setEmployeeTypeOther] = useState(emp?.employee_type_other ?? '')
  const [status, setStatus] = useState<DatabaseEmployee['status']>(emp?.status ?? 'ACTIVE')
  const [birthDate, setBirthDate] = useState(emp?.birth_date ?? '')
  const [startDate, setStartDate] = useState(emp?.start_date ?? '')
  const [endDate, setEndDate] = useState(emp?.end_date ?? '')
  const [bankName, setBankName] = useState(emp?.bank_name ?? '')
  const [bankAccountNo, setBankAccountNo] = useState(emp?.bank_account_no ?? '')
  const [baseSalary, setBaseSalary] = useState(emp?.base_salary ?? '')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const [invalidFields, setInvalidFields] = useState<Set<string>>(new Set())

  const checkInput = (field: string, value: string, complete = false) => setInvalidFields(current => {
    const next = new Set(current)
    if (inputFormatInvalid(field, value, complete)) next.add(field)
    else next.delete(field)
    return next
  })

  useEffect(() => {
    if (!positionName && emp?.position_id) {
      setPositionName(positions.find(position => position.id === emp.position_id)?.name ?? '')
    }
  }, [emp?.position_id, positionName, positions])

  const handleSave = async (): Promise<boolean> => {
    const invalid = new Set<string>()
    if (nationalId.length !== 13) invalid.add('national_id')
    if (!/^[ก-ฺเ-๎A-Za-z]+$/.test(firstName.trim())) invalid.add('first_name')
    if (!/^[ก-ฺเ-๎A-Za-z]+$/.test(lastName.trim())) invalid.add('last_name')
    if (!birthDate) invalid.add('birth_date')
    if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(email)) invalid.add('email')
    if (!departmentId) invalid.add('department_id')
    if (!baseSalary || !Number.isFinite(Number(baseSalary)) || Number(baseSalary) <= 0) invalid.add('base_salary')
    if (phone && !/^[0-9]{9,10}$/.test(phone)) invalid.add('phone')
    if (bankAccountNo && !/^[0-9]+$/.test(bankAccountNo)) invalid.add('bank_account_no')
    if (prefixChoice === 'OTHER' && !customPrefix.trim()) invalid.add('custom_prefix')
    if (employeeType === 'OTHER' && !employeeTypeOther.trim()) invalid.add('employee_type_other')
    setInvalidFields(invalid)
    if (invalid.size) {
      setSaveError('กรุณาตรวจสอบช่องสีแดง: อีเมลต้องเป็นภาษาอังกฤษไม่มีช่องว่าง และฐานเงินเดือนต้องมากกว่า 0')
      return false
    }

    try {
      setSaving(true)
      setSaveError('')
      const normalizedPositionName = positionName.trim()
      const normalizedOrganizationName = organizationName.trim()
      const existingPosition = positions.find(position => position.name.trim().toLocaleLowerCase('th-TH') === normalizedPositionName.toLocaleLowerCase('th-TH'))
      const resolvedPosition = normalizedPositionName && !existingPosition
        ? await createPosition(normalizedPositionName)
        : existingPosition
      const existingOrganization = organizations.find(organization => organization.name.trim().toLocaleLowerCase('th-TH') === normalizedOrganizationName.toLocaleLowerCase('th-TH'))
      const resolvedOrganization = normalizedOrganizationName && !existingOrganization ? await createOrganization(normalizedOrganizationName) : existingOrganization
      if (resolvedOrganization && !existingOrganization) onOrganizationCreated(resolvedOrganization)
      const resolvedPrefix = prefixChoice === 'OTHER' ? customPrefix.trim() : prefixChoice
      const payload: EmployeeSaveInput = {
        employee_code: emp?.employee_code ?? '',
        national_id: nationalId,
        prefix: resolvedPrefix || null,
        first_name: firstName.trim(),
        last_name: lastName.trim(),
        department_id: departmentId ? Number(departmentId) : null,
        organization_id: resolvedOrganization?.id ?? null,
        position_id: resolvedPosition?.id ?? null,
        employee_type: employeeType,
        employee_type_other: employeeType === 'OTHER' ? employeeTypeOther.trim() : null,
        status,
        birth_date: birthDate || null,
        start_date: startDate || null,
        end_date: endDate || null,
        email: email.trim(),
        phone: phone.trim() || null,
        bank_name: bankName.trim() || null,
        bank_account_no: bankAccountNo.trim() || null,
        base_salary: baseSalary,
      }
      const savedEmployee = empId
        ? await updateEmployee(empId, payload)
        : await createEmployee(payload)
      await onSaved(savedEmployee, resolvedPosition && !existingPosition ? resolvedPosition : undefined)
      showToast(empId ? 'อัปเดตข้อมูลพนักงานแล้ว' : 'เพิ่มพนักงานใหม่แล้ว', 'success')
      setPage('employees')
      return true
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'บันทึกข้อมูลพนักงานไม่สำเร็จ')
      return false
    } finally {
      setSaving(false)
    }
  }

  const formSnapshot = JSON.stringify([nationalId, prefixChoice, customPrefix, firstName, lastName, email, phone, departmentId, organizationName, positionName, employeeType, employeeTypeOther, status, birthDate, startDate, endDate, bankName, bankAccountNo, baseSalary])
  const initialFormSnapshot = useRef(formSnapshot)

  useEffect(() => {
    const handleSystemUpdate = (event: Event) => {
      if (formSnapshot === initialFormSnapshot.current) return
      const detail = (event as CustomEvent<SystemUpdateEventDetail>).detail
      detail?.register(handleSave())
    }
    window.addEventListener(SYSTEM_UPDATE_EVENT, handleSystemUpdate)
    return () => window.removeEventListener(SYSTEM_UPDATE_EVENT, handleSystemUpdate)
  }, [formSnapshot, handleSave])

  return (
    <div className="anim" style={{ maxWidth: 720 }}>
      <PageHeader
        title={empId ? 'แก้ไขข้อมูลพนักงาน' : 'เพิ่มพนักงาน'}
        breadcrumb={<Crumb items={[{ label: 'พนักงาน', onClick: () => setPage('employees') }, { label: empId ? 'แก้ไข' : 'เพิ่มใหม่' }]} />}
      />
      {saveError && <div className="form-error-banner" role="alert">{saveError}</div>}
      <div className="card" style={{ padding: 28 }}>
        <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 14, color: 'var(--purple-600)', marginBottom: 14, textTransform: 'uppercase', letterSpacing: '0.04em' }}>ข้อมูลส่วนตัว</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 24 }}>
          <FormField label="เลขประจำตัวประชาชน" required><input className="inp" aria-invalid={invalidFields.has('national_id')} inputMode="numeric" value={nationalId} onChange={e => { setNationalId(e.target.value); checkInput('national_id', e.target.value) }} onBlur={() => checkInput('national_id', nationalId, true)} /><FieldError field="national_id" invalid={invalidFields.has('national_id')} /></FormField>
          <FormField label="คำนำหน้า">
            <AppSelect className="inp" value={prefixChoice} onChange={e => setPrefixChoice(e.target.value)}>
              <option value="">ไม่ระบุ</option>
              {EMPLOYEE_PREFIXES.map(option => <option key={option} value={option}>{option}</option>)}
              <option value="OTHER">อื่นๆ (โปรดระบุ)</option>
            </AppSelect>
          </FormField>
          {prefixChoice === 'OTHER' && (
            <FormField label="คำนำหน้าอื่นๆ" required><input className="inp" aria-invalid={invalidFields.has('custom_prefix')} value={customPrefix} onChange={e => setCustomPrefix(e.target.value)} maxLength={20} placeholder="โปรดระบุคำนำหน้า" /></FormField>
          )}
          <FormField label="ชื่อ" required><input className="inp" aria-invalid={invalidFields.has('first_name')} value={firstName} onChange={e => { setFirstName(e.target.value); checkInput('first_name', e.target.value) }} onBlur={() => checkInput('first_name', firstName, true)} placeholder="ชื่อ" /><FieldError field="first_name" invalid={invalidFields.has('first_name')} /></FormField>
          <FormField label="นามสกุล" required><input className="inp" aria-invalid={invalidFields.has('last_name')} value={lastName} onChange={e => { setLastName(e.target.value); checkInput('last_name', e.target.value) }} onBlur={() => checkInput('last_name', lastName, true)} placeholder="นามสกุล" /><FieldError field="last_name" invalid={invalidFields.has('last_name')} /></FormField>
          <FormField label="วันเดือนปีเกิด (พ.ศ.)" required><div className={invalidFields.has('birth_date') ? 'field-invalid' : ''}><BuddhistDateInput value={birthDate} onChange={setBirthDate} required /></div></FormField>
          <FormField label="อีเมล" required><input required className="inp" aria-invalid={invalidFields.has('email')} type="email" value={email} onChange={e => { setEmail(e.target.value); checkInput('email', e.target.value) }} onBlur={() => checkInput('email', email, true)} placeholder="example@muni.go.th" /><FieldError field="email" invalid={invalidFields.has('email')} /></FormField>
          <FormField label="โทรศัพท์"><input className="inp" aria-invalid={invalidFields.has('phone')} inputMode="numeric" value={phone} onChange={e => { setPhone(e.target.value); checkInput('phone', e.target.value) }} onBlur={() => checkInput('phone', phone, true)} /><FieldError field="phone" invalid={invalidFields.has('phone')} /></FormField>
        </div>
        <div className="divider" />
        <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 14, color: 'var(--purple-600)', marginBottom: 14, textTransform: 'uppercase', letterSpacing: '0.04em' }}>ข้อมูลการทำงาน</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16, marginBottom: 24 }}>
          <FormField label="ฝ่าย" required>
            <AppSelect className="inp" aria-invalid={invalidFields.has('department_id')} required value={departmentId} onChange={e => setDepartmentId(e.target.value)}>
              <option value="" disabled>กรุณาเลือกฝ่าย</option>
              {departments
                .filter(d => d.is_active)
                .filter((department, index, options) => options.findIndex(option => option.name === department.name) === index)
                .map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
            </AppSelect>
          </FormField>
          <FormField label="ตำแหน่ง">
            <input className="inp" list="employee-position-options" value={positionName} onChange={e => setPositionName(e.target.value)} />
            <datalist id="employee-position-options">
              {positions.filter(p => p.is_active).map(p => <option key={p.id} value={p.name} />)}
            </datalist>
          </FormField>
          <FormField label="หน่วยงาน">
            <input className="inp" list="employee-organization-options" value={organizationName} onChange={e => setOrganizationName(e.target.value)} />
            <datalist id="employee-organization-options">{organizations.filter(organization => organization.is_active).map(organization => <option key={organization.id} value={organization.name} />)}</datalist>
          </FormField>
          <FormField label="ประเภทพนักงาน" required>
            <AppSelect className="inp" value={employeeType} onChange={e => setEmployeeType(e.target.value as DatabaseEmployee['employee_type'])}>
              {EMPLOYEE_TYPE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </AppSelect>
          </FormField>
          {employeeType === 'OTHER' && (
            <FormField label="ประเภทพนักงานอื่นๆ" required>
              <input className="inp" aria-invalid={invalidFields.has('employee_type_other')} value={employeeTypeOther} onChange={e => setEmployeeTypeOther(e.target.value)} maxLength={150} placeholder="โปรดระบุประเภทพนักงาน" />
            </FormField>
          )}
          <FormField label="สถานะ" required>
            <AppSelect className="inp" value={status} onChange={e => setStatus(e.target.value as DatabaseEmployee['status'])}>
              <option value="ACTIVE">ปกติ</option><option value="ON_LEAVE">ลา</option><option value="RESIGNED">ลาออก</option><option value="RETIRED">เกษียณ</option><option value="TERMINATED">สิ้นสุดการจ้าง</option>
            </AppSelect>
          </FormField>
          <FormField label="วันที่เริ่มงาน (พ.ศ.)"><BuddhistDateInput value={startDate} onChange={setStartDate} /></FormField>
          <FormField label="วันที่สิ้นสุด (พ.ศ.)"><BuddhistDateInput value={endDate} onChange={setEndDate} /></FormField>
        </div>
        <div className="divider" />
        <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 14, color: 'var(--purple-600)', marginBottom: 14, textTransform: 'uppercase', letterSpacing: '0.04em' }}>ข้อมูลเงินเดือน</div>
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 16 }}>
          <FormField label="ฐานเงินเดือน (บาท)" required>
            <input className="inp" aria-invalid={invalidFields.has('base_salary')} type="number" min="0.01" step="0.01" value={baseSalary} onChange={e => { setBaseSalary(e.target.value); checkInput('base_salary', e.target.value) }} onBlur={() => checkInput('base_salary', baseSalary, true)} placeholder="0.00" /><FieldError field="base_salary" invalid={invalidFields.has('base_salary')} />
          </FormField>
          <FormField label="ธนาคาร"><input className="inp" value={bankName} onChange={e => setBankName(e.target.value)} /></FormField>
          <FormField label="เลขบัญชีธนาคาร"><input className="inp" aria-invalid={invalidFields.has('bank_account_no')} inputMode="numeric" value={bankAccountNo} onChange={e => { setBankAccountNo(e.target.value); checkInput('bank_account_no', e.target.value) }} /><FieldError field="bank_account_no" invalid={invalidFields.has('bank_account_no')} /></FormField>
        </div>
        <div className="flex gap-3 justify-end mt-8">
          <button className="btn btn-secondary" onClick={() => setPage('employees')}>ยกเลิก</button>
          <button className="btn btn-primary" aria-busy={saving} onClick={handleSave} disabled={saving}><BusyLabel busy={saving} label="กำลังบันทึก…">บันทึก</BusyLabel></button>
        </div>
      </div>
    </div>
  )
}

function FormField({ label, required, children }: { label: string; required?: boolean; children: React.ReactNode }) {
  return (
    <div>
      <label style={{ display: 'block', fontSize: 13, fontWeight: 600, marginBottom: 6, color: '#1A1A1A' }}>
        {label} {required && <span style={{ color: '#EF4444' }}>*</span>}
      </label>
      {children}
    </div>
  )
}

const INPUT_HINTS: Record<string, string> = {
  national_id: 'กรุณากรอกตัวเลข 13 หลัก ไม่มีตัวอักษรหรือช่องว่าง',
  first_name: 'กรอกชื่อด้วยภาษาไทยหรืออังกฤษ ไม่ใส่ตัวเลขหรือสัญลักษณ์',
  last_name: 'กรอกนามสกุลด้วยภาษาไทยหรืออังกฤษ ไม่ใส่ตัวเลขหรือสัญลักษณ์',
  birth_date: 'เลือกวัน เดือน และปีเกิดให้ครบ',
  email: 'ตัวอย่าง test@gmail.com ใช้ภาษาอังกฤษเท่านั้น ห้ามเว้นวรรค',
  department_id: 'กรุณาเลือกฝ่าย',
  base_salary: 'กรอกจำนวนเงินมากกว่า 0 เช่น 15,000.00 (ไม่ใส่เครื่องหมายคอมมา)',
  username: 'ใช้ภาษาอังกฤษ ตัวเลข จุด ขีดกลาง หรือขีดล่าง ห้ามเว้นวรรค',
  password: 'อย่างน้อย 8 ตัว ใช้ตัวอักษรภาษาอังกฤษ ตัวเลข หรือสัญลักษณ์ และห้ามเว้นวรรค',
  confirm_password: 'กรอกรหัสผ่านให้ตรงกับช่องด้านบน',
  phone: 'กรอกตัวเลข 9–10 หลัก ไม่ใส่ขีดหรือช่องว่าง',
  bank_account_no: 'กรอกตัวเลขบัญชีเท่านั้น ไม่ใส่ขีดหรือช่องว่าง',
}

function inputFormatInvalid(field: string, value: string, complete = false): boolean {
  if (field === 'national_id') return !/^[0-9]*$/.test(value) || value.length > 13 || (complete && value.length !== 13)
  if (field === 'first_name' || field === 'last_name') return Boolean(value && !/^[ก-ฺเ-๎A-Za-z]+$/.test(value)) || (complete && !value)
  if (field === 'email') return /[^\x21-\x7E]/.test(value) || (complete && !/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(value))
  if (field === 'phone') return Boolean(value && (!/^[0-9]*$/.test(value) || value.length > 10 || (complete && value.length < 9)))
  if (field === 'bank_account_no') return Boolean(value && !/^[0-9]+$/.test(value))
  if (field === 'base_salary') return Boolean(value && (!Number.isFinite(Number(value)) || Number(value) <= 0)) || (complete && !value)
  if (field === 'username') return Boolean(value && !/^[A-Za-z0-9._-]+$/.test(value)) || (complete && value.length < 3)
  return false
}

function FieldError({ field, invalid }: { field: string; invalid: boolean }) {
  return invalid ? <div className="field-error-hint" role="alert">{INPUT_HINTS[field] ?? 'กรุณากรอกข้อมูลให้ถูกต้อง'}</div> : null
}

/** A controlled menu rendered in a portal, so it always opens below its field. */
function AppSelect({ children, className = '', style, value, onChange, disabled, ...props }: React.SelectHTMLAttributes<HTMLSelectElement>) {
  const [open, setOpen] = useState(false)
  const buttonRef = useRef<HTMLButtonElement>(null)
  const [menu, setMenu] = useState<{ left: number; top: number; width: number; maxHeight: number } | null>(null)
  const options = (Children.toArray(children).filter(node => isValidElement(node) && node.type === 'option') as React.ReactElement<{ value?: string | number; children?: React.ReactNode }>[]) 
  // Native <option> uses its text as the value when no explicit value is
  // supplied.  Mirror that behavior so a Thai label-only option never sends
  // an empty string to the API (for example, the payroll revision type).
  const optionValueOf = (option: React.ReactElement<{ value?: string | number; children?: React.ReactNode }>) =>
    String(option.props.value ?? (typeof option.props.children === 'string' ? option.props.children : ''))
  const selected = options.find(option => optionValueOf(option) === String(value ?? ''))
  const openMenu = () => {
    if (disabled || !buttonRef.current) return
    const rect = buttonRef.current.getBoundingClientRect()
    setMenu({ left: rect.left, top: rect.bottom + 5, width: rect.width, maxHeight: Math.max(120, Math.min(300, window.innerHeight - rect.bottom - 14)) })
    setOpen(true)
  }
  useEffect(() => {
    if (!open) return
    const close = (event: MouseEvent) => {
      const target = event.target as Node
      if (!buttonRef.current?.parentElement?.contains(target) && !document.getElementById('app-select-menu')?.contains(target)) setOpen(false)
    }
    document.addEventListener('mousedown', close)
    return () => document.removeEventListener('mousedown', close)
  }, [open])
  const choose = (next: string) => {
    onChange?.({ target: { value: next } } as React.ChangeEvent<HTMLSelectElement>)
    setOpen(false)
  }
  return <div style={{ position: 'relative', width: style?.width ?? '100%', maxWidth: style?.maxWidth, flexShrink: 0 }}>
    <button ref={buttonRef} type="button" className={`${className} app-select-trigger`} style={{ ...style, width: style?.width ?? '100%', textAlign: 'left', display: 'flex', alignItems: 'center', justifyContent: 'space-between' }} onClick={() => open ? setOpen(false) : openMenu()} disabled={disabled} aria-haspopup="listbox" aria-expanded={open} {...props as React.ButtonHTMLAttributes<HTMLButtonElement>}>
      <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{selected?.props.children ?? 'เลือกข้อมูล'}</span><span aria-hidden="true" style={{ marginLeft: 10, color: '#766C90', fontSize: 15 }}>⌄</span>
    </button>
    {open && menu && createPortal(<div id="app-select-menu" role="listbox" style={{ position: 'fixed', zIndex: 1000, left: menu.left, top: menu.top, width: menu.width, maxHeight: menu.maxHeight, overflowY: 'auto', background: '#FFF', border: '1px solid #D8D2E6', borderRadius: 10, boxShadow: '0 10px 26px rgba(32, 21, 68, .20)', padding: 5 }}>
      {options.map(option => { const optionValue = optionValueOf(option); const active = optionValue === String(value ?? ''); return <button key={optionValue} type="button" role="option" aria-selected={active} onClick={() => choose(optionValue)} style={{ display: 'block', width: '100%', border: 0, borderRadius: 7, background: active ? '#EEE7FF' : 'transparent', color: '#292334', textAlign: 'left', padding: '9px 10px', cursor: 'pointer', fontSize: 14 }}>{option.props.children}</button> })}
    </div>, document.body)}
  </div>
}

/**
 * Renders a Thai Buddhist-era date while the value retained by the API stays
 * ISO/Gregorian (YYYY-MM-DD).  This keeps existing payroll data and database
 * date columns compatible without making users convert years themselves.
 */
function BuddhistDateInput({ value, onChange, required = false }: { value: string; onChange: (value: string) => void; required?: boolean }) {
  const fromIso = (iso: string) => {
    const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso)
    return match ? { day: String(Number(match[3])), month: String(Number(match[2])), year: String(Number(match[1]) + 543) } : { day: '', month: '', year: '' }
  }
  const [parts, setParts] = useState(() => fromIso(value))
  // Only a value set from outside replaces the parts; an incomplete date that
  // this input reported as '' must not wipe the parts already chosen.
  const reportedValue = useRef(value)
  useEffect(() => {
    if (value === reportedValue.current) return
    reportedValue.current = value
    setParts(fromIso(value))
  }, [value])
  const report = (next: string) => { reportedValue.current = next; onChange(next) }
  const update = (key: 'day' | 'month' | 'year', nextValue: string) => {
    const next = { ...parts, [key]: nextValue }
    setParts(next)
    if (!next.day || !next.month || !next.year) { report(''); return }
    const gregorianYear = Number(next.year) - 543
    const lastDay = new Date(gregorianYear, Number(next.month), 0).getDate()
    const day = Math.min(Number(next.day), lastDay)
    report(`${gregorianYear}-${String(next.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`)
  }
  const currentBuddhistYear = new Date().getFullYear() + 543
  const years = Array.from({ length: 101 }, (_, index) => currentBuddhistYear + 10 - index)
  return <div className="buddhist-date-grid" style={{ display: 'grid', gridTemplateColumns: '0.8fr 1.45fr 1.1fr', gap: 8 }}>
    <AppSelect className="inp" required={required} value={parts.day} onChange={event => update('day', event.target.value)} aria-label="วัน">
      <option value="">วัน</option>{Array.from({ length: 31 }, (_, index) => <option key={index + 1} value={index + 1}>{index + 1}</option>)}
    </AppSelect>
    <AppSelect className="inp" required={required} value={parts.month} onChange={event => update('month', event.target.value)} aria-label="เดือน">
      <option value="">เดือน</option>{MONTH_TH.slice(1).map((month, index) => <option key={month} value={index + 1}>{month}</option>)}
    </AppSelect>
    <AppSelect className="inp" required={required} value={parts.year} onChange={event => update('year', event.target.value)} aria-label="ปี พ.ศ.">
      <option value="">ปี พ.ศ.</option>{years.map(year => <option key={year} value={year}>{year}</option>)}
    </AppSelect>
  </div>
}

// ─── Payslip Status ───────────────────────────────────────────────────────────

function PayslipStatus({ periods, onReload, onEmployeeEmailUpdated, showToast, onManageEmployees, readonly = false }: {
  periods: PayrollPeriod[]
  onReload: () => Promise<void>
  onEmployeeEmailUpdated: (employeeId: number, email: string) => void
  showToast: (message: string, type?: 'success' | 'error' | 'info') => void
  onManageEmployees: () => void
  readonly?: boolean
}) {
  const [sendingId, setSendingId] = useState<number | null>(null)
  const [showBulkSendModal, setShowBulkSendModal] = useState(false)
  const [bulkSending, setBulkSending] = useState(false)
  const [bulkProgress, setBulkProgress] = useState(0)
  const [bulkTarget, setBulkTarget] = useState<{ periodLabel: string; rows: PayslipDeliveryRow[]; missingEmailCount: number } | null>(null)
  const [editingEmailCode, setEditingEmailCode] = useState<string | null>(null)
  const [emailDraft, setEmailDraft] = useState('')
  const [savingEmailCode, setSavingEmailCode] = useState<string | null>(null)
  const approvedDepts = useMemo(() =>
    periods.flatMap(p => p.depts.filter(d => d.status === 'approved').map(d => ({ period: p, dept: d }))),
    [periods]
  )
  const approvedPeriods = useMemo(() => periods.map(period => ({
    period,
    depts: period.depts.filter(dept => dept.status === 'approved'),
  })).filter(group => group.depts.length > 0), [periods])
  const emailDeliveryRows = useMemo<PayslipDeliveryRow[]>(() => approvedDepts.flatMap(({ period, dept }) =>
    deptEmps(dept).map(employee => ({
      period,
      dept,
      employee,
      payrollItemId: dept.emailItemIds?.[employee.id],
      status: dept.emailStatuses?.[employee.id] ?? 'waiting' as EmailStatus,
      hasEmail: Boolean(employee.email?.trim()),
    }))
  ), [approvedDepts])
  const sendAllPending = async () => {
    const targetRows = bulkTarget?.rows ?? []
    if (bulkSending || targetRows.length === 0) return
    setBulkSending(true)
    setBulkProgress(0)
    let sent = 0
    let failed = 0
    try {
      // Send one at a time to keep SMTP connections stable and give every
      // employee an independent delivery status in the database.
      for (const [index, row] of targetRows.entries()) {
        try {
          await sendPayslipEmail(row.payrollItemId!)
          sent += 1
        } catch {
          failed += 1
        }
        setBulkProgress(index + 1)
      }
      setShowBulkSendModal(false)
      setBulkTarget(null)
      showToast(failed > 0
        ? `ส่งสำเร็จ ${sent} ราย และส่งไม่สำเร็จ ${failed} ราย`
        : `ส่งสลิปสำเร็จ ${sent} ราย`, failed > 0 ? 'error' : 'success')
      // SMTP has already completed.  Refresh delivery badges in the background
      // so the success message and controls do not feel stalled by a second
      // full bootstrap request.
      void onReload().catch(() => undefined)
    } finally {
      setBulkSending(false)
    }
  }

  return (
    <div className="anim">
      <PageHeader title="สถานะการส่งสลิปเงินเดือน" subtitle="ติดตามสถานะ PDF และอีเมลสลิปเงินเดือนแยกรอบและฝ่าย" />
      {approvedDepts.length === 0 && <div className="card"><div className="empty-state"><div className="empty-icon">✉</div><div>ยังไม่มีฝ่ายที่ได้รับการอนุมัติ</div></div></div>}
      {approvedPeriods.map(({ period: p, depts }) => {
        const periodRows = emailDeliveryRows.filter(row => row.period.id === p.id)
        const missingEmailRows = periodRows.filter(row => !row.hasEmail)
        const bulkSendRows = periodRows.filter(row => row.hasEmail && row.payrollItemId && row.status !== 'sent')
        return (
          <section key={p.id} className="card" style={{ marginBottom: 20, padding: 0, overflow: 'hidden' }}>
            <div className="flex items-center justify-between gap-4 px-6 py-5 flex-wrap" style={{ background: 'linear-gradient(100deg, #F4F0FF, #F8FAFF)', borderBottom: '1px solid #E6DFFE' }}>
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--purple-600)', letterSpacing: '.04em', marginBottom: 3 }}>รอบเงินเดือน</div>
                <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 19 }}>{periodLabel(p)}</div>
                <div style={{ fontSize: 12.5, color: 'var(--text-secondary)', marginTop: 3 }}>วันที่จ่าย {formatBuddhistDate(p.payDate)} · {depts.length} ฝ่ายที่อนุมัติแล้ว</div>
              </div>
              {!readonly && <button className="btn btn-primary" disabled={bulkSendRows.length === 0 || bulkSending} onClick={() => {
                setBulkTarget({ periodLabel: periodLabel(p), rows: bulkSendRows, missingEmailCount: missingEmailRows.length })
                setShowBulkSendModal(true)
              }}>📨 ส่งอีเมลทั้งหมด{bulkSendRows.length > 0 ? ` (${bulkSendRows.length})` : ''}</button>}
            </div>
            {missingEmailRows.length > 0 && <div className="flex items-center justify-between gap-4 flex-wrap" style={{ margin: '16px 18px 0', padding: '12px 14px', borderRadius: 10, background: '#FFF8E8', border: '1px solid #F3D28B' }}>
              <div><strong style={{ color: '#9A5A00', fontSize: 13 }}>⚠️ พบ {missingEmailRows.length} รายที่ยังไม่มีอีเมล</strong><div style={{ fontSize: 12, color: '#7A5A24', marginTop: 2 }}>ระบบจะข้ามรายชื่อเหล่านี้ในการส่งของรอบนี้</div></div>
              {!readonly && <button className="btn btn-secondary btn-sm" onClick={onManageEmployees}>จัดการข้อมูลพนักงาน</button>}
            </div>}
            <div style={{ padding: 18, display: 'flex', flexDirection: 'column', gap: 14 }}>
            {depts.map(d => {
              const emps = deptEmps(d)
              const sentCount = emps.filter(e => d.emailStatuses?.[e.id] === 'sent').length
              return <div key={d.id} style={{ border: '1px solid var(--border)', borderRadius: 12, overflow: 'hidden' }}>
            <div className="flex items-center justify-between px-5 py-3" style={{ borderBottom: '1px solid rgba(0,0,0,0.07)', background: '#F0FDF4' }}>
              <div>
                <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 15 }}>{d.department}</div>
                <div style={{ fontSize: 12, color: 'var(--text-secondary)', marginTop: 2 }}>อนุมัติโดย {d.approvedBy ?? '–'} · {d.approvedAt ? formatBuddhistDate(d.approvedAt) : '–'}</div>
              </div>
              <div className="flex items-center gap-4"><div style={{ textAlign: 'right' }}><div style={{ fontSize: 11, color: 'var(--text-muted)' }}>ส่งสำเร็จ</div><div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 18, color: '#15803D' }}>{sentCount}/{emps.length}</div></div><span className="badge badge-approved">✓ อนุมัติแล้ว</span></div>
            </div>
            <table className="tbl">
              <thead>
                <tr>
                  <th>ชื่อ–นามสกุล</th>
                  <th>อีเมล</th>
                  <th>สถานะ PDF</th>
                  <th>สถานะอีเมล</th>
                  <th>วันที่ส่ง</th>
                  <th>ดำเนินการ</th>
                </tr>
              </thead>
              <tbody>
                {emps.map(e => {
                  const es = d.emailStatuses?.[e.id] ?? 'waiting'
                  const payrollItemId = d.emailItemIds?.[e.id]
                  const sentAt = d.emailSentAt?.[e.id]
                  const sendEmail = async () => {
                    if (!payrollItemId) return
                    setSendingId(payrollItemId)
                    try {
                      const { recipient } = await sendPayslipEmail(payrollItemId)
                      showToast(`ส่งสลิปไปที่ ${recipient} แล้ว`, 'success')
                      void onReload().catch(() => undefined)
                    } catch (error) {
                      showToast(error instanceof Error ? error.message : 'ส่งอีเมลไม่สำเร็จ', 'error')
                      void onReload().catch(() => undefined)
                    } finally {
                      setSendingId(null)
                    }
                  }
                  const openPayslip = async (download = false) => {
                    if (!payrollItemId) return
                    const previewWindow = download ? null : window.open('', '_blank')
                    try {
                      const pdf = await getPayslipPdf(payrollItemId)
                      const url = URL.createObjectURL(pdf)
                      if (download) {
                        const link = document.createElement('a')
                        link.href = url
                        link.download = `payslip-${e.id}.pdf`
                        link.click()
                      } else if (previewWindow) {
                        previewWindow.location.href = url
                      }
                      window.setTimeout(() => URL.revokeObjectURL(url), 60_000)
                    } catch (error) {
                      previewWindow?.close()
                      showToast(error instanceof Error ? error.message : 'โหลดสลิปไม่สำเร็จ', 'error')
                    }
                  }
                  const editingEmail = editingEmailCode === e.id
                  const saveEmail = async () => {
                    const nextEmail = emailDraft
                    if (!e.databaseId) { showToast('ไม่พบข้อมูลพนักงานสำหรับบันทึกอีเมล', 'error'); return }
                    if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(nextEmail)) { showToast('อีเมลต้องเป็นภาษาอังกฤษและไม่มีช่องว่าง', 'error'); return }
                    setSavingEmailCode(e.id)
                    try {
                      await updateEmployeeEmail(e.databaseId, nextEmail)
                      onEmployeeEmailUpdated(e.databaseId, nextEmail)
                      setEditingEmailCode(null)
                      setEmailDraft('')
                      showToast('บันทึกอีเมลพนักงานแล้ว', 'success')
                    } catch (error) {
                      showToast(error instanceof Error ? error.message : 'บันทึกอีเมลไม่สำเร็จ', 'error')
                    } finally {
                      setSavingEmailCode(null)
                    }
                  }
                  return (
                    <tr key={e.id}>
                      <td>{e.title}{e.firstName} {e.lastName}</td>
                      <td style={{ fontSize: 12, color: e.email?.trim() ? 'var(--text-secondary)' : '#B45309', fontWeight: e.email?.trim() ? 400 : 600, minWidth: 250 }}>
                        {editingEmail ? <div className="flex items-center gap-1" style={{ minWidth: 228 }}><input className="inp" autoFocus type="email" value={emailDraft} onChange={event => setEmailDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void saveEmail(); if (event.key === 'Escape') { setEditingEmailCode(null); setEmailDraft('') } }} style={{ height: 32, minWidth: 0, padding: '6px 9px', fontSize: 12 }} /><button className="btn btn-primary btn-xs" aria-busy={savingEmailCode === e.id} disabled={savingEmailCode === e.id} onClick={() => void saveEmail()}><BusyLabel busy={savingEmailCode === e.id} label="กำลังบันทึก…">บันทึก</BusyLabel></button></div>
                          : <div className="flex items-center gap-1"><span>{e.email?.trim() || '⚠️ ยังไม่มีอีเมล'}</span>{!readonly && <button type="button" aria-label={`แก้ไขอีเมล ${e.firstName} ${e.lastName}`} title="แก้ไขอีเมล" onClick={() => { setEditingEmailCode(e.id); setEmailDraft(e.email ?? '') }} style={{ border: 0, background: 'transparent', color: '#161616', cursor: 'pointer', padding: 3, display: 'inline-grid', placeItems: 'center' }}><PencilIcon /></button>}</div>}
                      </td>
                      <td><span className="badge badge-approved">✓ สร้างแล้ว</span></td>
                      <td><span className={`badge ${es === 'sent' ? 'badge-approved' : es === 'failed' ? 'badge-rejected' : 'badge-pending'}`}>{es === 'sent' ? '✓ ส่งสำเร็จ' : es === 'failed' ? '✕ ส่งไม่สำเร็จ' : '◔ รอส่ง'}</span></td>
                      <td style={{ fontSize: 12, color: 'var(--text-muted)' }}>{sentAt ? formatBuddhistDateTime(sentAt) : '–'}</td>
                      <td>
                        <div className="flex gap-1">
                          {payrollItemId && <button className="btn btn-ghost btn-xs" onClick={() => openPayslip()}>ดูสลิป</button>}
                          {payrollItemId && <button className="btn btn-ghost btn-xs" onClick={() => openPayslip(true)}>⬇ PDF</button>}
                          {!readonly && e.email?.trim() && payrollItemId && <button className="btn btn-secondary btn-xs" aria-busy={sendingId === payrollItemId} disabled={sendingId === payrollItemId} onClick={sendEmail}><BusyLabel busy={sendingId === payrollItemId} label="กำลังส่ง…">{es === 'sent' ? 'ส่งอีกครั้ง' : es === 'failed' ? 'ส่งซ้ำ' : 'ส่งอีเมล'}</BusyLabel></button>}
                          {!readonly && !e.email?.trim() && <button className="btn btn-secondary btn-xs" onClick={onManageEmployees}>เพิ่มอีเมล</button>}
                        </div>
                      </td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            </div>
            })}
            </div>
          </section>
        )
      })}
      {showBulkSendModal && (
        <Modal title="ยืนยันส่งสลิปทางอีเมล" onClose={() => !bulkSending && setShowBulkSendModal(false)}>
          <div className="flex flex-col gap-4">
            <div style={{ background: '#F6F3FF', border: '1px solid #DDD2FE', borderRadius: 10, padding: '14px 16px', fontSize: 13, lineHeight: 1.7 }}>
              ระบบจะส่งสลิป PDF ที่เข้ารหัสแล้วของรอบ <strong>{bulkTarget?.periodLabel}</strong> ให้ <strong>{bulkTarget?.rows.length ?? 0} ราย</strong> ที่อยู่ในสถานะรอส่งหรือส่งไม่สำเร็จ
              {(bulkTarget?.missingEmailCount ?? 0) > 0 && <><br />จะข้าม <strong>{bulkTarget?.missingEmailCount} ราย</strong> ที่ยังไม่มีอีเมล</>}
              <br /><span style={{ color: 'var(--text-secondary)' }}>รายการที่ส่งสำเร็จแล้วจะไม่ถูกส่งซ้ำจากปุ่มนี้</span>
            </div>
            {bulkSending && <div style={{ fontSize: 13, color: 'var(--purple-600)', fontWeight: 600 }}>กำลังส่ง {bulkProgress}/{bulkTarget?.rows.length ?? 0} ราย…</div>}
            <div className="flex gap-3 justify-end">
              <button className="btn btn-secondary" disabled={bulkSending} onClick={() => { setShowBulkSendModal(false); setBulkTarget(null) }}>ยกเลิก</button>
              <button className="btn btn-primary" aria-busy={bulkSending} disabled={bulkSending} onClick={() => void sendAllPending()}><BusyLabel busy={bulkSending} label="กำลังส่ง…">ยืนยันส่งอีเมล</BusyLabel></button>
            </div>
          </div>
        </Modal>
      )}
    </div>
  )
}

// ─── Annual Tax Report ────────────────────────────────────────────────────────

const downloadAnnualTaxExcel = async (yearBE: number, departmentLabel: string, reportLabel: string, rows: AnnualTaxRow[]) => {
  const ExcelJS = (await import('exceljs')).default
  const workbook = new ExcelJS.Workbook()
  workbook.creator = 'PayFlow'
  const sheet = workbook.addWorksheet(`${reportLabel} ${yearBE}`.slice(0, 31))
  const headers = ['ที่', 'ชื่อ-นามสกุล', 'ฝ่าย', 'ตำแหน่ง', ...TAX_MONTH_LABELS, 'รวม']
  const border = { top: { style: 'thin' as const }, left: { style: 'thin' as const }, bottom: { style: 'thin' as const }, right: { style: 'thin' as const } }
  const headerFill = { type: 'pattern' as const, pattern: 'solid' as const, fgColor: { argb: 'FFE5E7EB' } }
  sheet.pageSetup = { paperSize: 9, orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, margins: { left: .25, right: .25, top: .4, bottom: .4, header: .2, footer: .2 } }
  sheet.columns = headers.map((_, index) => ({ width: index === 0 ? 6 : index === 1 ? 26 : index === 2 ? 18 : index === 3 ? 24 : index === 16 ? 14 : 11 }))
  sheet.mergeCells('A1:Q1'); sheet.getCell('A1').value = 'เทศบาลเมืองตาคลี'; sheet.getCell('A1').font = { name: 'Tahoma', size: 15, bold: true }; sheet.getCell('A1').alignment = { horizontal: 'center' }
  sheet.mergeCells('A2:Q2'); sheet.getCell('A2').value = `${reportLabel}ประจำปี พ.ศ. ${yearBE}`; sheet.getCell('A2').font = { name: 'Tahoma', size: 12, bold: true }; sheet.getCell('A2').alignment = { horizontal: 'center' }
  sheet.mergeCells('A3:Q3'); sheet.getCell('A3').value = `ฝ่าย: ${departmentLabel}    |    วันที่พิมพ์: ${formatBuddhistDate(new Date(), true)}`; sheet.getCell('A3').font = { name: 'Tahoma', size: 9 }; sheet.getCell('A3').alignment = { horizontal: 'center' }
  ;['A4:A5', 'B4:B5', 'C4:C5', 'D4:D5', 'Q4:Q5'].forEach(range => sheet.mergeCells(range))
  sheet.mergeCells('E4:P4')
  ;['ที่', 'ชื่อ-นามสกุล', 'ฝ่าย', 'ตำแหน่ง'].forEach((value, index) => { sheet.getCell(4, index + 1).value = value })
  sheet.getCell('E4').value = reportLabel
  sheet.getCell('Q4').value = 'รวม'
  TAX_MONTH_LABELS.forEach((label, index) => { sheet.getCell(5, index + 5).value = label })
  for (let row = 4; row <= 5; row += 1) sheet.getRow(row).eachCell({ includeEmpty: true }, cell => { cell.font = { name: 'Tahoma', size: 9, bold: true }; cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true }; cell.fill = headerFill; cell.border = border })
  sheet.getRow(4).height = 19; sheet.getRow(5).height = 20
  const totals = Array.from({ length: 12 }, () => 0)
  rows.forEach((entry, index) => {
    entry.months.forEach((amount, month) => { totals[month] += amount })
    const row = sheet.addRow([index + 1, entry.full_name, entry.department_name, entry.position_name, ...entry.months.map((amount, month) => entry.approved_months?.[month] ? amount : '-'), entry.total])
    row.height = 18
    row.eachCell({ includeEmpty: true }, (cell, column) => { cell.font = { name: 'Tahoma', size: 9 }; cell.border = border; cell.alignment = { horizontal: column >= 5 ? 'right' : column === 1 ? 'center' : 'left', vertical: 'middle', wrapText: false }; if (column >= 5 && typeof cell.value === 'number') cell.numFmt = '#,##0.00' })
  })
  const totalRow = sheet.addRow(['รวมทั้งสิ้น', '', '', '', ...totals, totals.reduce((sum, amount) => sum + amount, 0)])
  sheet.mergeCells(`A${totalRow.number}:D${totalRow.number}`)
  totalRow.eachCell({ includeEmpty: true }, (cell, column) => { cell.font = { name: 'Tahoma', size: 9, bold: true }; cell.border = border; cell.fill = headerFill; cell.alignment = { horizontal: column >= 5 ? 'right' : 'center', vertical: 'middle' }; if (column >= 5) cell.numFmt = '#,##0.00' })
  const raw = await workbook.xlsx.writeBuffer()
  const url = URL.createObjectURL(new Blob([raw], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' }))
  const anchor = document.createElement('a'); anchor.href = url; anchor.download = `${reportLabel}_${departmentLabel.replace(/[\\/:*?"<>|]/g, '-')}_${yearBE}.xlsx`; anchor.click(); URL.revokeObjectURL(url)
}

const printAnnualTaxReport = (yearBE: number, departmentLabel: string, reportLabel: string, rows: AnnualTaxRow[]) => {
  const totals = Array.from({ length: 12 }, () => 0)
  const body = rows.map((entry, index) => {
    entry.months.forEach((amount, month) => { totals[month] += amount })
    return `<tr><td class="center">${index + 1}</td><td>${escapeMarkup(entry.full_name)}</td><td>${escapeMarkup(entry.department_name)}</td><td>${escapeMarkup(entry.position_name)}</td>${entry.months.map((amount, month) => `<td class="num">${entry.approved_months?.[month] ? thb(amount) : '–'}</td>`).join('')}<td class="num">${thb(entry.total)}</td></tr>`
  }).join('') || `<tr><td colspan="17" class="empty">ยังไม่มีข้อมูล${escapeMarkup(reportLabel)}จากรอบเงินเดือนที่อนุมัติแล้ว</td></tr>`
  const grandTotal = totals.reduce((sum, amount) => sum + amount, 0)
  const printedAt = formatBuddhistDate(new Date(), true)
  return printHtmlInHiddenFrame(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>${escapeMarkup(reportLabel)} ประจำปี ${yearBE}</title><style>@page{size:A4 landscape;margin:9mm 7mm 15mm}@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}.report-footer{display:block}}*{box-sizing:border-box}body{margin:0;font-family:Tahoma,sans-serif;color:#111;font-size:7pt;padding-bottom:7mm}.report-header{display:grid;grid-template-columns:1fr 1.4fr 1fr;align-items:end;min-height:22mm;margin-bottom:3mm}.header-left{font-size:7.5pt;line-height:1.45}.header-left div{white-space:nowrap}.header-center{text-align:center}.municipality{display:flex;align-items:center;justify-content:center;gap:3mm}.municipality img{width:12mm;height:12mm;object-fit:contain}.municipality h1{margin:0;font-size:15pt;line-height:1.2}.header-center h2{margin:1px 0 0;font-size:10.5pt;line-height:1.25}.header-center h3{margin:1px 0 0;font-size:9pt;line-height:1.25}.header-center p{margin:1px 0 0;font-size:8pt;font-weight:700}.report-footer{position:fixed;right:0;bottom:-10mm;text-align:right;font-size:6.5pt;color:#555;white-space:nowrap}table{border-collapse:collapse;width:100%;table-layout:fixed}thead{display:table-header-group}tfoot{display:table-row-group}tr{break-inside:avoid;page-break-inside:avoid}th,td{border:.45pt solid #555;padding:3px 2px;vertical-align:middle;line-height:1.2}thead th{background:#e5e7eb;text-align:center;font-weight:700;font-size:7pt}tbody td{white-space:nowrap}td.center{text-align:center}td.num{text-align:right;font-variant-numeric:tabular-nums}td.empty{text-align:center;padding:12px;color:#64748b}tfoot td{background:#e5e7eb;font-weight:700}.c-no{width:3%}.c-name{width:14%}.c-dept{width:9%}.c-pos{width:13%}.c-month{width:4.2%}.c-total{width:7.6%}</style></head><body><header class="report-header"><div class="header-left"><div><b>วันที่พิมพ์ :</b> ${escapeMarkup(printedAt)}</div><div>1 ซ.ประชาตาคลี 3 ต.ตาคลี</div><div>อ.ตาคลี จ.นครสวรรค์&nbsp;&nbsp;60140</div></div><div class="header-center"><div class="municipality"><img src="${takhliLogo}" alt="ตราเทศบาลเมืองตาคลี"><h1>เทศบาลเมืองตาคลี</h1></div><h2>${escapeMarkup(reportLabel)}</h2><h3>${escapeMarkup(departmentLabel)}</h3><p>ประจำปี พ.ศ. ${yearBE}</p></div><div></div></header><div class="report-footer">เอกสารรายงานนี้ออกโดยระบบจัดทำสลิปเงินเดือน PayFlow</div><table><colgroup><col class="c-no"><col class="c-name"><col class="c-dept"><col class="c-pos">${Array.from({ length: 12 }, () => '<col class="c-month">').join('')}<col class="c-total"></colgroup><thead><tr><th rowspan="2">ที่</th><th rowspan="2">ชื่อ-นามสกุล</th><th rowspan="2">หน่วยงาน</th><th rowspan="2">ตำแหน่ง</th><th colspan="12">${escapeMarkup(reportLabel)}</th><th rowspan="2">รวม</th></tr><tr>${TAX_MONTH_LABELS.map(label => `<th>${label}</th>`).join('')}</tr></thead><tbody>${body}</tbody><tfoot><tr><td colspan="4">รวมทั้งสิ้น</td>${totals.map(amount => `<td class="num">${thb(amount)}</td>`).join('')}<td class="num">${thb(grandTotal)}</td></tr></tfoot></table></body></html>`)
}

function AnnualTaxReportPage({ role, periods, departments, userDepartment, showToast }: { role: Role; periods: PayrollPeriod[]; departments: Department[]; userDepartment: string | null; showToast: (msg: string, type?: 'success' | 'error') => void }) {
  const reportYears = useMemo(() => Array.from(new Set(periods.map(period => period.year + 543))).sort((a, b) => b - a), [periods])
  const [yearBE, setYearBE] = useState(reportYears[0] ?? new Date().getFullYear() + 543)
  const [departmentValue, setDepartmentValue] = useState('')
  const [reportType, setReportType] = useState<AnnualReportType>('tax')
  const [rows, setRows] = useState<AnnualTaxRow[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [exporting, setExporting] = useState(false)
  const selectedDepartmentId = departmentValue ? Number(departmentValue) : undefined
  const selectedDepartmentLabel = departments.find(department => department.id === selectedDepartmentId)?.name ?? 'ทุกฝ่าย'
  const reportLabel = reportType === 'tax'
    ? 'รายการนำส่งภาษี'
    : reportType === 'social_security'
      ? 'รายงานสรุปเงินสมทบประกันสังคมประจำปี'
      : 'รายงานสรุปรายได้ประจำปี'
  const reportDataVersion = useMemo(() => periods.flatMap(period => period.depts.map(department =>
    `${department.databaseId ?? department.id}:${department.status}:${department.editVersion ?? 0}:${department.approvedAt ?? ''}`
  )).join('|'), [periods])

  useEffect(() => { if (reportYears.length && !reportYears.includes(yearBE)) setYearBE(reportYears[0]) }, [reportYears, yearBE])
  useEffect(() => {
    let active = true
    setLoading(true); setLoadError('')
    getAnnualTaxReport(yearBE - 543, selectedDepartmentId, reportType).then(data => { if (active) setRows(data) }).catch(error => { if (active) { setRows([]); setLoadError(error instanceof Error ? error.message : 'ไม่สามารถโหลดรายงานประจำปีได้') } }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [yearBE, selectedDepartmentId, reportType, reportDataVersion])

  const monthlyTotals = Array.from({ length: 12 }, (_, month) => rows.reduce((sum, row) => sum + (row.months[month] || 0), 0))
  const total = monthlyTotals.reduce((sum, amount) => sum + amount, 0)
  return <div className="anim">
    <PageHeader title="รายงานประจำปี" subtitle="สรุปรายการนำส่งภาษี รายได้ และเงินสมทบประกันสังคมจากรอบเงินเดือนที่อนุมัติแล้ว" actions={<button className="btn btn-secondary" disabled={loading || Boolean(loadError)} onClick={() => { if (!printAnnualTaxReport(yearBE, selectedDepartmentLabel, reportLabel, rows)) showToast('ไม่สามารถเปิดหน้าต่างพิมพ์ได้ กรุณาลองใหม่', 'error') }}>🖨️ พิมพ์รายงาน</button>} />
    <div className="card" style={{ padding: '14px 18px', marginBottom: 16 }}><div className="flex items-end gap-3 flex-wrap"><FormField label="ประเภทรายงาน"><AppSelect className="inp" style={{ width: 290 }} value={reportType} onChange={event => setReportType(event.target.value as AnnualReportType)}><option value="tax">รายการนำส่งภาษี</option><option value="income">รายงานสรุปรายได้ประจำปี</option><option value="social_security">รายงานสรุปเงินสมทบประกันสังคมประจำปี</option></AppSelect></FormField><FormField label="ปี (พ.ศ.)"><AppSelect className="inp" style={{ width: 180 }} value={String(yearBE)} onChange={event => setYearBE(Number(event.target.value))}>{(reportYears.length ? reportYears : [yearBE]).map(year => <option key={year} value={year}>{year}</option>)}</AppSelect></FormField><FormField label="ฝ่าย"><AppSelect className="inp" style={{ width: 260 }} value={departmentValue} onChange={event => setDepartmentValue(event.target.value)}><option value="">ทุกฝ่าย</option>{departments.filter(department => department.is_active).map(department => <option key={department.id} value={department.id}>{department.name}</option>)}</AppSelect></FormField><span style={{ fontSize: 12.5, color: 'var(--text-secondary)', paddingBottom: 10 }}>แสดงเฉพาะรอบเงินเดือนที่อนุมัติแล้ว</span></div></div>
    <div className="card" style={{ padding: 0, overflowX: 'auto' }}><div className="px-6 py-4 flex items-center justify-between" style={{ borderBottom: '1px solid rgba(0,0,0,.07)' }}><div><div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 16 }}>{reportLabel}</div><div style={{ color: 'var(--text-secondary)', fontSize: 12.5, marginTop: 3 }}>ปี พ.ศ. {yearBE} · {selectedDepartmentLabel}</div></div><div style={{ fontWeight: 700, color: 'var(--purple-600)' }}>รวม {thb(total)} บาท</div></div><table className="tbl" style={{ minWidth: 1480 }}><thead><tr><th rowSpan={2} style={{ width: 52 }}>ที่</th><th rowSpan={2} style={{ minWidth: 190 }}>ชื่อ-นามสกุล</th><th rowSpan={2} style={{ minWidth: 145 }}>ฝ่าย</th><th rowSpan={2} style={{ minWidth: 190 }}>ตำแหน่ง</th><th colSpan={12} style={{ textAlign: 'center' }}>{reportLabel}</th><th rowSpan={2} style={{ minWidth: 115, textAlign: 'right' }}>รวม</th></tr><tr>{TAX_MONTH_LABELS.map(label => <th key={label} style={{ minWidth: 77, textAlign: 'right' }}>{label}</th>)}</tr></thead><tbody>{loading ? <tr><td colSpan={17} style={{ textAlign: 'center', padding: 28, color: 'var(--text-secondary)' }}>กำลังโหลดรายงาน…</td></tr> : loadError ? <tr><td colSpan={17} style={{ textAlign: 'center', padding: 28, color: '#B91C1C' }}>{loadError}</td></tr> : rows.length === 0 ? <tr><td colSpan={17} style={{ textAlign: 'center', padding: 28, color: 'var(--text-secondary)' }}>ยังไม่มีข้อมูล{reportLabel}จากรอบเงินเดือนที่อนุมัติแล้ว</td></tr> : rows.map((row, index) => <tr key={`${row.employee_id}-${row.department_name}`}><td style={{ textAlign: 'center' }}>{index + 1}</td><td>{row.full_name}</td><td>{row.department_name}</td><td>{row.position_name}</td>{row.months.map((amount, month) => <td key={month} style={{ textAlign: 'right', fontVariantNumeric: 'tabular-nums' }}>{row.approved_months?.[month] ? thb(amount) : '–'}</td>)}<td style={{ textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{thb(row.total)}</td></tr>)}</tbody><tfoot>{!loading && !loadError && <tr><td colSpan={4} style={{ fontWeight: 700 }}>รวมทั้งสิ้น</td>{monthlyTotals.map((amount, month) => <td key={month} style={{ textAlign: 'right', fontWeight: 700, fontVariantNumeric: 'tabular-nums' }}>{thb(amount)}</td>)}<td style={{ textAlign: 'right', fontWeight: 700, color: 'var(--purple-600)', fontVariantNumeric: 'tabular-nums' }}>{thb(total)}</td></tr>}</tfoot></table></div>
  </div>
}

type ReportMode = 'monthly' | 'annual'

type MonthlyItemSummary = { code: string; name: string; employeeIds: Set<number>; total: number }
type MonthlyDepartmentSummary = {
  status: DeptStatus
  departmentName: string
  employeeIds: Set<number>
  salary: number
  totalEarnings: number
  totalDeductions: number
  net: number
  earnings: MonthlyItemSummary[]
  deductions: MonthlyItemSummary[]
}

const buildMonthlyDepartmentSummaries = (rows: MonthlyPayrollRow[]): MonthlyDepartmentSummary[] => {
  const groups = new Map<string, MonthlyDepartmentSummary & { earningMap: Map<string, MonthlyItemSummary>; deductionMap: Map<string, MonthlyItemSummary> }>()
  rows.forEach(row => {
    let group = groups.get(row.department_name)
    if (!group) {
      group = { departmentName: row.department_name, status: batchStatus(row.batch_status ?? 'APPROVED'), employeeIds: new Set<number>(), salary: 0, totalEarnings: 0, totalDeductions: 0, net: 0, earnings: [], deductions: [], earningMap: new Map(), deductionMap: new Map() }
      groups.set(row.department_name, group)
    }
    group.employeeIds.add(row.employee_id)
    group.salary += row.base_salary
    group.totalEarnings += row.total_earnings
    group.totalDeductions += row.total_deductions
    group.net += row.net_pay
    const salaryItem = group.earningMap.get('BASE_SALARY') ?? { code: 'BASE_SALARY', name: 'เงินเดือน', employeeIds: new Set<number>(), total: 0 }
    salaryItem.employeeIds.add(row.employee_id)
    salaryItem.total += row.base_salary
    group.earningMap.set('BASE_SALARY', salaryItem)
    row.lines.forEach(line => {
      if (!line.amount) return
      const target = line.category === 'EARNING' ? group!.earningMap : group!.deductionMap
      const current = target.get(line.code) ?? { code: line.code, name: line.name, employeeIds: new Set<number>(), total: 0 }
      current.employeeIds.add(row.employee_id)
      current.total += line.amount
      target.set(line.code, current)
    })
  })
  return Array.from(groups.values()).map(group => ({
    departmentName: group.departmentName,
    status: group.status,
    employeeIds: group.employeeIds,
    salary: group.salary,
    totalEarnings: group.totalEarnings,
    totalDeductions: group.totalDeductions,
    net: group.net,
    earnings: Array.from(group.earningMap.values()),
    deductions: Array.from(group.deductionMap.values()),
  }))
}

type MonthlyReportSection = 'summary' | 'matrix'
type MonthlyMatrixRow = { code: string; name: string; byDepartment: number[]; total: number }

const buildMonthlyMatrix = (summaries: MonthlyDepartmentSummary[]) => {
  const collect = (pick: (group: MonthlyDepartmentSummary) => MonthlyItemSummary[]): MonthlyMatrixRow[] => {
    const names = new Map<string, string>()
    summaries.forEach(group => pick(group).forEach(item => { if (!names.has(item.code)) names.set(item.code, item.name) }))
    return Array.from(names, ([code, name]) => {
      const byDepartment = summaries.map(group => pick(group).find(item => item.code === code)?.total ?? 0)
      return { code, name, byDepartment, total: byDepartment.reduce((sum, value) => sum + value, 0) }
    })
  }
  return { earnings: collect(group => group.earnings), deductions: collect(group => group.deductions) }
}

const printMonthlyPayrollReport = (
  yearBE: number,
  month: number,
  departmentLabel: string,
  organizationLabel: string,
  rows: MonthlyPayrollRow[],
  receipts: ReceiptsSummaryRow[],
  sections: MonthlyReportSection[],
) => {
  const summaries = buildMonthlyDepartmentSummaries(rows)
  const matrix = buildMonthlyMatrix(summaries)
  const totals = summaries.reduce((total, group) => ({ earnings: total.earnings + group.totalEarnings, deductions: total.deductions + group.totalDeductions, net: total.net + group.net }), { earnings: 0, deductions: 0, net: 0 })
  const cell = (amount: number) => amount ? thb(amount) : '–'
  const noData = 'ยังไม่มีข้อมูลเงินเดือนของเดือนนี้'
  const summaryBody = receipts.map(item => `<tr><td class="center">${item.no}</td><td>${escapeMarkup(item.label)}</td><td class="num">${thb(item.amount)}</td></tr>`).join('') || `<tr><td colspan="3" class="empty">${noData}</td></tr>`
  const receiptsTotal = receipts.reduce((sum, item) => sum + item.amount, 0)
  const itemRows = (items: MonthlyMatrixRow[]) => items.map(item => `<tr><td class="lb">${escapeMarkup(item.name)}</td>${item.byDepartment.map(amount => `<td class="num">${cell(amount)}</td>`).join('')}<td class="num tot">${thb(item.total)}</td></tr>`).join('')
  const totalRow = (cls: string, label: string, amounts: number[], total: number) => `<tr class="${cls}"><td class="lb">${label}</td>${amounts.map(amount => `<td class="num">${thb(amount)}</td>`).join('')}<td class="num">${thb(total)}</td></tr>`
  const columnCount = summaries.length + 2
  const matrixBody = summaries.length === 0
    ? `<tr><td colspan="${columnCount}" class="empty">${noData}</td></tr>`
    : `<tr class="sec-in"><td colspan="${columnCount}">รายการรับ</td></tr>${itemRows(matrix.earnings)}${totalRow('sum-in', 'รวมรายการรับ', summaries.map(group => group.totalEarnings), totals.earnings)}<tr class="sec-out"><td colspan="${columnCount}">รายการหัก</td></tr>${itemRows(matrix.deductions)}${totalRow('sum-out', 'รวมรายการหัก', summaries.map(group => group.totalDeductions), totals.deductions)}${totalRow('net', 'ยอดรับสุทธิ', summaries.map(group => group.net), totals.net)}`
  const summarySection = `<section><h3>1. สรุปรายการรับรวมทุกกอง/ฝ่าย แยกตามประเภท</h3><table class="summary"><thead><tr><th style="width:8%">ที่</th><th>รายการ</th><th style="width:26%">ยอดรวม (บาท)</th></tr></thead><tbody>${summaryBody}</tbody>${receipts.length ? `<tfoot><tr><td colspan="2">รวมทั้งสิ้น</td><td class="num">${thb(receiptsTotal)}</td></tr></tfoot>` : ''}</table></section>`
  const matrixSection = `<section><h3>2. รายงานแจกแจงรายการรับ–รายการหัก</h3><table class="matrix"><thead><tr><th class="lb">รายการ</th>${summaries.map(group => `<th>${escapeMarkup(group.departmentName)}</th>`).join('')}<th>รวม</th></tr></thead><tbody>${matrixBody}</tbody></table></section>`
  const body = sections.map(section => section === 'summary' ? summarySection : matrixSection).join('')
  const printedAt = formatBuddhistDate(new Date(), true)
  return printHtmlInHiddenFrame(`<!doctype html><html lang="th"><head><meta charset="utf-8"><title>รายงานเงินเดือนประจำเดือน</title><style>@page{size:A4 landscape;margin:9mm 7mm 15mm}@media print{body{-webkit-print-color-adjust:exact;print-color-adjust:exact}}*{box-sizing:border-box}body{margin:0;font-family:Tahoma,sans-serif;color:#111;font-size:7.5pt;padding-bottom:7mm}.head{text-align:center;margin-bottom:3mm}.head h1{font-size:14pt;margin:0}.head h2{font-size:10pt;margin:1mm 0}.meta{font-size:7pt}.footer{position:fixed;right:0;bottom:-10mm;font-size:6.5pt;color:#555}section{margin-top:3mm;break-inside:auto}section+section{break-before:page}h3{font-size:8.5pt;margin:0;padding:3px 5px;border:.45pt solid #555;border-bottom:0;background:#fffbcf}table{border-collapse:collapse;width:100%;table-layout:fixed}thead{display:table-header-group}tr{break-inside:avoid}th,td{border:.45pt solid #555;padding:3px 3px;vertical-align:middle;line-height:1.2;overflow-wrap:anywhere}th{background:#e5e7eb;text-align:center}td.num{text-align:right;font-variant-numeric:tabular-nums}td.center{text-align:center}td.empty{text-align:center;padding:12px;color:#64748b}tfoot td{font-weight:700;background:#f0ebff}.matrix th.lb,.matrix td.lb{width:15%;text-align:left}.matrix td.tot{font-weight:700}.sec-in td{background:#f0fdf4;color:#15803d;font-weight:700}.sec-out td{background:#ffe7e0;color:#b91c1c;font-weight:700}.sum-in td{background:#f0fdf4;color:#15803d;font-weight:700}.sum-out td{background:#ffe7e0;color:#b91c1c;font-weight:700}.net td{background:#ede9fe;font-weight:700}</style></head><body><header class="head"><h1>เทศบาลเมืองตาคลี</h1><h2>รายงานเงินเดือนประจำเดือน${MONTH_TH[month]} พ.ศ. ${yearBE}</h2><div class="meta">ฝ่าย: ${escapeMarkup(departmentLabel)} · หน่วยงาน: ${escapeMarkup(organizationLabel)} · วันที่พิมพ์: ${escapeMarkup(printedAt)}</div></header><div class="footer">เอกสารรายงานนี้ออกโดยระบบจัดทำสลิปเงินเดือน PayFlow</div>${body}</body></html>`)
}

function CombinedReportsPage({ role, periods, departments, organizations, userDepartment, showToast }: { role: Role; periods: PayrollPeriod[]; departments: Department[]; organizations: Organization[]; userDepartment: string | null; showToast: (msg: string, type?: 'success' | 'error') => void }) {
  const availableYears = useMemo(() => Array.from(new Set(periods.map(period => period.year + 543))).sort((a, b) => b - a), [periods])
  const latestPeriod = periods[0]
  const [mode, setMode] = useState<ReportMode>('monthly')
  const [yearBE, setYearBE] = useState(availableYears[0] ?? new Date().getFullYear() + 543)
  const [month, setMonth] = useState(latestPeriod?.month ?? new Date().getMonth() + 1)
  const [departmentValue, setDepartmentValue] = useState('')
  const activeReportDepartments = useMemo(() => departments.filter(department => department.is_active), [departments])
  const [monthlyDepartmentIds, setMonthlyDepartmentIds] = useState<number[]>([])
  const [organizationValue, setOrganizationValue] = useState('')
  const [annualType, setAnnualType] = useState<AnnualReportType>('tax')
  const [annualRows, setAnnualRows] = useState<AnnualTaxRow[]>([])
  const [monthlyRows, setMonthlyRows] = useState<MonthlyPayrollRow[]>([])
  const [receiptsSummary, setReceiptsSummary] = useState<ReceiptsSummaryRow[]>([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const selectedDepartmentId = departmentValue ? Number(departmentValue) : undefined
  const selectedOrganizationId = organizationValue ? Number(organizationValue) : undefined
  const departmentLabel = departments.find(department => department.id === selectedDepartmentId)?.name ?? 'ทุกฝ่าย'
  const monthlyDepartmentLabel = monthlyDepartmentIds.length === activeReportDepartments.length
    ? 'ทุกฝ่าย'
    : activeReportDepartments.filter(department => monthlyDepartmentIds.includes(department.id)).map(department => department.name).join(', ') || 'ยังไม่ได้เลือกฝ่าย'
  const organizationLabel = organizations.find(organization => organization.id === selectedOrganizationId)?.name ?? 'ทุกหน่วยงาน'
  const annualLabel = annualType === 'tax' ? 'รายการนำส่งภาษี' : annualType === 'social_security' ? 'รายงานสรุปเงินสมทบประกันสังคมประจำปี' : 'รายงานสรุปรายได้ประจำปี'
  const dataVersion = useMemo(() => periods.flatMap(period => period.depts.map(department => `${department.databaseId ?? department.id}:${department.status}:${department.editVersion ?? 0}:${department.approvedAt ?? ''}`)).join('|'), [periods])

  useEffect(() => {
    setMonthlyDepartmentIds(current => current.length ? current.filter(id => activeReportDepartments.some(department => department.id === id)) : activeReportDepartments.map(department => department.id))
  }, [activeReportDepartments])

  useEffect(() => {
    let active = true
    setLoading(true); setLoadError('')
    const monthlyRequest = monthlyDepartmentIds.length === 0
      ? Promise.resolve({ rows: [] as MonthlyPayrollRow[], receipts_summary: [] as ReceiptsSummaryRow[] })
      : monthlyDepartmentIds.length === activeReportDepartments.length
        ? getMonthlyPayrollReport(yearBE - 543, month, undefined, selectedOrganizationId)
        : Promise.all(monthlyDepartmentIds.map(departmentId => getMonthlyPayrollReport(yearBE - 543, month, departmentId, selectedOrganizationId))).then(reports => ({ rows: reports.flatMap(report => report.rows), receipts_summary: mergeReceiptsSummaries(reports.map(report => report.receipts_summary)) }))
    const request = mode === 'monthly'
      ? monthlyRequest.then(data => { if (active) { setMonthlyRows(data.rows); setReceiptsSummary(data.receipts_summary) } })
      : getAnnualTaxReport(yearBE - 543, selectedDepartmentId, annualType).then(data => { if (active) setAnnualRows(data) })
    request.catch(error => { if (active) { if (mode === 'monthly') { setMonthlyRows([]); setReceiptsSummary([]) } else setAnnualRows([]); setLoadError(error instanceof Error ? error.message : 'ไม่สามารถโหลดรายงานได้') } }).finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [mode, yearBE, month, selectedDepartmentId, selectedOrganizationId, annualType, dataVersion, monthlyDepartmentIds, activeReportDepartments.length])

  const departmentSummaries = useMemo(() => buildMonthlyDepartmentSummaries(monthlyRows), [monthlyRows])
  const annualMonthlyTotals = Array.from({ length: 12 }, (_, index) => annualRows.reduce((sum, row) => sum + (row.months[index] || 0), 0))
  const annualTotal = annualMonthlyTotals.reduce((sum, value) => sum + value, 0)
  const monthlyTotals = departmentSummaries.reduce((total, group) => ({ employees: total.employees + group.employeeIds.size, salary: total.salary + group.salary, earnings: total.earnings + group.totalEarnings, deductions: total.deductions + group.totalDeductions, net: total.net + group.net }), { employees: 0, salary: 0, earnings: 0, deductions: 0, net: 0 })
  const printMonthly = (sections: MonthlyReportSection[]) => {
    if (!printMonthlyPayrollReport(yearBE, month, monthlyDepartmentLabel, organizationLabel, monthlyRows, receiptsSummary, sections)) showToast('ไม่สามารถเปิดหน้าต่างพิมพ์ได้ กรุณาลองใหม่', 'error')
  }
  const print = () => {
    if (mode === 'monthly') { printMonthly(['summary', 'matrix']); return }
    if (!printAnnualTaxReport(yearBE, departmentLabel, annualLabel, annualRows)) showToast('ไม่สามารถเปิดหน้าต่างพิมพ์ได้ กรุณาลองใหม่', 'error')
  }
  const monthlyMatrix = useMemo(() => buildMonthlyMatrix(departmentSummaries), [departmentSummaries])

  return <div className="anim">
    <PageHeader title="รายงาน" subtitle="เรียกดูและพิมพ์รายงานเงินเดือนแบบรายเดือนหรือรายปี" actions={<button className="btn btn-secondary" disabled={loading || Boolean(loadError)} onClick={print}>🖨️ พิมพ์รายงาน</button>} />
    <div role="tablist" aria-label="เลือกรูปแบบรายงาน" style={{ display: 'flex', gap: 28, borderBottom: '1px solid rgba(0,0,0,.10)', marginBottom: 16 }}>
      {([['monthly', 'รายเดือน'], ['annual', 'รายปี']] as const).map(([value, label]) => <button key={value} type="button" role="tab" aria-selected={mode === value} onClick={() => setMode(value)} style={{ appearance: 'none', background: 'transparent', border: 0, borderBottom: mode === value ? '3px solid var(--purple-600)' : '3px solid transparent', color: mode === value ? 'var(--purple-600)' : 'var(--text-secondary)', padding: '9px 4px 8px', fontFamily: 'var(--font-display)', fontSize: 14, fontWeight: mode === value ? 700 : 500, cursor: 'pointer' }}>{label}</button>)}
    </div>
    <div className="card" style={{ padding: '14px 18px', marginBottom: 16 }}><div className="flex items-end gap-3 flex-wrap">
      {mode === 'annual' && <FormField label="ประเภทรายงาน"><AppSelect className="inp" style={{ width: 300 }} value={annualType} onChange={event => setAnnualType(event.target.value as AnnualReportType)}><option value="tax">รายการนำส่งภาษี</option><option value="income">รายงานสรุปรายได้ประจำปี</option><option value="social_security">รายงานสรุปเงินสมทบประกันสังคมประจำปี</option></AppSelect></FormField>}
      {mode === 'monthly' && <FormField label="เดือน"><AppSelect className="inp" style={{ width: 170 }} value={String(month)} onChange={event => setMonth(Number(event.target.value))}>{MONTH_TH.slice(1).map((label, index) => <option key={label} value={index + 1}>{label}</option>)}</AppSelect></FormField>}
      <FormField label="ปี (พ.ศ.)"><AppSelect className="inp" style={{ width: 160 }} value={String(yearBE)} onChange={event => setYearBE(Number(event.target.value))}>{(availableYears.length ? availableYears : [yearBE]).map(year => <option key={year} value={year}>{year}</option>)}</AppSelect></FormField>
      {mode === 'monthly' ? <FormField label="ฝ่าย/กอง"><details className="multi-select-filter"><summary>{monthlyDepartmentLabel}</summary><div className="multi-select-options"><label><input type="checkbox" checked={monthlyDepartmentIds.length === activeReportDepartments.length} onChange={event => setMonthlyDepartmentIds(event.target.checked ? activeReportDepartments.map(department => department.id) : [])} /> ทั้งหมด</label>{activeReportDepartments.map(department => <label key={department.id}><input type="checkbox" checked={monthlyDepartmentIds.includes(department.id)} onChange={event => setMonthlyDepartmentIds(current => event.target.checked ? [...current, department.id] : current.filter(id => id !== department.id))} /> {department.name}</label>)}</div></details></FormField> : <FormField label="ฝ่าย/กอง"><AppSelect className="inp" style={{ width: 230 }} value={departmentValue} onChange={event => setDepartmentValue(event.target.value)}><option value="">ทุกฝ่าย/กอง</option>{activeReportDepartments.map(department => <option key={department.id} value={department.id}>{department.name}</option>)}</AppSelect></FormField>}
      <span style={{ fontSize: 12.5, color: 'var(--text-secondary)', paddingBottom: 10 }}>{mode === 'annual' ? 'แสดงเฉพาะรอบเงินเดือนที่อนุมัติแล้ว' : 'แสดงรอบเงินเดือนปัจจุบันของทุกสถานะ รวมฉบับแบบร่าง'}</span>
    </div></div>
    {mode === 'monthly' ? <>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 12, marginBottom: 16 }}><KpiCard label="พนักงานทั้งหมด" value={String(monthlyTotals.employees)} unit="คน" icon="◉" accent="#8B5CF6" /><KpiCard label="รวมรายการรับ" value={thb(monthlyTotals.earnings)} unit="บาท" icon="▲" accent="#22C55E" /><KpiCard label="รวมรายการหัก" value={thb(monthlyTotals.deductions)} unit="บาท" icon="▼" accent="#EF4444" /><KpiCard label="ยอดรับสุทธิรวม" value={thb(monthlyTotals.net)} unit="บาท" icon="◈" accent="#3B82F6" /></div>
      <div className="card" style={{ padding: 0, overflow: 'hidden', marginBottom: 16 }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, padding: '16px 24px', borderBottom: '1px solid rgba(0,0,0,.07)' }}><div><div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 16 }}>1. สรุปรายการรับรวมทุกกอง/ฝ่าย แยกตามประเภท</div><div style={{ color: 'var(--text-secondary)', fontSize: 12.5, marginTop: 3 }}>{MONTH_TH[month]} พ.ศ. {yearBE} · ยอดรวมของเทศบาลเมืองตาคลี และค่าใช้จ่ายที่ให้แต่ละหน่วยงาน</div></div><button type="button" className="btn btn-secondary" style={{ whiteSpace: 'nowrap', flexShrink: 0, marginLeft: 'auto' }} disabled={loading || Boolean(loadError)} onClick={() => printMonthly(['summary'])}>พิมพ์รายงานแบบ A4</button></div>
        <div className="rp-t1w"><table className="rp-t1"><thead><tr><th style={{ width: 64, textAlign: 'center' }}>ที่</th><th>รายการ</th><th className="num" style={{ width: 240 }}>ยอดรวม (บาท)</th></tr></thead><tbody>{loading ? <tr><td colSpan={3} style={{ textAlign: 'center', padding: 28 }}>กำลังโหลดรายงาน…</td></tr> : loadError ? <tr><td colSpan={3} style={{ textAlign: 'center', padding: 28, color: '#B91C1C' }}>{loadError}</td></tr> : receiptsSummary.length === 0 ? <tr><td colSpan={3} style={{ textAlign: 'center', padding: 28, color: 'var(--text-secondary)' }}>ยังไม่มีข้อมูลเงินเดือนของเดือนนี้</td></tr> : receiptsSummary.map(item => <tr key={item.no}><td className="k">{item.no}</td><td>{item.label}</td><td className="num">{thb(item.amount)}</td></tr>)}</tbody>{!loading && !loadError && receiptsSummary.length > 0 && <tfoot><tr><td colSpan={2}>รวมทั้งสิ้น</td><td className="num">{thb(receiptsSummary.reduce((sum, item) => sum + item.amount, 0))}</td></tr></tfoot>}</table></div>
      </div>
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 16, padding: '16px 24px', borderBottom: '1px solid rgba(0,0,0,.07)' }}><div><div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 16 }}>2. รายงานแจกแจงรายการรับ–รายการหัก</div><div style={{ color: 'var(--text-secondary)', fontSize: 12.5, marginTop: 3 }}>{MONTH_TH[month]} พ.ศ. {yearBE} · {monthlyDepartmentLabel} · {organizationLabel}</div></div><button type="button" className="btn btn-secondary" style={{ whiteSpace: 'nowrap', flexShrink: 0, marginLeft: 'auto' }} disabled={loading || Boolean(loadError)} onClick={() => printMonthly(['matrix'])}>พิมพ์รายงานแบบ A4</button></div>
        <div style={{ overflowX: 'auto' }}><table className="tbl rp-m3" style={{ minWidth: 1100 }}><thead><tr><th className="lb">รายการ</th>{departmentSummaries.map(group => <th key={group.departmentName} className="num" style={{ whiteSpace: 'normal', minWidth: 74, textAlign: 'center' }}>{group.departmentName}</th>)}<th className="num" style={{ whiteSpace: 'normal', minWidth: 96, background: '#F4F0FF', textAlign: 'center' }}>รวม</th></tr></thead><tbody>{loading ? <tr><td colSpan={departmentSummaries.length + 2} style={{ textAlign: 'center', padding: 28 }}>กำลังโหลดรายงาน…</td></tr> : loadError ? <tr><td colSpan={departmentSummaries.length + 2} style={{ textAlign: 'center', padding: 28, color: '#B91C1C' }}>{loadError}</td></tr> : departmentSummaries.length === 0 ? <tr><td colSpan={2} style={{ textAlign: 'center', padding: 28, color: 'var(--text-secondary)' }}>ยังไม่มีข้อมูลเงินเดือนของเดือนนี้</td></tr> : <>
          <tr><td colSpan={departmentSummaries.length + 2} className="rp-sec rp-sec-in">รายการรับ</td></tr>
          {monthlyMatrix.earnings.map(item => <tr key={item.code}><td className="lb">{item.name}</td>{item.byDepartment.map((amount, index) => <td key={index} className="num">{amount ? thb(amount) : <span style={{ color: '#767676' }}>–</span>}</td>)}<td className="num total rp-in-t">{thb(item.total)}</td></tr>)}
          <tr className="rp-sum-in"><td className="lb">รวมรายการรับ</td>{departmentSummaries.map(group => <td key={group.departmentName} className="num">{thb(group.totalEarnings)}</td>)}<td className="num">{thb(monthlyTotals.earnings)}</td></tr>
          <tr><td colSpan={departmentSummaries.length + 2} className="rp-sec rp-sec-out">รายการหัก</td></tr>
          {monthlyMatrix.deductions.map(item => <tr key={item.code}><td className="lb">{item.name}</td>{item.byDepartment.map((amount, index) => <td key={index} className="num">{amount ? thb(amount) : <span style={{ color: '#767676' }}>–</span>}</td>)}<td className="num total rp-out-t">{thb(item.total)}</td></tr>)}
          <tr className="rp-sum-out"><td className="lb">รวมรายการหัก</td>{departmentSummaries.map(group => <td key={group.departmentName} className="num">{thb(group.totalDeductions)}</td>)}<td className="num">{thb(monthlyTotals.deductions)}</td></tr>
          <tr className="rp-net"><td className="lb">ยอดรับสุทธิ</td>{departmentSummaries.map(group => <td key={group.departmentName} className="num">{thb(group.net)}</td>)}<td className="num">{thb(monthlyTotals.net)}</td></tr>
        </>}</tbody></table></div>
      </div>
    </> : <div className="card" style={{ padding: 0, overflowX: 'auto' }}><div className="px-6 py-4 flex items-center justify-between" style={{ borderBottom: '1px solid rgba(0,0,0,.07)' }}><div><div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 16 }}>{annualLabel}</div><div style={{ color: 'var(--text-secondary)', fontSize: 12.5, marginTop: 3 }}>ปี พ.ศ. {yearBE} · {departmentLabel}</div></div><div style={{ fontWeight: 700, color: 'var(--purple-600)' }}>รวม {thb(annualTotal)} บาท</div></div><table className="tbl" style={{ minWidth: 1480 }}><thead><tr><th rowSpan={2}>ที่</th><th rowSpan={2}>ชื่อ-นามสกุล</th><th rowSpan={2}>ฝ่าย</th><th rowSpan={2}>ตำแหน่ง</th><th colSpan={12} style={{ textAlign: 'center' }}>{annualLabel}</th><th rowSpan={2} className="num">รวม</th></tr><tr>{TAX_MONTH_LABELS.map(label => <th key={label} className="num">{label}</th>)}</tr></thead><tbody>{loading ? <tr><td colSpan={17} style={{ textAlign: 'center', padding: 28 }}>กำลังโหลดรายงาน…</td></tr> : loadError ? <tr><td colSpan={17} style={{ textAlign: 'center', padding: 28, color: '#B91C1C' }}>{loadError}</td></tr> : annualRows.length === 0 ? <tr><td colSpan={17} style={{ textAlign: 'center', padding: 28, color: 'var(--text-secondary)' }}>ยังไม่มีข้อมูลจากรอบเงินเดือนที่อนุมัติแล้ว</td></tr> : annualRows.map((row, index) => <tr key={`${row.employee_id}-${row.department_name}`}><td style={{ textAlign: 'center' }}>{index + 1}</td><td>{row.full_name}</td><td>{row.department_name}</td><td>{row.position_name}</td>{row.months.map((amount, index) => <td key={index} className="num">{row.approved_months?.[index] ? thb(amount) : '–'}</td>)}<td className="num total">{thb(row.total)}</td></tr>)}</tbody><tfoot>{!loading && !loadError && annualRows.length > 0 && <tr><td colSpan={4} style={{ fontWeight: 700 }}>รวมทั้งสิ้น</td>{annualMonthlyTotals.map((amount, index) => <td key={index} className="num">{thb(amount)}</td>)}<td className="num total">{thb(annualTotal)}</td></tr>}</tfoot></table></div>}
  </div>
}

// ─── Reports ──────────────────────────────────────────────────────────────────

function ReportsPage({ periods }: { periods: PayrollPeriod[] }) {
  const [filterPeriod, setFilterPeriod] = useState(periods[0]?.id ?? 'all')
  const p = periods.find(p => p.id === filterPeriod) ?? periods[0]
  const t = p ? periodTotals(p) : { gross: 0, deduct: 0, net: 0, emps: 0 }

  return (
    <div className="anim">
      <PageHeader title="รายงาน" subtitle="สรุปข้อมูลเงินเดือนและส่งออกรายงาน" />
      <div className="card" style={{ padding: '14px 18px', marginBottom: 16 }}>
        <div className="flex items-center gap-3">
          <AppSelect className="inp" style={{ maxWidth: 220 }} value={filterPeriod} onChange={e => setFilterPeriod(e.target.value)}>
            {periods.map(p => <option key={p.id} value={p.id}>{periodLabel(p)}</option>)}
          </AppSelect>
          <button className="btn btn-secondary btn-sm">แสดงผล</button>
          <div className="flex gap-2 ml-auto">
            <button className="btn btn-secondary btn-sm">⬇ ส่งออก Excel</button>
            <button className="btn btn-secondary btn-sm">⬇ ส่งออก PDF</button>
          </div>
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 14, marginBottom: 20 }}>
        <KpiCard label="ยอดรายการรับรวม" value={thbInt(Math.round(t.gross))} unit="บาท" icon="▲" accent="#22C55E" />
        <KpiCard label="ยอดรายการหักรวม" value={thbInt(Math.round(t.deduct))} unit="บาท" icon="▼" accent="#F59E0B" />
        <KpiCard label="ยอดรับสุทธิรวม" value={thbInt(Math.round(t.net))} unit="บาท" icon="◈" accent="#3B82F6" />
      </div>
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <div className="px-6 py-4" style={{ borderBottom: '1px solid rgba(0,0,0,0.07)' }}><div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 15 }}>สรุปค่าใช้จ่ายแยกตามฝ่าย — {p ? periodLabel(p) : ''}</div></div>
        <table className="tbl">
          <thead>
            <tr>
              <th>ฝ่าย</th>
              <th style={{ textAlign: 'center' }}>จำนวนพนักงาน</th>
              <th style={{ textAlign: 'right' }}>ยอดรายการรับรวม</th>
              <th style={{ textAlign: 'right' }}>ยอดรายการหักรวม</th>
              <th style={{ textAlign: 'right' }}>ยอดรับสุทธิรวม</th>
              <th>สถานะ</th>
            </tr>
          </thead>
          <tbody>
            {p?.depts.map(d => {
              const dt = deptTotals(d)
              return (
                <tr key={d.id}>
                  <td style={{ fontWeight: 500 }}>{d.department}</td>
                  <td style={{ textAlign: 'center' }}>{dt.count}</td>
                  <td className="num">{thb(dt.totalGross)}</td>
                  <td className="num">{thb(dt.totalDeduct)}</td>
                  <td className="num total">{thb(dt.totalNet)}</td>
                  <td><StatusBadge s={d.status} /></td>
                </tr>
              )
            })}
          </tbody>
          <tfoot>
            <tr>
              <td style={{ fontWeight: 700 }}>รวมทั้งหมด</td>
              <td style={{ textAlign: 'center', fontWeight: 700 }}>{t.emps}</td>
              <td className="num">{thb(t.gross)}</td>
              <td className="num">{thb(t.deduct)}</td>
              <td className="num" style={{ color: 'var(--purple-600)' }}>{thb(t.net)}</td>
              <td />
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  )
}

// ─── Compliance logs (Admin only) ────────────────────────────────────────────

const AUDIT_ACTION_LABELS: Record<string, string> = {
  LOGIN: 'เข้าสู่ระบบ', LOGOUT: 'ออกจากระบบ', LOGIN_FAILED: 'เข้าสู่ระบบไม่สำเร็จ', SUBMIT_ACCESS_REQUEST: 'ส่งคำขอใช้งาน', CREATE: 'เพิ่มข้อมูล', UPDATE: 'แก้ไขข้อมูล',
  UPDATE_STATUS: 'เปลี่ยนสถานะพนักงาน', UPDATE_EMAIL: 'แก้ไขอีเมล', CREATE_USER: 'สร้างบัญชีผู้ใช้',
  RESET_PASSWORD: 'รีเซ็ตรหัสผ่าน', CHANGE_PASSWORD: 'เปลี่ยนรหัสผ่าน', DELETE_USER_AND_EMPLOYEE: 'ลบบัญชีและพนักงาน',
  DEACTIVATE_USER: 'ปิดบัญชี', ACTIVATE_USER: 'เปิดบัญชี', CREATE_INVITE: 'สร้างคำเชิญ',
  APPROVE_ACCESS_REQUEST: 'อนุมัติคำขอใช้งาน', REJECT_ACCESS_REQUEST: 'ไม่อนุมัติคำขอใช้งาน',
  CREATE_OR_OPEN: 'สร้างหรือเปิดรอบเงินเดือน', DELETE_PAYROLL_PERIOD: 'ลบรอบเงินเดือน',
  CREATE_PAYROLL_REVISION: 'สร้างฉบับแก้ไข', SAVE_ITEMS: 'บันทึกตารางเงินเดือน', SUBMIT: 'ส่งอนุมัติ',
  APPROVE: 'อนุมัติเงินเดือน', REJECT: 'ส่งกลับแก้ไข', SEND_EMAIL: 'ส่งสลิปเงินเดือน',
  CREATE_PAY_ITEM_TYPE: 'เพิ่มประเภทรายการ', RENAME_PAY_ITEM_TYPE: 'แก้ชื่อประเภทรายการ',
  UPDATE_PAYROLL_COLUMNS: 'แก้คอลัมน์ตาราง', CREATE_ANNOUNCEMENT: 'สร้างประกาศ',
  DELETE_ANNOUNCEMENT: 'ลบประกาศ', EXPORT_AUDIT_LOG_CSV: 'ส่งออกบันทึก CSV',
}

function localDateInput(date: Date) {
  const offset = date.getTimezoneOffset() * 60_000
  return new Date(date.getTime() - offset).toISOString().slice(0, 10)
}

function AdminAuditLogs({ showToast }: { showToast: (msg: string, type?: 'success' | 'error' | 'info') => void }) {
  const today = new Date()
  const weekAgo = new Date(today); weekAgo.setDate(weekAgo.getDate() - 7)
  const initialFilters: AuditLogFilters = { source: 'all', date_from: localDateInput(weekAgo), date_to: localDateInput(today), username: '', action: '', outcome: '', ip_address: '' }
  const [draft, setDraft] = useState<AuditLogFilters>(initialFilters)
  const [filters, setFilters] = useState<AuditLogFilters>(initialFilters)
  const [rows, setRows] = useState<AuditLogRow[]>([])
  const [total, setTotal] = useState(0)
  const [retentionDays, setRetentionDays] = useState(90)
  const [pageNumber, setPageNumber] = useState(1)
  const [loading, setLoading] = useState(true)
  const [exporting, setExporting] = useState(false)
  const [error, setError] = useState('')
  const [selected, setSelected] = useState<AuditLogRow | null>(null)
  const [sort, setSort] = useState<{ key: string; direction: SortDirection }>({ key: 'occurred_at', direction: 'desc' })

  const load = useCallback(async () => {
    setLoading(true); setError('')
    try {
      const result = await getAuditLogs(filters, pageNumber)
      setRows(result.rows); setTotal(result.total); setRetentionDays(result.retentionDays)
    } catch (loadError) {
      setRows([]); setError(loadError instanceof Error ? loadError.message : 'โหลดบันทึกการใช้งานไม่สำเร็จ')
    } finally { setLoading(false) }
  }, [filters, pageNumber])
  useEffect(() => { void load() }, [load])

  const applyFilters = () => { setPageNumber(1); setFilters({ ...draft }) }
  const resetFilters = () => { setDraft(initialFilters); setPageNumber(1); setFilters(initialFilters) }
  const exportCsv = async () => {
    if (exporting) return
    setExporting(true)
    try { await exportAuditLogsCsv(filters); showToast('ส่งออกไฟล์ CSV เรียบร้อยแล้ว', 'success') }
    catch (exportError) { showToast(exportError instanceof Error ? exportError.message : 'ส่งออก CSV ไม่สำเร็จ', 'error') }
    finally { setExporting(false) }
  }
  const pages = Math.max(1, Math.ceil(total / 100))
  const actionLabel = (row: AuditLogRow) => {
    if (row.log_type === 'access') return row.action
    const employeeName = typeof row.details?.employee_name === 'string' ? row.details.employee_name : ''
    if (row.action === 'CREATE' && row.resource_type === 'employee') return `เพิ่มพนักงาน${employeeName ? ` ${employeeName}` : ''}`
    if (['UPDATE', 'UPDATE_STATUS', 'UPDATE_EMAIL'].includes(row.action) && row.resource_type === 'employee') {
      const fields = Array.isArray(row.details?.changed_fields)
        ? row.details.changed_fields.map(item => typeof item === 'object' && item !== null && 'label' in item ? String(item.label) : '').filter(Boolean)
        : []
      return `แก้ไขข้อมูลพนักงาน${employeeName ? ` ${employeeName}` : ''}${fields.length ? `: ${fields.join(', ')}` : ''}`
    }
    return AUDIT_ACTION_LABELS[row.action] ?? row.action
  }
  const roleLabel = (value: string | null) => value === 'admin' ? 'แอดมิน' : value === 'director' ? 'ผู้บริหาร' : value === 'hr' ? 'พนักงานฝ่ายธุรการ' : '–'
  const toggleSort = (key: string) => setSort(current => ({ key, direction: current.key === key && current.direction === 'asc' ? 'desc' : 'asc' }))
  const sortedRows = useMemo(() => [...rows].sort((left, right) => {
    const value = (row: AuditLogRow) => sort.key === 'occurred_at' ? new Date(row.occurred_at).getTime() : sort.key === 'type' ? row.log_type : sort.key === 'username' ? row.username : sort.key === 'role' ? roleLabel(row.role) : sort.key === 'action' ? actionLabel(row) : sort.key === 'location' ? row.location : sort.key === 'outcome' ? row.outcome : row.ip_address
    return compareTableValues(value(left), value(right)) * (sort.direction === 'asc' ? 1 : -1)
  }), [rows, sort])

  return <div className="anim">
    <PageHeader title="บันทึกการใช้งานระบบ" subtitle={`ตรวจสอบการเข้าใช้งานและกิจกรรมสำคัญ ระบบเก็บข้อมูล ${retentionDays} วัน`} actions={<button className="btn btn-primary" aria-busy={exporting} disabled={exporting || loading} onClick={() => void exportCsv()}><BusyLabel busy={exporting} label="กำลังส่งออก…">⬇ ส่งออก CSV</BusyLabel></button>} />
    <div className="card" style={{ padding: 16, marginBottom: 16 }}>
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(150px,1fr))', gap: 12, alignItems: 'end' }}>
        <FormField label="ตั้งแต่วันที่"><input className="inp" type="date" value={draft.date_from} onChange={event => setDraft(current => ({ ...current, date_from: event.target.value }))} /></FormField>
        <FormField label="ถึงวันที่"><input className="inp" type="date" value={draft.date_to} onChange={event => setDraft(current => ({ ...current, date_to: event.target.value }))} /></FormField>
        <FormField label="ประเภท"><select className="inp" value={draft.source} onChange={event => setDraft(current => ({ ...current, source: event.target.value as AuditLogFilters['source'] }))}><option value="all">ทั้งหมด</option><option value="audit">กิจกรรมผู้ใช้</option><option value="access">การเข้าใช้งาน</option></select></FormField>
        <FormField label="ผลลัพธ์"><select className="inp" value={draft.outcome} onChange={event => setDraft(current => ({ ...current, outcome: event.target.value as AuditLogFilters['outcome'] }))}><option value="">ทั้งหมด</option><option value="SUCCESS">สำเร็จ</option><option value="FAILED">ไม่สำเร็จ</option></select></FormField>
        <FormField label="ชื่อผู้ใช้"><input className="inp" value={draft.username} onChange={event => setDraft(current => ({ ...current, username: event.target.value }))} placeholder="ค้นหาชื่อผู้ใช้" /></FormField>
        <FormField label="IP Address"><input className="inp" value={draft.ip_address} onChange={event => setDraft(current => ({ ...current, ip_address: event.target.value }))} placeholder="เช่น 192.168 หรือ 2001:" /></FormField>
        <FormField label="เหตุการณ์"><input className="inp" value={draft.action} onChange={event => setDraft(current => ({ ...current, action: event.target.value }))} placeholder="เช่น LOGIN หรือ SAVE" /></FormField>
      </div>
      <div className="flex justify-end gap-2" style={{ marginTop: 14 }}><button className="btn btn-ghost" onClick={resetFilters}>ล้างตัวกรอง</button><button className="btn btn-secondary" disabled={loading} onClick={applyFilters}>ค้นหา</button></div>
    </div>
    {error && <div className="card" style={{ padding: 16, marginBottom: 16, color: '#B91C1C', background: '#FFF7F7' }}>{error} <button className="btn btn-ghost btn-xs" onClick={() => void load()}>ลองใหม่</button></div>}
    <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
      <div className="table-scroll"><table className="tbl" style={{ minWidth: 1350 }}><thead><tr><SortableTh label="วันเวลา" sortKey="occurred_at" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} /><SortableTh label="ประเภท" sortKey="type" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} /><SortableTh label="ผู้ใช้งาน" sortKey="username" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} /><SortableTh label="สิทธิ์" sortKey="role" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} /><SortableTh label="เหตุการณ์" sortKey="action" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} /><SortableTh label="หน้า / ปุ่ม / ฟีเจอร์" sortKey="location" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} /><SortableTh label="ผลลัพธ์" sortKey="outcome" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} /><SortableTh label="IP Address" sortKey="ip" activeKey={sort.key} direction={sort.direction} onSort={toggleSort} /><th>รายละเอียด</th></tr></thead><tbody>
        {loading ? <tr><td colSpan={9} style={{ textAlign: 'center', padding: 30 }}><span className="btn-spinner" /> กำลังโหลด…</td></tr> : sortedRows.length === 0 ? <tr><td colSpan={9} style={{ textAlign: 'center', padding: 30, color: 'var(--text-muted)' }}>ไม่พบบันทึกตามตัวกรอง</td></tr> : sortedRows.map(row => <tr key={row.id}>
          <td style={{ whiteSpace: 'nowrap' }}>{new Date(row.occurred_at).toLocaleString('th-TH', { dateStyle: 'short', timeStyle: 'medium' })}</td>
          <td><span className="badge" style={{ background: row.log_type === 'audit' ? '#F1ECFF' : '#EAF5FF', color: row.log_type === 'audit' ? '#6C45B8' : '#24658E' }}>{row.log_type === 'audit' ? 'กิจกรรม' : 'การเข้าใช้'}</span></td>
          <td style={{ fontWeight: 600 }}>{row.username || 'ไม่ทราบบัญชี'}</td><td>{roleLabel(row.role)}</td>
          <td style={{ maxWidth: 310, wordBreak: 'break-word' }}>{actionLabel(row)}</td>
          <td style={{ minWidth: 230, maxWidth: 300, wordBreak: 'break-word', color: 'var(--text-secondary)' }}>{row.location || '–'}</td>
          <td><span className={`badge ${row.outcome === 'SUCCESS' ? 'badge-approved' : 'badge-rejected'}`}>{row.outcome === 'SUCCESS' ? 'สำเร็จ' : 'ไม่สำเร็จ'}</span></td>
          <td style={{ fontFamily: 'monospace' }}>{row.ip_address || '–'}</td>
          <td><button className="btn btn-ghost btn-xs" onClick={() => setSelected(row)}>ดูรายละเอียด</button></td>
        </tr>)}</tbody></table></div>
      <div className="flex items-center justify-between" style={{ padding: '12px 16px', borderTop: '1px solid var(--border)', fontSize: 12.5, color: 'var(--text-secondary)' }}><span>ทั้งหมด {total.toLocaleString('th-TH')} รายการ</span><div className="flex items-center gap-2"><button className="btn btn-ghost btn-xs" disabled={pageNumber <= 1 || loading} onClick={() => setPageNumber(current => current - 1)}>← ก่อนหน้า</button><span>หน้า {pageNumber}/{pages}</span><button className="btn btn-ghost btn-xs" disabled={pageNumber >= pages || loading} onClick={() => setPageNumber(current => current + 1)}>ถัดไป →</button></div></div>
    </div>
    {selected && <Modal title="รายละเอียดบันทึกการใช้งาน" size="lg" onClose={() => setSelected(null)}><div style={{ display: 'grid', gridTemplateColumns: '130px minmax(0,1fr)', gap: '10px 16px', fontSize: 13 }}><span style={{ color: 'var(--text-secondary)' }}>เหตุการณ์</span><strong>{actionLabel(selected)}</strong><span style={{ color: 'var(--text-secondary)' }}>หน้า / ฟีเจอร์</span><strong>{selected.location || '–'}</strong><span style={{ color: 'var(--text-secondary)' }}>ทรัพยากร</span><span>{selected.resource_type}{selected.resource_id ? ` #${selected.resource_id}` : ''}</span><span style={{ color: 'var(--text-secondary)' }}>IP Address</span><strong style={{ fontFamily: 'monospace' }}>{selected.ip_address || '–'}</strong><span style={{ color: 'var(--text-secondary)' }}>Request ID</span><span style={{ fontFamily: 'monospace', wordBreak: 'break-all' }}>{selected.request_id || '–'}</span><span style={{ color: 'var(--text-secondary)' }}>Browser / อุปกรณ์</span><span style={{ wordBreak: 'break-word' }}>{selected.user_agent || '–'}</span><span style={{ color: 'var(--text-secondary)' }}>ข้อมูลเพิ่มเติม</span><pre style={{ margin: 0, whiteSpace: 'pre-wrap', wordBreak: 'break-word', padding: 12, borderRadius: 8, background: '#F7F7FA', fontSize: 12 }}>{JSON.stringify(selected.details || {}, null, 2)}</pre></div></Modal>}
  </div>
}

// ─── Admin Users ──────────────────────────────────────────────────────────────

function AdminUsers({ employees, showToast, currentUserId, onCurrentApprovalPermissionChanged }: { employees: DatabaseEmployee[]; showToast: (msg: string, type?: 'success' | 'error') => void; currentUserId: number | null; onCurrentApprovalPermissionChanged: (enabled: boolean) => void }) {
  const roleLabel: Record<Role, string> = { hr: 'พนักงานฝ่ายธุรการ', director: 'ผู้บริหาร', admin: 'แอดมิน', reviewer: 'ผู้ตรวจสอบ' }
  const [users, setUsers] = useState<SystemUser[]>([])
  const [showCreate, setShowCreate] = useState(false)
  const [username, setUsername] = useState('')
  const [temporaryPassword, setTemporaryPassword] = useState('')
  const [employeeId, setEmployeeId] = useState('')
  const [newRole, setNewRole] = useState<Role>('hr')
  const [newCanApprovePayroll, setNewCanApprovePayroll] = useState(false)
  const [showInvite, setShowInvite] = useState(false)
  const [inviteEmail, setInviteEmail] = useState('')
  const [inviteRole, setInviteRole] = useState<Role>('hr')
  const [inviteQuantity, setInviteQuantity] = useState('1')
  const [inviteUrls, setInviteUrls] = useState<string[]>([])
  const [accessRequests, setAccessRequests] = useState<AccessRequest[]>([])
  const [approvalRequest, setApprovalRequest] = useState<AccessRequest | null>(null)
  const [approvalRole, setApprovalRole] = useState<Role>('hr')
  const [rejectMode, setRejectMode] = useState(false)
  const [rejectionReason, setRejectionReason] = useState('')
  const [deleteTarget, setDeleteTarget] = useState<SystemUser | null>(null)
  const [deleting, setDeleting] = useState(false)
  const [creatingUser, setCreatingUser] = useState(false)
  const [creatingInvite, setCreatingInvite] = useState(false)
  const [reviewingRequest, setReviewingRequest] = useState(false)
  const [refreshing, setRefreshing] = useState(false)
  const [changingAccountStatusId, setChangingAccountStatusId] = useState<number | null>(null)
  const [changingApprovalPermissionId, setChangingApprovalPermissionId] = useState<number | null>(null)
  const [assigningReviewerId, setAssigningReviewerId] = useState<number | null>(null)
  const load = useCallback(async () => { try { setUsers(await getUsers()) } catch (error) { showToast(error instanceof Error ? error.message : 'โหลดบัญชีไม่สำเร็จ', 'error') } }, [showToast])
  const loadRequests = useCallback(async () => { try { setAccessRequests(await getAccessRequests()) } catch (error) { showToast(error instanceof Error ? error.message : 'โหลดคำขอไม่สำเร็จ', 'error') } }, [showToast])
  useEffect(() => { void load(); void loadRequests() }, [load, loadRequests])
  const create = async () => { if (creatingUser) return; setCreatingUser(true); try { await createSystemUser({ username, temporary_password: temporaryPassword, employee_id: Number(employeeId), role: newRole, can_approve_payroll: newRole === 'admin' && newCanApprovePayroll }); showToast('สร้างบัญชีผู้ใช้งานแล้ว', 'success'); setShowCreate(false); setUsername(''); setTemporaryPassword(''); setEmployeeId(''); setNewCanApprovePayroll(false); void load() } catch (error) { showToast(error instanceof Error ? error.message : 'สร้างบัญชีไม่สำเร็จ', 'error') } finally { setCreatingUser(false) } }
  const reset = async (user: SystemUser) => { const password = window.prompt(`กำหนดรหัสผ่านชั่วคราวใหม่สำหรับ ${user.username} (อย่างน้อย 8 ตัวอักษร)`); if (!password) return; try { await resetSystemUserPassword(user.id, password); showToast('รีเซ็ตรหัสผ่านแล้ว', 'success') } catch (error) { showToast(error instanceof Error ? error.message : 'รีเซ็ตรหัสผ่านไม่สำเร็จ', 'error') } }
  const createInvite = async () => {
    if (creatingInvite) return
    const quantity = Number(inviteQuantity)
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100) { showToast('กรุณาระบุจำนวนผู้สมัครตั้งแต่ 1–100 คน', 'error'); return }
    if (inviteEmail.trim() && quantity !== 1) { showToast('หากระบุอีเมล กรุณากำหนดจำนวนผู้สมัครเป็น 1 คน', 'error'); return }
    setCreatingInvite(true)
    try {
      const result = await createUserInvite(inviteEmail.trim(), inviteRole, quantity)
      const createdUrls: string[] = result.data.invite_urls ?? [result.data.invite_url]
      setInviteUrls(createdUrls)
      showToast(`สร้างลิงก์คำเชิญ ${createdUrls.length} ลิงก์แล้ว`, 'success')
    } catch (error) { showToast(error instanceof Error ? error.message : 'สร้างคำเชิญไม่สำเร็จ', 'error') }
    finally { setCreatingInvite(false) }
  }
  const refreshUsers = async () => {
    if (refreshing) return
    setRefreshing(true)
    try {
      await Promise.all([load(), loadRequests()])
      showToast('อัปเดตรายชื่อผู้ใช้และคำขอล่าสุดแล้ว', 'success')
    } finally {
      setRefreshing(false)
    }
  }
  const approveRequest = async () => { if (!approvalRequest || reviewingRequest) return; setReviewingRequest(true); try { await approveAccessRequest(approvalRequest.id, approvalRole); showToast('อนุมัติและเปิดใช้งานบัญชีแล้ว', 'success'); setApprovalRequest(null); void Promise.all([load(), loadRequests()]) } catch (error) { showToast(error instanceof Error ? error.message : 'อนุมัติไม่สำเร็จ', 'error') } finally { setReviewingRequest(false) } }
  const rejectRequest = async () => { if (!approvalRequest || reviewingRequest) return; setReviewingRequest(true); try { await rejectAccessRequest(approvalRequest.id, rejectionReason); setAccessRequests(current => current.filter(request => request.id !== approvalRequest.id)); showToast('ไม่อนุมัติสิทธิ์และปิดคำขอแล้ว', 'success'); setApprovalRequest(null); setRejectMode(false); setRejectionReason('') } catch (error) { showToast(error instanceof Error ? error.message : 'ไม่สามารถปิดคำขอได้', 'error') } finally { setReviewingRequest(false) } }
  const openApproval = (request: AccessRequest) => { setApprovalRequest(request); setApprovalRole(request.requested_role); setRejectMode(false); setRejectionReason('') }
  const deleteAccount = async () => {
    if (!deleteTarget) return
    setDeleting(true)
    try { await deleteSystemUser(deleteTarget.id); setUsers(current => current.filter(user => user.id !== deleteTarget.id)); showToast(`ลบบัญชี ${deleteTarget.username} และข้อมูลพนักงานแล้ว`, 'success'); setDeleteTarget(null) }
    catch (error) { showToast(error instanceof Error ? error.message : 'ลบบัญชีไม่สำเร็จ', 'error') }
    finally { setDeleting(false) }
  }
  const changeAccountStatus = async (target: SystemUser) => {
    if (changingAccountStatusId) return
    setChangingAccountStatusId(target.id)
    const nextActive = !target.is_active
    try {
      if (nextActive) await activateSystemUser(target.id)
      else await deactivateSystemUser(target.id)
      setUsers(current => current.map(user => user.id === target.id ? { ...user, is_active: nextActive } : user))
      showToast(`${nextActive ? 'เปิด' : 'ปิด'}การใช้งานบัญชี ${target.username} แล้ว`, 'success')
    }
    catch (error) { showToast(error instanceof Error ? error.message : `${nextActive ? 'เปิด' : 'ปิด'}การใช้งานบัญชีไม่สำเร็จ`, 'error') }
    finally { setChangingAccountStatusId(null) }
  }
  const changeApprovalPermission = async (target: SystemUser) => {
    if (target.role !== 'admin' || changingApprovalPermissionId !== null) return
    const enabled = !target.can_approve_payroll
    setChangingApprovalPermissionId(target.id)
    try {
      await updatePayrollApprovalPermission(target.id, enabled)
      setUsers(current => current.map(user => user.id === target.id ? { ...user, can_approve_payroll: enabled } : user))
      if (target.id === currentUserId) onCurrentApprovalPermissionChanged(enabled)
      showToast(`${enabled ? 'เปิด' : 'ปิด'}สิทธิ์อนุมัติเงินเดือนให้ ${target.username} แล้ว`, 'success')
    } catch (error) {
      showToast(error instanceof Error ? error.message : 'เปลี่ยนสิทธิ์อนุมัติไม่สำเร็จ', 'error')
    } finally {
      setChangingApprovalPermissionId(null)
    }
  }
  const promoteReviewer = async (target: SystemUser) => {
    if (assigningReviewerId !== null || !window.confirm(`เพิ่มสิทธิ์ผู้ตรวจสอบเงินเดือนทุกฝ่ายให้ ${target.full_name} ใช่หรือไม่?`)) return
    setAssigningReviewerId(target.id)
    try {
      await assignReviewer(target.id)
      await load()
      showToast('กำหนดผู้ตรวจสอบแล้ว บัญชีนี้ต้องเข้าสู่ระบบใหม่', 'success')
    } catch (error) { showToast(error instanceof Error ? error.message : 'กำหนดผู้ตรวจสอบไม่สำเร็จ', 'error') }
    finally { setAssigningReviewerId(null) }
  }
  const linkedEmployeeIds = new Set(users.map(user => user.employee_id).filter((id): id is number => id !== null))
  const holdsReview = (user: SystemUser) => user.role === 'reviewer' || Boolean(user.can_review_payroll)
  const hasReviewer = users.some(user => user.is_active && holdsReview(user))
  // Choosing the reviewer right for an employee who has an account adds it to that account.
  const existingAccount = newRole === 'reviewer' ? users.find(user => user.employee_id === Number(employeeId)) : undefined
  const grantToExisting = async () => {
    if (!existingAccount || creatingUser) return
    setCreatingUser(true)
    try {
      await assignReviewer(existingAccount.id)
      showToast(`เพิ่มสิทธิ์ผู้ตรวจสอบให้ ${existingAccount.username} แล้ว บัญชีนี้ต้องเข้าสู่ระบบใหม่`, 'success')
      setShowCreate(false); setEmployeeId(''); void load()
    } catch (error) { showToast(error instanceof Error ? error.message : 'กำหนดผู้ตรวจสอบไม่สำเร็จ', 'error') }
    finally { setCreatingUser(false) }
  }
  const removeReviewer = async (target: SystemUser) => {
    if (assigningReviewerId !== null || !window.confirm(`ยกเลิกสิทธิ์ผู้ตรวจสอบของ ${target.full_name} ใช่หรือไม่?`)) return
    setAssigningReviewerId(target.id)
    try {
      await revokeReviewer(target.id)
      await load()
      showToast('ยกเลิกสิทธิ์ผู้ตรวจสอบแล้ว', 'success')
    } catch (error) { showToast(error instanceof Error ? error.message : 'ยกเลิกสิทธิ์ไม่สำเร็จ', 'error') }
    finally { setAssigningReviewerId(null) }
  }
  return (
    <div className="anim">
      <PageHeader title="จัดการผู้ใช้งาน" subtitle="สร้างบัญชีโดยผูกกับข้อมูลพนักงานจริง" actions={<div className="flex gap-2"><button className="btn btn-secondary" aria-busy={refreshing} disabled={refreshing} onClick={() => void refreshUsers()}><BusyLabel busy={refreshing} label="กำลังรีเฟรช…">↻ รีเฟรช</BusyLabel></button><button className="btn btn-secondary" onClick={() => setShowInvite(true)}>✉ สร้างคำเชิญ</button><button className="btn btn-primary" onClick={() => setShowCreate(true)}>+ เพิ่มผู้ใช้งาน</button></div>} />
      <div className="card" style={{ padding: 0, overflow: 'hidden' }}>
        <table className="tbl">
          <thead><tr><th>ชื่อผู้ใช้</th><th>ชื่อ</th><th>ฝ่าย</th><th>สิทธิ์การใช้งาน</th><th>สิทธิ์อนุมัติเงินเดือน</th><th>สถานะ</th><th>ดำเนินการ</th><th>ลบบัญชี</th></tr></thead>
          <tbody>
            {users.map(u => (
              <tr key={u.id}>
                <td style={{ fontFamily: 'monospace', fontSize: 13 }}>{u.username}</td>
                <td style={{ fontWeight: 500 }}>{u.full_name}</td>
                <td style={{ color: u.department_name ? 'var(--text-secondary)' : 'var(--text-muted)', fontSize: 12.5 }}>{u.department_name || '–'}</td>
                <td><span style={{ background: 'var(--purple-100)', color: 'var(--purple-600)', borderRadius: 99, padding: '2px 10px', fontSize: 12, fontWeight: 600 }}>{roleLabel[u.role]}</span>{u.role !== 'reviewer' && u.can_review_payroll && <span className="badge badge-review_pending" style={{ marginLeft: 6 }}>+ ผู้ตรวจสอบ</span>}</td>
                <td>{u.role === 'director' ? <span className="badge badge-approved">✓ ตามสิทธิ์ผู้บริหาร</span> : u.role === 'admin' && !u.can_review_payroll ? <button className={`btn btn-xs ${u.can_approve_payroll ? 'btn-approve' : 'btn-secondary'}`} aria-busy={changingApprovalPermissionId === u.id} disabled={changingApprovalPermissionId !== null} onClick={() => void changeApprovalPermission(u)}><BusyLabel busy={changingApprovalPermissionId === u.id} label="กำลังบันทึก…">{u.can_approve_payroll ? '✓ อนุญาต' : 'ไม่อนุญาต'}</BusyLabel></button> : <span style={{ color: 'var(--text-muted)' }}>–</span>}</td>
                <td><span className={`badge ${u.is_active ? 'badge-approved' : 'badge-rejected'}`}>{u.is_active ? '● ใช้งานอยู่' : '● ปิดการใช้งาน'}</span></td>
                <td>
                  <div className="flex gap-1">
                    <button className="btn btn-ghost btn-xs" onClick={() => void reset(u)}>รีเซ็ตรหัสผ่าน</button>
                    {u.can_review_payroll && u.role !== 'reviewer' && <button className="btn btn-secondary btn-xs" disabled={assigningReviewerId !== null} onClick={() => void removeReviewer(u)}>ยกเลิกสิทธิ์ผู้ตรวจสอบ</button>}
                    {!hasReviewer && u.is_active && u.employee_id !== null && u.role !== 'director' && !u.can_approve_payroll && u.id !== currentUserId && <button className="btn btn-secondary btn-xs" disabled={assigningReviewerId !== null} onClick={() => void promoteReviewer(u)}>กำหนดเป็นผู้ตรวจสอบ</button>}
                  </div>
                </td>
                <td><div className="flex gap-1"><button className="btn btn-secondary btn-xs" aria-busy={changingAccountStatusId === u.id} disabled={changingAccountStatusId !== null} onClick={() => void changeAccountStatus(u)}><BusyLabel busy={changingAccountStatusId === u.id} label="กำลังบันทึก…">{u.is_active ? 'ปิดการใช้งาน' : 'เปิดการใช้งาน'}</BusyLabel></button><button className="btn btn-danger btn-xs" disabled={changingAccountStatusId !== null} onClick={() => setDeleteTarget(u)}>ลบบัญชี</button></div></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {deleteTarget && <Modal title="ยืนยันการลบบัญชี" onClose={() => !deleting && setDeleteTarget(null)}><div className="flex flex-col gap-4"><div style={{ background: '#FFF1F0', border: '1px solid #F7B6B2', borderRadius: 10, padding: '14px 16px', color: '#9F1D17', lineHeight: 1.65 }}><strong>คำเตือน: การดำเนินการนี้ไม่สามารถย้อนกลับได้</strong><br />ระบบจะลบข้อมูลล็อกอินของ <strong>{deleteTarget.username}</strong>, ข้อมูลพนักงาน <strong>{deleteTarget.full_name}</strong>, รายการเงินเดือน, สลิป และสถานะการส่งอีเมลที่เกี่ยวข้อง ออกจากฐานข้อมูลโดยถาวร</div><div style={{ fontSize: 13, color: 'var(--text-secondary)' }}>เมื่อยืนยันแล้ว ระบบจะถือว่าไม่เคยมีบัญชีนี้อยู่ในระบบ</div><div className="flex justify-end gap-3"><button className="btn btn-secondary" disabled={deleting} onClick={() => setDeleteTarget(null)}>ยกเลิก</button><button className="btn btn-danger" aria-busy={deleting} disabled={deleting} onClick={() => void deleteAccount()}><BusyLabel busy={deleting} label="กำลังลบ…">ยืนยันลบถาวร</BusyLabel></button></div></div></Modal>}
      {accessRequests.filter(request => request.status === 'PENDING').length > 0 && <div className="card" style={{ padding: 0, overflow: 'hidden', marginTop: 20 }}><div style={{ padding: '15px 18px', fontWeight: 700 }}>คำขอเข้าใช้งานที่รอตรวจสอบ</div><table className="tbl"><thead><tr><th>ผู้ขอ</th><th>ชื่อผู้ใช้</th><th>สิทธิ์ที่ขอ</th><th>ดำเนินการ</th></tr></thead><tbody>{accessRequests.filter(request => request.status === 'PENDING').map(request => <tr key={request.id}><td><strong>{String(request.employee_data.prefix ?? '')}{String(request.employee_data.first_name ?? '')} {String(request.employee_data.last_name ?? '')}</strong><div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>{request.invited_email}</div></td><td style={{ fontFamily: 'monospace' }}>{request.username}</td><td>{roleLabel[request.requested_role]}</td><td><button className="btn btn-primary btn-xs" onClick={() => openApproval(request)}>ตรวจสอบและอนุมัติ</button></td></tr>)}</tbody></table></div>}
      {approvalRequest && <Modal title={rejectMode ? 'ไม่อนุมัติสิทธิ์' : 'ตรวจสอบและอนุมัติ'} onClose={() => setApprovalRequest(null)}><div className="flex flex-col gap-4"><div style={{ padding: '10px 12px', background: rejectMode ? '#FFF4F2' : '#F7F4FF', borderRadius: 10, fontSize: 13 }}><strong>{String(approvalRequest.employee_data.prefix ?? '')}{String(approvalRequest.employee_data.first_name ?? '')} {String(approvalRequest.employee_data.last_name ?? '')}</strong><br /><span style={{ color: 'var(--text-secondary)' }}>{approvalRequest.username} · {approvalRequest.invited_email}</span></div>{rejectMode ? <><FormField label="เหตุผล (ไม่บังคับ)"><textarea className="inp" value={rejectionReason} onChange={event => setRejectionReason(event.target.value)} rows={3} placeholder="ระบุเหตุผลที่ไม่อนุมัติ" /></FormField><div className="flex justify-end gap-3"><button className="btn btn-secondary" onClick={() => setRejectMode(false)}>กลับ</button><button className="btn btn-danger" onClick={() => void rejectRequest()}>ไม่อนุมัติและปิดคำขอ</button></div></> : <><FormField label="กำหนดสิทธิ์เป็น :" required><select className="inp" value={approvalRole} onChange={event => setApprovalRole(event.target.value as Role)}><option value="hr">พนักงานฝ่ายธุรการ</option><option value="director">ผู้บริหาร</option><option value="admin">แอดมิน</option></select></FormField><div className="flex justify-end gap-3"><button className="btn btn-secondary" onClick={() => setApprovalRequest(null)}>ยกเลิก</button><button className="btn btn-danger" onClick={() => setRejectMode(true)}>ไม่อนุมัติสิทธิ์</button><button className="btn btn-primary" onClick={() => void approveRequest()}>อนุมัติและเปิดใช้งาน</button></div></>}</div></Modal>}
      {showCreate && <Modal title="เพิ่มผู้ใช้งาน" onClose={() => setShowCreate(false)}><div className="flex flex-col gap-4">
        <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>เลือกพนักงานที่มีข้อมูลจริงแล้ว ระบบจะใช้ชื่อและอีเมลจากข้อมูลพนักงานโดยอัตโนมัติ</div>
        <FormField label="พนักงาน" required><select className="inp" value={employeeId} onChange={e => setEmployeeId(e.target.value)}><option value="">เลือกพนักงาน</option>{employees.filter(e => newRole === 'reviewer' || !linkedEmployeeIds.has(e.id)).map(e => { const account = users.find(user => user.employee_id === e.id); return <option key={e.id} value={e.id}>{e.prefix}{e.first_name} {e.last_name}{account ? ` (มีบัญชี ${account.username} แล้ว)` : ''}</option> })}</select></FormField>
        {existingAccount ? <div style={{ fontSize: 13, background: '#F6F3FF', borderRadius: 10, padding: '10px 12px', lineHeight: 1.65 }}>พนักงานคนนี้มีบัญชี <strong>{existingAccount.username}</strong> อยู่แล้ว ระบบจะเพิ่มสิทธิ์ผู้ตรวจสอบในบัญชีเดิม ใช้ชื่อผู้ใช้และรหัสผ่านเดิม (หากต้องการรหัสชั่วคราว ให้กด “รีเซ็ตรหัสผ่าน”)</div> : <>
        <FormField label="ชื่อผู้ใช้" required><input className="inp" value={username} onChange={e => setUsername(e.target.value)} /></FormField>
        <FormField label="รหัสผ่านชั่วคราว (อย่างน้อย 8 ตัวอักษร)" required><input className="inp" type="password" value={temporaryPassword} onChange={e => setTemporaryPassword(e.target.value)} /></FormField>
        </>}
        <FormField label="สิทธิ์" required><select className="inp" value={newRole} onChange={e => { const role = e.target.value as Role; setNewRole(role); if (role !== 'admin') setNewCanApprovePayroll(false); if (role !== 'reviewer' && linkedEmployeeIds.has(Number(employeeId))) setEmployeeId('') }}><option value="hr">พนักงานฝ่ายธุรการ</option><option value="director">ผู้บริหาร</option><option value="admin">แอดมิน</option><option value="reviewer">ผู้ตรวจสอบ (ทุกฝ่าย)</option></select></FormField>
        {newRole === 'admin' && <label className="flex items-center gap-2" style={{ fontSize: 13, cursor: 'pointer' }}><input type="checkbox" checked={newCanApprovePayroll} onChange={event => setNewCanApprovePayroll(event.target.checked)} /><span><strong>อนุญาตให้อนุมัติรอบเงินเดือน</strong><br /><span style={{ color: 'var(--text-muted)' }}>บัญชีนี้สามารถอนุมัติรายการที่ตนเองส่งได้</span></span></label>}
        <div className="flex justify-end gap-3"><button className="btn btn-secondary" disabled={creatingUser} onClick={() => setShowCreate(false)}>ยกเลิก</button>{existingAccount ? <button className="btn btn-primary" aria-busy={creatingUser} disabled={creatingUser} onClick={() => void grantToExisting()}><BusyLabel busy={creatingUser} label="กำลังบันทึก…">เพิ่มสิทธิ์ผู้ตรวจสอบ</BusyLabel></button> : <button className="btn btn-primary" aria-busy={creatingUser} disabled={!employeeId || username.trim().length < 3 || temporaryPassword.length < 8 || creatingUser} onClick={() => void create()}><BusyLabel busy={creatingUser} label="กำลังบันทึก…">บันทึกบัญชี</BusyLabel></button>}</div>
      </div></Modal>}
      {showInvite && <Modal title="สร้างคำเชิญเข้าใช้" onClose={() => !creatingInvite && setShowInvite(false)}><div className="flex flex-col gap-4"><div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>ผู้รับคำเชิญจะกรอกข้อมูลพนักงานและสร้างบัญชีเอง จากนั้นรอให้แอดมินอนุมัติ ลิงก์แต่ละรายการใช้สมัครได้หนึ่งครั้ง</div><FormField label="อีเมลผู้รับ (ไม่บังคับ)"><input className="inp" type="email" value={inviteEmail} onChange={e => { setInviteEmail(e.target.value); if (e.target.value.trim()) setInviteQuantity('1') }} placeholder="เว้นว่างเพื่อสร้างลิงก์สำหรับหลายคน" /></FormField><FormField label="สิทธิ์การใช้งาน" required><select className="inp" value={inviteRole} onChange={e => setInviteRole(e.target.value as Role)}><option value="hr">พนักงานฝ่ายธุรการ</option><option value="director">ผู้บริหาร</option><option value="admin">แอดมิน</option></select></FormField><FormField label="จำนวนผู้ใช้งานที่ต้องการสมัคร" required><input className="inp" type="number" min={1} max={100} step={1} value={inviteQuantity} disabled={Boolean(inviteEmail.trim())} onChange={e => setInviteQuantity(e.target.value)} /></FormField>{inviteUrls.length > 0 && <div style={{ background: '#F4F0FF', borderRadius: 10, padding: 12, fontSize: 12 }}><div className="flex items-center justify-between gap-2" style={{ marginBottom: 8 }}><strong>ลิงก์คำเชิญ {inviteUrls.length} รายการ (ใช้ได้ 14 วัน)</strong><button className="btn btn-ghost btn-xs" onClick={() => navigator.clipboard.writeText(inviteUrls.join('\n'))}>คัดลอกทั้งหมด</button></div><div style={{ maxHeight: 220, overflowY: 'auto', display: 'grid', gap: 8 }}>{inviteUrls.map((url, index) => <div key={url} style={{ background: 'white', borderRadius: 8, padding: '8px 10px', wordBreak: 'break-all' }}><strong>ลิงก์ที่ {index + 1}</strong><br />{url}<br /><button className="btn btn-ghost btn-xs" style={{ marginTop: 5 }} onClick={() => navigator.clipboard.writeText(url)}>คัดลอก</button></div>)}</div></div>}<div className="flex justify-end gap-3"><button className="btn btn-secondary" disabled={creatingInvite} onClick={() => setShowInvite(false)}>ปิด</button><button className="btn btn-primary" aria-busy={creatingInvite} disabled={creatingInvite || !inviteQuantity} onClick={() => void createInvite()}><BusyLabel busy={creatingInvite} label="กำลังสร้าง…">สร้างลิงก์คำเชิญ</BusyLabel></button></div></div></Modal>}
    </div>
  )
}



// ─── Root App ─────────────────────────────────────────────────────────────────
interface DatabaseDepartment {
  id: number
  name: string
}

function DatabaseDepartmentsPanel() {
  const [departments, setDepartments] = useState<DatabaseDepartment[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  useEffect(() => {
    async function loadDepartments() {
      try {
        setLoading(true)
        setError('')

        const response = await fetch(
          'http://127.0.0.1:8000/api/departments'
        )

        if (!response.ok) {
          throw new Error(
            `โหลดข้อมูลไม่สำเร็จ รหัส ${response.status}`
          )
        }

        const result = await response.json()

        if (!result.success) {
          throw new Error('API ส่งข้อมูลหน่วยงานไม่สำเร็จ')
        }

        setDepartments(result.data)
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : 'เกิดข้อผิดพลาดในการโหลดข้อมูล'
        )
      } finally {
        setLoading(false)
      }
    }

    loadDepartments()
  }, [])

  return (
    <div
      className="card"
      style={{
        padding: 20,
        marginBottom: 24
      }}
    >
      <div
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          marginBottom: 16
        }}
      >
        <div>
          <div
            style={{
              fontFamily: 'var(--font-display)',
              fontSize: 17,
              fontWeight: 700
            }}
          >
            หน่วยงานจากฐานข้อมูล
          </div>

          <div
            style={{
              marginTop: 3,
              fontSize: 12.5,
              color: 'var(--text-secondary)'
            }}
          >
            ข้อมูลจาก PostgreSQL ผ่าน FastAPI
          </div>
        </div>

        {!loading && !error && (
          <span
            className="badge"
            style={{
              background: '#ECFDF3',
              color: '#027A48'
            }}
          >
            {departments.length} หน่วยงาน
          </span>
        )}
      </div>

      {loading && (
        <div
          style={{
            padding: 16,
            borderRadius: 12,
            background: 'rgba(205,180,255,0.15)'
          }}
        >
          กำลังโหลดข้อมูลหน่วยงาน...
        </div>
      )}

      {error && (
        <div
          style={{
            padding: 16,
            borderRadius: 12,
            background: '#FEF3F2',
            color: '#B42318'
          }}
        >
          ไม่สามารถโหลดข้อมูลได้: {error}
        </div>
      )}

      {!loading && !error && (
        <select
          defaultValue=""
          style={{
            width: '100%',
            padding: '11px 14px',
            borderRadius: 12,
            border: '1px solid rgba(0,0,0,0.12)',
            background: 'rgba(255,255,255,0.9)',
            fontSize: 14
          }}
        >
          <option value="" disabled>
            เลือกหน่วยงาน
          </option>

          {departments.map((department) => (
            <option
              key={department.id}
              value={department.id}
            >
              {department.name}
            </option>
          ))}
        </select>
      )}
    </div>
  )
}





function InvitePage({ token }: { token: string }) {
  const [invite, setInvite] = useState<InviteData | null>(null)
  const [error, setError] = useState('')
  const [submitted, setSubmitted] = useState(false)
  const [linkConsumed, setLinkConsumed] = useState(false)
  const [saving, setSaving] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [showConfirmPassword, setShowConfirmPassword] = useState(false)
  const [invalidFields, setInvalidFields] = useState<Set<string>>(new Set())
  const [form, setForm] = useState<Record<string, string>>({ national_id: '', prefix: '', custom_prefix: '', first_name: '', last_name: '', department_id: '', position_name: '', organization_name: '', employee_type: 'CIVIL_SERVANT', employee_type_other: '', birth_date: '', start_date: '', end_date: '', email: '', phone: '', bank_name: '', bank_account_no: '', base_salary: '', username: '', password: '', confirm_password: '' })
  useEffect(() => { getInvite(token).then(data => { setInvite(data); setForm(current => ({ ...current, email: data.email })) }).catch(e => setError(e.message)) }, [token])
  useEffect(() => {
    if (!submitted) return
    const timer = window.setTimeout(() => { window.location.href = '/' }, 4000)
    return () => window.clearTimeout(timer)
  }, [submitted])
  const set = (key: string, value: string) => {
    setForm(current => ({ ...current, [key]: value }))
    setInvalidFields(current => { const next = new Set(current); if (inputFormatInvalid(key, value)) next.add(key); else next.delete(key); return next })
  }
  const checkInviteInput = (key: string, value: string) => setInvalidFields(current => {
    const next = new Set(current)
    if (inputFormatInvalid(key, value, true)) next.add(key)
    else next.delete(key)
    return next
  })
  const uniqueDepartments = invite?.departments.filter((department, index, items) => items.findIndex(item => item.name.trim() === department.name.trim()) === index) ?? []
  const save = async (event: React.FormEvent) => {
    event.preventDefault(); setError('')
    const invalid = new Set<string>()
    if (form.national_id.length !== 13) invalid.add('national_id')
    if (!/^[ก-ฺเ-๎A-Za-z]+$/.test(form.first_name.trim())) invalid.add('first_name')
    if (!/^[ก-ฺเ-๎A-Za-z]+$/.test(form.last_name.trim())) invalid.add('last_name')
    if (!form.birth_date) invalid.add('birth_date')
    if (!/^[A-Za-z0-9.!#$%&'*+/=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+$/.test(form.email)) invalid.add('email')
    if (!form.department_id) invalid.add('department_id')
    if (!form.base_salary || !Number.isFinite(Number(form.base_salary)) || Number(form.base_salary) <= 0) invalid.add('base_salary')
    if (form.phone && !/^[0-9]{9,10}$/.test(form.phone)) invalid.add('phone')
    if (form.bank_account_no && !/^[0-9]+$/.test(form.bank_account_no)) invalid.add('bank_account_no')
    if (form.prefix === 'OTHER' && !form.custom_prefix.trim()) invalid.add('custom_prefix')
    if (form.employee_type === 'OTHER' && !form.employee_type_other.trim()) invalid.add('employee_type_other')
    if (form.username.length < 3 || !/^[A-Za-z0-9._-]+$/.test(form.username)) invalid.add('username')
    if (form.password.length < 8 || !/^[\x21-\x7E]+$/.test(form.password)) invalid.add('password')
    if (form.confirm_password !== form.password || !/^[\x21-\x7E]+$/.test(form.confirm_password)) invalid.add('confirm_password')
    setInvalidFields(invalid)
    if (invalid.size) { setError('กรุณาตรวจสอบช่องสีแดง: อีเมลต้องเป็นภาษาอังกฤษไม่มีช่องว่าง ฐานเงินเดือนต้องมากกว่า 0 และชื่อผู้ใช้/รหัสผ่านห้ามมีภาษาไทยหรือช่องว่าง'); return }
    setSaving(true)
    try {
      await submitInvite(token, { username: form.username, password: form.password, employee: {
        employee_code: '', national_id: form.national_id, prefix: form.prefix === 'OTHER' ? form.custom_prefix : form.prefix || null, first_name: form.first_name, last_name: form.last_name,
        department_id: Number(form.department_id) || null, position_id: null, employee_type: form.employee_type, status: 'ACTIVE',
        birth_date: form.birth_date || null, start_date: form.start_date || null, end_date: form.end_date || null, email: form.email, phone: form.phone || null,
        bank_name: form.bank_name || null, bank_account_no: form.bank_account_no || null, base_salary: Number(form.base_salary || 0), employee_type_other: form.employee_type === 'OTHER' ? form.employee_type_other : null
      }, position_name: form.position_name, organization_name: form.organization_name })
      setSubmitted(true)
    } catch (e) {
      const message = e instanceof Error ? e.message : 'ส่งคำขอไม่สำเร็จ'
      setError(message)
      // These two messages mean the invite link is permanently spent (either
      // this attempt just consumed it, or a previous attempt already did).
      // Leaving the form active here is what let people keep clicking "submit"
      // after seeing this exact error -- harmless now that the backend closes
      // the race with a row lock, but still confusing, since nothing they do
      // in the form can fix an already-used link. Lock the page instead so the
      // only next step offered is asking the admin for a new link.
      if (message.includes('ถูกใช้แล้ว') || message.includes('หมดอายุ') || message.includes('ถูกส่งข้อมูลแล้ว')) setLinkConsumed(true)
    } finally { setSaving(false) }
  }
  const field = (key: string, label: string, type = 'text', required = false, extra?: React.InputHTMLAttributes<HTMLInputElement>) => <FormField label={required ? label : `${label} (ไม่บังคับ)`} required={required}><input {...extra} required={required} aria-invalid={invalidFields.has(key)} className="inp" type={type} value={form[key]} onChange={e => set(key, e.target.value)} onBlur={() => checkInviteInput(key, form[key])} /><FieldError field={key} invalid={invalidFields.has(key)} /></FormField>
  const passwordField = (key: 'password' | 'confirm_password', label: string, visible: boolean, setVisible: (visible: boolean) => void) => <FormField label={label} required><div style={{ position: 'relative' }}><input required minLength={8} aria-invalid={invalidFields.has(key)} className="inp" type={visible ? 'text' : 'password'} value={form[key]} onChange={e => set(key, e.target.value)} style={{ paddingRight: 44 }} /><button type="button" onClick={() => setVisible(!visible)} aria-label={visible ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'} title={visible ? 'ซ่อนรหัสผ่าน' : 'แสดงรหัสผ่าน'} style={{ position: 'absolute', right: 8, top: '50%', transform: 'translateY(-50%)', border: 0, background: 'transparent', cursor: 'pointer', color: '#6B6480', display: 'grid', placeItems: 'center', padding: 5 }}><EyeIcon off={visible} /></button></div></FormField>
  const roleLabel = (role?: string) => role === 'hr' ? 'พนักงานฝ่ายธุรการ' : role === 'director' ? 'ผู้บริหาร' : role === 'reviewer' ? 'ผู้ตรวจสอบ' : 'แอดมิน'
  return <div className="invite-page" style={{ minHeight: '100vh', background: '#F7F6FC', padding: '48px 20px', color: '#202124' }}><div className="invite-card" style={{ maxWidth: 860, margin: 'auto', background: 'white', borderRadius: 20, padding: 32, boxShadow: '0 12px 36px rgba(78,57,138,.10)' }}>
    <div className="invite-header" style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 22 }}><img src={takhliLogo} style={{ width: 46, height: 46, borderRadius: '50%' }} /><div><strong style={{ fontSize: 22 }}>PayFlow</strong><div style={{ color: '#746D84', fontSize: 13 }}>ลงทะเบียนขอเข้าใช้งานระบบ</div></div></div>
    {error && <div className="form-error-banner" role="alert">{error}</div>}
    {!invite && !error && <div>กำลังตรวจสอบลิงก์คำเชิญ…</div>}
    {linkConsumed ? <div style={{ textAlign: 'center', padding: '40px 0' }}><div style={{ fontSize: 42 }}>⚠️</div><h2>ลิงก์นี้ใช้งานไม่ได้แล้ว</h2><p style={{ color: '#6B7280' }}>ลิงก์คำเชิญนี้ถูกใช้ไปแล้วหรือหมดอายุ กรุณาติดต่อแอดมินเพื่อขอลิงก์ใหม่ ไม่ต้องกดส่งคำขอซ้ำที่หน้านี้</p></div> : submitted ? <div style={{ textAlign: 'center', padding: '40px 0' }}><div style={{ fontSize: 42 }}>✓</div><h2>ส่งคำขอเรียบร้อย</h2><p style={{ color: '#6B7280' }}>แอดมินจะตรวจสอบข้อมูลพนักงานและกำหนดสิทธิ์ก่อนเปิดใช้งานบัญชี ยังเข้าสู่ระบบไม่ได้จนกว่าจะได้รับการอนุมัติ</p><p style={{ color: '#9B94AC', fontSize: 13, marginTop: 4 }}>กำลังพาไปหน้าเข้าสู่ระบบ…</p><button type="button" onClick={() => { window.location.href = '/' }} style={{ marginTop: 18, border: 0, borderRadius: 10, padding: '10px 20px', background: '#7C4DDB', color: 'white', fontWeight: 700, fontSize: 14, cursor: 'pointer' }}>ไปหน้าเข้าสู่ระบบตอนนี้</button></div> : invite && <form noValidate className={invalidFields.size ? 'validation-show-errors' : ''} onSubmit={save}>
      <div style={{ background: '#F0ECFF', padding: '12px 14px', borderRadius: 10, marginBottom: 22, fontSize: 14 }}>{invite.email ? <>อีเมลคำเชิญ: <strong>{invite.email}</strong> · </> : <>ลิงก์คำเชิญทั่วไป · </>}สิทธิ์การใช้งานที่ต้องการ: <strong>{roleLabel(invite.requested_role)}</strong></div>
      <p style={{ color: '#737080', fontSize: 13, marginBottom: 20 }}><span style={{ color: '#EF4444' }}>*</span> จำเป็นต้องกรอก · ช่องที่ระบุ “ไม่บังคับ” สามารถเว้นได้</p>
      <div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 14, color: 'var(--purple-600)', marginBottom: 14 }}>ข้อมูลส่วนตัว</div>
      <div className="invite-form-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 16, marginBottom: 24 }}>{field('national_id','เลขประจำตัวประชาชน','text',true,{ inputMode: 'numeric', maxLength: 13, onChange: e => set('national_id', e.target.value.replace(/\D/g, '')) })}<FormField label="คำนำหน้า (ไม่บังคับ)"><select className="inp" value={form.prefix} onChange={e => set('prefix', e.target.value)}><option value="">ไม่ระบุ</option>{EMPLOYEE_PREFIXES.map(option => <option key={option} value={option}>{option}</option>)}<option value="OTHER">อื่นๆ (โปรดระบุ)</option></select></FormField>{form.prefix === 'OTHER' && field('custom_prefix','คำนำหน้าอื่นๆ','text',true,{ maxLength: 20 })}{field('first_name','ชื่อ','text',true)}{field('last_name','นามสกุล','text',true)}<FormField label="วันเดือนปีเกิด (พ.ศ.)" required><BuddhistDateInput value={form.birth_date} onChange={value => set('birth_date', value)} required /></FormField><FormField label="อีเมล" required><input required className="inp" type="email" value={form.email} readOnly={Boolean(invite.email)} onChange={e => set('email', e.target.value)} style={invite.email ? { background: '#F6F5F9' } : undefined} placeholder={invite.email ? undefined : 'กรอกอีเมลของผู้สมัคร'} /></FormField>{field('phone','โทรศัพท์','tel')}</div>
      <div className="divider" /><div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 14, color: 'var(--purple-600)', marginBottom: 14 }}>ข้อมูลการทำงาน</div>
      <div className="invite-form-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 16, marginBottom: 24 }}><FormField label="ฝ่าย" required><select className="inp" required value={form.department_id} onChange={e => set('department_id', e.target.value)}><option value="" disabled>กรุณาเลือกฝ่าย</option>{uniqueDepartments.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}</select></FormField><FormField label="ตำแหน่ง (ไม่บังคับ)"><input className="inp" list="invite-position-options" value={form.position_name} onChange={e => set('position_name', e.target.value)} /><datalist id="invite-position-options">{invite.positions.map(position => <option key={position.id} value={position.name} />)}</datalist></FormField><FormField label="ประเภทพนักงาน" required><select className="inp" value={form.employee_type} onChange={e => set('employee_type', e.target.value)}>{EMPLOYEE_TYPE_OPTIONS.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}</select></FormField>{form.employee_type === 'OTHER' && field('employee_type_other','ประเภทพนักงานอื่นๆ','text',true,{ maxLength: 150 })}<FormField label="วันที่เริ่มงาน (พ.ศ.) (ไม่บังคับ)"><BuddhistDateInput value={form.start_date} onChange={value => set('start_date', value)} /></FormField><FormField label="วันที่สิ้นสุด (พ.ศ.) (ไม่บังคับ)"><BuddhistDateInput value={form.end_date} onChange={value => set('end_date', value)} /></FormField></div>
      <div style={{ marginTop: -8, marginBottom: 24 }}><FormField label="หน่วยงาน (ไม่บังคับ)"><input className="inp" list="invite-organization-options" value={form.organization_name} onChange={e => set('organization_name', e.target.value)} /><datalist id="invite-organization-options">{invite.organizations.filter(organization => organization.is_active).map(organization => <option key={organization.id} value={organization.name} />)}</datalist></FormField></div>
      <div className="divider" /><div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 14, color: 'var(--purple-600)', marginBottom: 14 }}>ข้อมูลเงินเดือน</div>
      <div className="invite-form-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 16 }}>{field('base_salary','ฐานเงินเดือน (บาท)','number',true,{ min: 0.01, step: '0.01' })}{field('bank_name','ธนาคาร')}{field('bank_account_no','เลขบัญชีธนาคาร')}</div>
      <div className="divider" /><div style={{ fontFamily: 'var(--font-display)', fontWeight: 700, fontSize: 14, color: 'var(--purple-600)', marginBottom: 14 }}>สร้างบัญชี</div><div className="invite-form-grid" style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0,1fr))', gap: 16 }}>{field('username','ชื่อผู้ใช้','text',true,{ pattern: '[A-Za-z0-9._-]+', title: 'ใช้ภาษาอังกฤษ ตัวเลข จุด ขีดกลาง หรือขีดล่างเท่านั้น ห้ามเว้นวรรค' })}{passwordField('password','รหัสผ่าน',showPassword,setShowPassword)}{passwordField('confirm_password','ยืนยันรหัสผ่าน',showConfirmPassword,setShowConfirmPassword)}</div><div style={{ marginTop: 8, color: 'var(--text-secondary)', fontSize: 12 }}>ชื่อผู้ใช้และรหัสผ่านใช้ภาษาอังกฤษ ตัวเลข หรือสัญลักษณ์เท่านั้น และห้ามเว้นวรรค</div>
      <button aria-busy={saving} disabled={saving} type="submit" style={{ marginTop: 26, width: '100%', border: 0, borderRadius: 10, padding: 13, background: '#7C4DDB', color: 'white', fontWeight: 700, fontSize: 15, display: 'inline-flex', justifyContent: 'center', alignItems: 'center', gap: 6, cursor: saving ? 'progress' : 'pointer' }}><BusyLabel busy={saving} label="กำลังส่งคำขอ…">ส่งคำขอให้แอดมินตรวจสอบ</BusyLabel></button>
    </form>}
  </div></div>
}

export default function App() {
  const inviteMatch = window.location.pathname.match(/^\/invite\/([^/]+)$/)
  if (inviteMatch) return <InvitePage token={decodeURIComponent(inviteMatch[1])} />
  const [departments, setDepartments] = useState<Department[]>([])
  const [databaseEmployees, setDatabaseEmployees] = useState<DatabaseEmployee[]>([])
  const [positions, setPositions] = useState<Position[]>([])
  const [organizations, setOrganizations] = useState<Organization[]>([])
  const [payItemTypes, setPayItemTypes] = useState<PayItemType[]>([])
  const [employeeLoading, setEmployeeLoading] = useState(true)
  const [employeeError, setEmployeeError] = useState('')
  const [payrollError, setPayrollError] = useState('')
  const [payrollReferenceReady, setPayrollReferenceReady] = useState(false)
  const [loggedIn, setLoggedIn] = useState(false)
  const [authChecking, setAuthChecking] = useState(() => Boolean(getAccessToken()))
  const [mustChangePassword, setMustChangePassword] = useState(false)
  const [loginNotice, setLoginNotice] = useState('')
  const [role, setRole] = useState<Role>('hr')
  const [userName, setUserName] = useState('')
  const [accountUsername, setAccountUsername] = useState('')
  const [currentUserId, setCurrentUserId] = useState<number | null>(null)
  const [canApprovePayroll, setCanApprovePayroll] = useState(false)
  const [canReview, setCanReview] = useState(false)
  const [userDepartment, setUserDepartment] = useState<string | null>(null)
  const [profileMenuOpen, setProfileMenuOpen] = useState(false)
  const [announcementOpenSignal, setAnnouncementOpenSignal] = useState(0)
  const [maintenance, setMaintenance] = useState<{ announcement: SystemAnnouncement; releaseId: string } | null>(null)
  const [showMyInfo, setShowMyInfo] = useState(false)
  const [showSessions, setShowSessions] = useState(false)
  const [authSessions, setAuthSessions] = useState<AuthSession[]>([])
  const [sessionsLoading, setSessionsLoading] = useState(false)
  const [showPasswordReset, setShowPasswordReset] = useState(false)
  const [showUsernameChange, setShowUsernameChange] = useState(false)
  const [newUsername, setNewUsername] = useState('')
  const [usernameSaving, setUsernameSaving] = useState(false)
  const [currentPassword, setCurrentPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [confirmNewPassword, setConfirmNewPassword] = useState('')
  const [passwordSaving, setPasswordSaving] = useState(false)
  const [page, setPageState] = useState<Page>('dashboard')
  const pageRef = useRef<Page>('dashboard')
  const setPage = useCallback((next: Page) => {
    if (next === pageRef.current) return
    pageRef.current = next
    window.history.pushState({ payflowPage: next }, '', window.location.pathname)
    setPageState(next)
  }, [])
  useEffect(() => {
    const onBack = (event: PopStateEvent) => {
      const next = (event.state?.payflowPage || 'dashboard') as Page
      if (event.state?.periodId !== undefined) setActivePeriodId(event.state.periodId)
      if (event.state?.deptId !== undefined) setActiveDeptId(event.state.deptId)
      if (event.state?.empId !== undefined) setEditEmpId(event.state.empId)
      pageRef.current = next
      setPageState(next)
    }
    window.addEventListener('popstate', onBack)
    return () => window.removeEventListener('popstate', onBack)
  }, [])
  useEffect(() => {
    if (!getAccessToken()) { setAuthChecking(false); return }
    let cancelled = false
    let retryTimer: number | undefined
    const restore = async () => {
      try {
        const user = await getCurrentUser()
        if (cancelled) return
        if (!['hr', 'admin', 'director', 'reviewer'].includes(user.role)) throw new Error('SESSION_EXPIRED')
        setCurrentUserId(user.id)
        setUserName(user.full_name || user.username)
        setAccountUsername(user.username)
        setRole(user.role as Role)
        setUserDepartment(user.department_name)
        setCanApprovePayroll(user.role === 'director' || (user.role === 'admin' && user.can_approve_payroll))
        setCanReview(user.role === 'reviewer' || Boolean(user.can_review_payroll))
        setMustChangePassword(Boolean(user.must_change_password))
        setLoggedIn(true)
        const restored = (window.history.state?.payflowPage || 'dashboard') as Page
        pageRef.current = restored
        setPageState(restored)
        setAuthChecking(false)
      } catch (error) {
        if (cancelled) return
        if (error instanceof Error && error.message === 'SESSION_EXPIRED') {
          clearAccessToken()
          setLoginNotice('เซสชันหมดอายุแล้ว กรุณาเข้าสู่ระบบอีกครั้ง')
          setAuthChecking(false)
        } else retryTimer = window.setTimeout(() => void restore(), 3000)
      }
    }
    void restore()
    return () => { cancelled = true; window.clearTimeout(retryTimer) }
  }, [])
  const [periods, setPeriods] = useState<PayrollPeriod[]>([])
  const [activePeriodId, setActivePeriodId] = useState<string>(() => window.history.state?.periodId ?? '')
  const [activeDeptId, setActiveDeptId] = useState<string>(() => window.history.state?.deptId ?? '')
  const periodsRef = useRef(periods)
  periodsRef.current = periods
  const [editEmpId, setEditEmpId] = useState<number | null>(() => window.history.state?.empId ?? null)
  useEffect(() => {
    if (!loggedIn) return
    window.history.replaceState({ payflowPage: page, periodId: activePeriodId, deptId: activeDeptId, empId: editEmpId }, '')
  }, [loggedIn, page, activePeriodId, activeDeptId, editEmpId])
  // History can hold pages of whoever used this tab before; never show one this account cannot use.
  useEffect(() => {
    if (!loggedIn) return
    const blocked = ((page === 'admin-users' || page === 'admin-logs') && role !== 'admin')
      || (page === 'director-approvals' && !canApprovePayroll)
      || (page === 'reviewer-approvals' && !canReview)
      || (page as string) === 'login'
    if (blocked) { pageRef.current = 'dashboard'; setPageState('dashboard') }
  }, [loggedIn, page, role, canApprovePayroll, canReview])
  const [toast, setToast] = useState<{ msg: string; type?: 'success' | 'error' | 'info'; key: number } | null>(null)
  const toastKey = useRef(0)
  const payrollSyncVersionRef = useRef<string | null>(null)
  const payrollSyncCheckingRef = useRef(false)
  const announcementRefreshInProgressRef = useRef(false)
  const announcementRetryAfterRef = useRef<Record<number, number>>({})
  const currentReleaseIdRef = useRef<string | null>(null)

  const syncPayrollEmployeeEmails = useCallback((employees: DatabaseEmployee[]) => {
    const emailByCode = new Map(employees.map(employee => [employee.employee_code, employee.email ?? '']))
    setPeriods(current => current.map(period => ({
      ...period,
      depts: period.depts.map(department => ({
        ...department,
        employees: department.employees?.map(employee => ({ ...employee, email: emailByCode.get(employee.id) ?? employee.email })),
      })),
    })))
  }, [])

  const reloadEmployeeDirectory = useCallback(async (optimisticEmployee?: DatabaseEmployee) => {
    if (optimisticEmployee) {
      setDatabaseEmployees(current => {
        const existingIndex = current.findIndex(employee => employee.id === optimisticEmployee.id)
        return existingIndex >= 0
          ? current.map(employee => employee.id === optimisticEmployee.id ? optimisticEmployee : employee)
          : [...current, optimisticEmployee]
      })
    }
    const [employeeData, positionData] = await Promise.all([getEmployees(), getPositions()])
    setDatabaseEmployees(employeeData)
    setPositions(positionData)
    syncPayrollEmployeeEmails(employeeData)
  }, [syncPayrollEmployeeEmails])

  const updateEmailLocally = useCallback((employeeId: number, email: string) => {
    setDatabaseEmployees(current => current.map(employee => employee.id === employeeId ? { ...employee, email } : employee))
    setPeriods(current => current.map(period => ({
      ...period,
      depts: period.depts.map(department => ({
        ...department,
        employees: department.employees?.map(employee => employee.databaseId === employeeId ? { ...employee, email } : employee),
      })),
    })))
  }, [])

  const applyEmployeeSaved = useCallback((savedEmployee: DatabaseEmployee, createdPosition?: Position) => {
    setDatabaseEmployees(current => {
      const existingIndex = current.findIndex(employee => employee.id === savedEmployee.id)
      return existingIndex >= 0
        ? current.map(employee => employee.id === savedEmployee.id ? savedEmployee : employee)
        : [...current, savedEmployee]
    })
    if (createdPosition) {
      setPositions(current => current.some(position => position.id === createdPosition.id)
        ? current
        : [...current, createdPosition])
    }
    // Payroll figures are a historical snapshot, but a payslip must always use
    // the employee's latest email address.  Keep that small part in sync
    // locally rather than reloading the complete application payload.
    updateEmailLocally(savedEmployee.id, savedEmployee.email ?? '')
  }, [updateEmailLocally])

  const applyEmployeeDeactivated = useCallback((employeeId: number) => {
    // The server leaves terminated employees out of the directory, so do the same.
    setDatabaseEmployees(current => current.filter(employee => employee.id !== employeeId))
  }, [])

  const loadEmployeeData = useCallback(async () => {
      try {
        setEmployeeLoading(true)
        setEmployeeError('')
        // One authenticated request avoids duplicate token checks and a second
        // browser round-trip on every login or full refresh.
        const { employees: employeeData, departments: departmentData, positions: positionData, payroll_periods: payrollData, pay_item_types: itemTypeData, organizations: organizationData, warnings } = await getAppData()
        setDatabaseEmployees(employeeData)
        setDepartments(departmentData)
        setPositions(positionData)
        if (!warnings?.pay_item_types) setPayItemTypes(itemTypeData)
        setPayrollReferenceReady(!warnings?.pay_item_types)
        if (!warnings?.organizations) setOrganizations(organizationData)
        if (warnings?.pay_item_types || warnings?.organizations) {
          setEmployeeError('ข้อมูลประกอบบางส่วนโหลดไม่สำเร็จ ระบบเก็บข้อมูลเดิมไว้และจะไม่แสดงเป็นรายการว่าง กรุณากดรีเฟรชอีกครั้ง')
        }

        if (warnings?.payroll_periods) {
          // Preserve the last known payroll state. Replacing it with [] would
          // make a temporary API failure look like the database was erased.
          setPayrollError('ไม่สามารถโหลดข้อมูลรอบเงินเดือนได้ ระบบยังคงแสดงข้อมูลเดิม กรุณากดรีเฟรชอีกครั้ง')
        } else {
          const mappedPeriods = mapPayrollPeriods(payrollData, employeeData, departmentData, positionData)
          setPeriods(mappedPeriods)
          setPayrollError('')
          setActivePeriodId(current => current && mappedPeriods.some(period => period.id === current) ? current : mappedPeriods[0]?.id ?? '')
          const previousPeriods = periodsRef.current
          setActiveDeptId(current => {
            if (current && mappedPeriods.some(period => period.depts.some(department => department.id === current))) return current
            // A revision or restore gives the batch a new id: stay on the same
            // department of the same period instead of jumping to the first one.
            const previousPeriod = previousPeriods.find(period => period.depts.some(department => department.id === current))
            const previousName = previousPeriod?.depts.find(department => department.id === current)?.department
            const replacement = mappedPeriods.find(period => period.id === previousPeriod?.id)?.depts.find(department => department.department === previousName)
            return replacement?.id ?? mappedPeriods[0]?.depts[0]?.id ?? ''
          })
        }
      } catch (loadError) {
        setPayrollReferenceReady(false)
        setEmployeeError(loadError instanceof Error ? loadError.message : 'เกิดข้อผิดพลาดในการโหลดข้อมูล')
      } finally {
        setEmployeeLoading(false)
      }
  }, [])

  useEffect(() => {
    if (!loggedIn || mustChangePassword) {
      payrollSyncVersionRef.current = null
      return
    }
    let cancelled = false
    const loadInitialData = async () => {
      try {
        const versionBeforeLoad = await getPayrollSyncVersion()
        await loadEmployeeData()
        const versionAfterLoad = await getPayrollSyncVersion()
        if (cancelled) return
        payrollSyncVersionRef.current = versionAfterLoad
        if (versionBeforeLoad !== versionAfterLoad) await loadEmployeeData()
      } catch {
        // Still load the page if the lightweight version check is temporarily
        // unavailable. Authentication remains untouched and the user stays on
        // the current page.
        if (!cancelled) await loadEmployeeData()
      }
    }
    void loadInitialData()
    return () => { cancelled = true }
  }, [loggedIn, mustChangePassword, loadEmployeeData])

  const checkPayrollSync = useCallback(async () => {
    if (!loggedIn || payrollSyncCheckingRef.current) return
    payrollSyncCheckingRef.current = true
    try {
      const version = await getPayrollSyncVersion()
      const previousVersion = payrollSyncVersionRef.current
      payrollSyncVersionRef.current = version
      if (previousVersion !== null && previousVersion !== version) {
        await loadEmployeeData()
      }
    } catch {
      // Keep the last successfully loaded data visible. The next scheduled
      // check retries automatically without repeatedly disturbing the user.
    } finally {
      payrollSyncCheckingRef.current = false
    }
  }, [loggedIn, loadEmployeeData])

  useEffect(() => {
    if (!loggedIn) return
    const timer = window.setInterval(() => { void checkPayrollSync() }, 3000)
    const checkWhenVisible = () => {
      if (document.visibilityState === 'visible') void checkPayrollSync()
    }
    const checkWhenFocused = () => { void checkPayrollSync() }
    document.addEventListener('visibilitychange', checkWhenVisible)
    window.addEventListener('focus', checkWhenFocused)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', checkWhenVisible)
      window.removeEventListener('focus', checkWhenFocused)
    }
  }, [loggedIn, checkPayrollSync])

  useEffect(() => {
    if (loggedIn) void checkPayrollSync()
  }, [page, loggedIn, checkPayrollSync])

  const showToast = useCallback((msg: string, type?: 'success' | 'error' | 'info') => {
    setToast({ msg, type, key: ++toastKey.current })
  }, [])

  const checkSystemUpdateAnnouncements = useCallback(async () => {
    if (!loggedIn || maintenance || announcementRefreshInProgressRef.current) return
    try {
      const snapshot = await getAnnouncementSnapshot()
      const announcements = snapshot.announcements
      const now = new Date(snapshot.server_time).getTime()
      const due = announcements.find(item => {
        if (new Date(item.starts_at).getTime() > now) return false
        if (sessionStorage.getItem(`payflow-update-refreshed:${item.id}`)) return false
        return (announcementRetryAfterRef.current[item.id] ?? 0) <= now
      })
      if (!due) return

      const releaseSnapshot = await getSystemReleaseSnapshot()
      // If this backend process started after the scheduled maintenance time,
      // the deployment has already completed. Do not trap a late login on the
      // maintenance screen for an old announcement.
      if (new Date(releaseSnapshot.serverStartedAt).getTime() > new Date(due.starts_at).getTime()) {
        sessionStorage.setItem(`payflow-update-refreshed:${due.id}`, releaseSnapshot.serverStartedAt)
        return
      }

      announcementRefreshInProgressRef.current = true
      const saveResult = await saveOpenEditorsBeforeSystemUpdate(taskCount => {
        if (taskCount > 0) showToast('ระบบกำลังบันทึกข้อมูลที่แก้ไขก่อนปิดปรับปรุง…', 'info')
      })
      if (!saveResult.success) {
        announcementRetryAfterRef.current[due.id] = Date.now() + 60_000
        showToast('ยังรีเฟรชไม่ได้ เนื่องจากมีข้อมูลที่บันทึกไม่สำเร็จ กรุณาตรวจสอบช่องที่แจ้งเตือน ระบบจะลองใหม่อีกครั้ง', 'error')
        return
      }
      const currentReleaseId = currentReleaseIdRef.current ?? releaseSnapshot.releaseId
      currentReleaseIdRef.current = currentReleaseId
      setMaintenance({ announcement: due, releaseId: currentReleaseId })
    } catch {
      // A temporary announcement API failure must never interrupt current work.
    } finally {
      announcementRefreshInProgressRef.current = false
    }
  }, [loggedIn, maintenance, showToast])

  useEffect(() => {
    if (!loggedIn) {
      currentReleaseIdRef.current = null
      return
    }
    void getSystemReleaseId().then(releaseId => { currentReleaseIdRef.current = releaseId }).catch(() => undefined)
  }, [loggedIn])

  useEffect(() => {
    if (!maintenance) return
    let checking = false
    const checkDeployment = async () => {
      if (checking) return
      checking = true
      try {
        const releaseId = await getSystemReleaseId()
        if (releaseId !== maintenance.releaseId) {
          sessionStorage.setItem(`payflow-update-refreshed:${maintenance.announcement.id}`, new Date().toISOString())
          clearAccessToken()
          window.location.reload()
        }
      } catch {
        // During deployment the backend may be temporarily unavailable.
        // Keep the maintenance screen visible and retry when it is healthy.
      } finally {
        checking = false
      }
    }
    void checkDeployment()
    const timer = window.setInterval(() => { void checkDeployment() }, 5_000)
    return () => window.clearInterval(timer)
  }, [maintenance])

  useEffect(() => {
    if (!loggedIn) return
    void checkSystemUpdateAnnouncements()
    const timer = window.setInterval(() => { void checkSystemUpdateAnnouncements() }, 10_000)
    const checkWhenVisible = () => {
      if (document.visibilityState === 'visible') void checkSystemUpdateAnnouncements()
    }
    document.addEventListener('visibilitychange', checkWhenVisible)
    window.addEventListener('focus', checkSystemUpdateAnnouncements)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', checkWhenVisible)
      window.removeEventListener('focus', checkSystemUpdateAnnouncements)
    }
  }, [loggedIn, checkSystemUpdateAnnouncements])

  const handleLogin = (user: AuthUser) => {
    setCanReview(user.role === 'reviewer' || Boolean(user.can_review_payroll))
    setLoginNotice(''); setCurrentUserId(user.id); setUserName(user.full_name || user.username); setAccountUsername(user.username); setRole(user.role as Role); setUserDepartment(user.department_name); setCanApprovePayroll(user.role === 'director' || (user.role === 'admin' && user.can_approve_payroll)); setMustChangePassword(Boolean(user.must_change_password)); setLoggedIn(true); pageRef.current = 'dashboard'; window.history.replaceState({ payflowPage: 'dashboard' }, '', window.location.pathname); setPageState('dashboard')
  }

  const handleLogout = () => { void logoutCurrentSession(); clearAccessToken(); setProfileMenuOpen(false); setCurrentUserId(null); setCanApprovePayroll(false); setCanReview(false); setLoggedIn(false); pageRef.current = 'dashboard'; window.history.replaceState({ payflowPage: 'dashboard' }, '', window.location.pathname); setPageState('dashboard') }

  const openSessions = async () => {
    setProfileMenuOpen(false); setShowSessions(true); setSessionsLoading(true)
    try { setAuthSessions(await getAuthSessions()) }
    catch (error) { showToast(error instanceof Error ? error.message : 'โหลดอุปกรณ์ที่เข้าสู่ระบบไม่สำเร็จ', 'error') }
    finally { setSessionsLoading(false) }
  }

  const removeSession = async (session: AuthSession) => {
    if (!window.confirm(`ให้ออกจากระบบจาก ${session.device_label} ใช่หรือไม่?`)) return
    try {
      await revokeAuthSession(session.session_id)
      if (session.is_current) { clearAccessToken(); setShowSessions(false); setLoggedIn(false); setPage('login' as Page); return }
      setAuthSessions(current => current.filter(item => item.session_id !== session.session_id))
      showToast('นำอุปกรณ์ออกจากระบบแล้ว', 'success')
    } catch (error) { showToast(error instanceof Error ? error.message : 'นำอุปกรณ์ออกจากระบบไม่สำเร็จ', 'error') }
  }

  useEffect(() => {
    if (!loggedIn) return
    let checking = false
    const verifySession = async () => {
      if (checking) return
      checking = true
      try {
        const status = await checkCurrentSession()
        if (status === 'replaced' || status === 'expired') {
          clearAccessToken()
          setProfileMenuOpen(false)
          setCurrentUserId(null)
          setCanApprovePayroll(false)
          setLoginNotice(status === 'replaced'
            ? 'บัญชีนี้เข้าสู่ระบบจากอุปกรณ์อื่นแล้ว ระบบจึงออกจากระบบบนอุปกรณ์นี้เพื่อความปลอดภัย'
            : 'เซสชันหมดอายุแล้ว กรุณาเข้าสู่ระบบอีกครั้ง')
          setLoggedIn(false)
          setPage('login' as Page)
        }
      } finally {
        checking = false
      }
    }
    void verifySession()
    const timer = window.setInterval(() => { void verifySession() }, 5_000)
    const verifyWhenActive = () => { if (document.visibilityState === 'visible') void verifySession() }
    document.addEventListener('visibilitychange', verifyWhenActive)
    window.addEventListener('focus', verifySession)
    return () => {
      window.clearInterval(timer)
      document.removeEventListener('visibilitychange', verifyWhenActive)
      window.removeEventListener('focus', verifySession)
    }
  }, [loggedIn])
  const roleLabel: Record<Role, string> = { hr: 'พนักงานฝ่ายธุรการ', director: 'ผู้บริหาร', admin: 'แอดมิน', reviewer: 'ผู้ตรวจสอบ' }
  const saveMyPassword = async () => {
    if (newPassword.length < 8) { showToast('รหัสผ่านใหม่ต้องมีอย่างน้อย 8 ตัวอักษร', 'error'); return }
    if (newPassword !== confirmNewPassword) { showToast('รหัสผ่านใหม่และยืนยันรหัสผ่านไม่ตรงกัน', 'error'); return }
    try { setPasswordSaving(true); await changeMyPassword(currentPassword, newPassword); setMustChangePassword(false); setShowPasswordReset(false); setCurrentPassword(''); setNewPassword(''); setConfirmNewPassword(''); showToast('เปลี่ยนรหัสผ่านเรียบร้อยแล้ว', 'success') } catch (error) { showToast(error instanceof Error ? error.message : 'เปลี่ยนรหัสผ่านไม่สำเร็จ', 'error') } finally { setPasswordSaving(false) }
  }
  const saveMyUsername = async () => {
    if (!/^[A-Za-z0-9._-]{3,100}$/.test(newUsername)) { showToast('ชื่อผู้ใช้ต้องเป็นอักษรอังกฤษ ตัวเลข จุด หรือขีด และไม่เว้นวรรค', 'error'); return }
    setUsernameSaving(true)
    try {
      await changeMyUsername(newUsername)
      clearAccessToken()
      setShowUsernameChange(false)
      setLoggedIn(false)
      setLoginNotice(`เปลี่ยนชื่อผู้ใช้แล้ว กรุณาเข้าสู่ระบบด้วย ${newUsername}`)
      pageRef.current = 'dashboard'
      window.history.replaceState({ payflowPage: 'dashboard' }, '', window.location.pathname)
      setPageState('dashboard')
    } catch (error) { showToast(error instanceof Error ? error.message : 'เปลี่ยนชื่อผู้ใช้ไม่สำเร็จ', 'error') }
    finally { setUsernameSaving(false) }
  }

  if (authChecking) return <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center' }} role="status"><span className="btn-spinner" /> กำลังตรวจสอบการเข้าสู่ระบบ…</div>
  if (!loggedIn) return <LoginPage onLogin={handleLogin} notice={loginNotice} />

  if (mustChangePassword) return <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, background: '#F6F3FF' }}><div className="card" style={{ width: 'min(430px, 100%)', padding: 28 }}><h1 style={{ fontSize: 20, margin: '0 0 8px' }}>ตั้งรหัสผ่านใหม่</h1><p style={{ color: 'var(--text-secondary)', fontSize: 13 }}>กรุณาเปลี่ยนรหัสผ่านชั่วคราวก่อนเข้าใช้งาน</p><div className="flex flex-col gap-3"><FormField label="รหัสผ่านชั่วคราว" required><input className="inp" type="password" autoComplete="current-password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} /></FormField><FormField label="รหัสผ่านใหม่" required><input className="inp" type="password" autoComplete="new-password" value={newPassword} onChange={event => setNewPassword(event.target.value)} /></FormField><FormField label="ยืนยันรหัสผ่านใหม่" required><input className="inp" type="password" autoComplete="new-password" value={confirmNewPassword} onChange={event => setConfirmNewPassword(event.target.value)} /></FormField><button className="btn btn-primary" disabled={passwordSaving || !currentPassword || !newPassword || !confirmNewPassword} onClick={() => void saveMyPassword()}><BusyLabel busy={passwordSaving} label="กำลังบันทึก…">เปลี่ยนรหัสผ่าน</BusyLabel></button><button className="btn btn-ghost" onClick={handleLogout}>ออกจากระบบ</button></div></div></div>

  if (maintenance) return (
    <div style={{ minHeight: '100vh', display: 'grid', placeItems: 'center', padding: 24, background: 'linear-gradient(145deg, #F6F3FF 0%, #FFFFFF 55%, #F3EEFF 100%)', color: '#24202E' }}>
      <div role="status" aria-live="polite" style={{ width: 'min(560px, 100%)', padding: '42px 34px', background: '#FFFFFF', border: '1px solid #E4DDF5', borderRadius: 22, boxShadow: '0 20px 55px rgba(67, 45, 120, .14)', textAlign: 'center' }}>
        <div className="btn-spinner" style={{ width: 38, height: 38, borderWidth: 4, margin: '0 auto 22px', color: '#7651DC' }} />
        <h1 style={{ margin: 0, fontFamily: 'var(--font-display)', fontSize: 25 }}>ขณะนี้กำลังปรับปรุงระบบ</h1>
        <p style={{ margin: '12px auto 0', maxWidth: 430, color: 'var(--text-secondary)', lineHeight: 1.75, fontSize: 14 }}>{maintenance.announcement.title}</p>
        <p style={{ margin: '8px auto 0', maxWidth: 430, color: 'var(--text-muted)', lineHeight: 1.65, fontSize: 13 }}>ระบบได้บันทึกข้อมูลที่แก้ไขเรียบร้อยแล้ว กรุณาเปิดหน้านี้ไว้ ระบบจะกลับไปยังหน้าเข้าสู่ระบบโดยอัตโนมัติเมื่อการอัปเดตเสร็จสมบูรณ์</p>
        <div style={{ marginTop: 22, paddingTop: 18, borderTop: '1px solid #EEEAF5', color: '#7651DC', fontSize: 12.5, fontWeight: 600 }}>กำลังตรวจสอบเวอร์ชันใหม่…</div>
      </div>
    </div>
  )

  const visiblePeriods = periods
  const visibleDepartments = departments
  const visibleEmployees = databaseEmployees

  const activePeriod = visiblePeriods.find(p => p.id === activePeriodId) ?? visiblePeriods[0]
  const activeDept = activePeriod?.depts.find(d => d.id === activeDeptId) ?? activePeriod?.depts[0]

  const pageTitle: Partial<Record<Page, string>> = {
    dashboard: 'หน้าหลัก', periods: 'รอบเงินเดือน', employees: 'พนักงาน',
    'payslip-status': 'สถานะการส่งอีเมล', 'director-approvals': 'อนุมัติเงินเดือน', 'reviewer-approvals': 'ตรวจเงินเดือน',
    'annual-tax': 'รายงาน',
    'admin-users': 'จัดการผู้ใช้งาน', 'period-detail': 'รายละเอียดรอบเงินเดือน',
    'admin-logs': 'บันทึกการใช้งานระบบ',
    'dept-table': 'รายละเอียดรอบเงินเดือน', 'director-detail': 'รายละเอียดการอนุมัติ',
    'employee-form': 'ข้อมูลพนักงาน',
  }
  const backTarget: Partial<Record<Page, Page>> = {
    'period-detail': 'periods',
    'dept-table': role === 'hr' ? 'periods' : 'period-detail',
    'director-detail': canReview ? 'reviewer-approvals' : 'director-approvals',
    'employee-form': 'employees',
  }
  const canGoBack = Boolean(backTarget[page])

  return (
    <div style={{ display: 'flex', minHeight: '100vh' }}>
      <Background />
      <Sidebar role={role} page={page} setPage={setPage} canApprovePayroll={canApprovePayroll} canReview={canReview} />

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, overflow: 'hidden' }}>
        {/* Topbar */}
        <header style={{ background: 'rgba(255,255,255,0.80)', backdropFilter: 'blur(16px)', borderBottom: '1px solid rgba(0,0,0,0.06)', padding: '0 28px', height: 56, display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexShrink: 0, position: 'sticky', top: 0, zIndex: 10 }}>
          {canGoBack ? (
            <button
              type="button"
              onClick={() => setPage(backTarget[page] as Page)}
              aria-label="ย้อนกลับ"
              title="ย้อนกลับ"
              style={{ border: 0, background: 'transparent', color: '#4A3A78', cursor: 'pointer', fontSize: 14, fontWeight: 700, padding: '6px 0', display: 'inline-flex', alignItems: 'center', gap: 6 }}
            >
              <span aria-hidden="true" style={{ fontSize: 20, lineHeight: 1 }}>←</span>
              <span>ย้อนกลับ</span>
            </button>
          ) : (
            <div style={{ fontSize: 14, fontWeight: 600, color: '#1A1A1A' }}>{pageTitle[page] ?? ''}</div>
          )}
          <div className="flex items-center gap-3" style={{ position: 'relative' }}>
            <div style={{ fontSize: 12.5, color: 'var(--text-secondary)' }}>รอบปัจจุบัน: <strong style={{ color: '#1A1A1A' }}>{visiblePeriods[0] ? periodLabel(visiblePeriods[0]) : 'ยังไม่มีรอบเงินเดือน'}</strong></div>
            <button type="button" aria-label="เมนูผู้ใช้งาน" title="เมนูผู้ใช้งาน" onClick={() => setProfileMenuOpen(open => !open)} style={{ width: 34, height: 34, borderRadius: '50%', border: '1px solid #DCD7EC', background: '#FFFFFF', color: '#6C52D9', display: 'grid', placeItems: 'center', cursor: 'pointer', boxShadow: '0 1px 3px rgba(0,0,0,.05)' }}><PersonIcon /></button>
            {profileMenuOpen && <div style={{ position: 'absolute', top: 43, right: 0, width: 218, background: '#FFFFFF', border: '1px solid rgba(89,68,140,.14)', borderRadius: 12, boxShadow: '0 12px 28px rgba(39,28,66,.16)', padding: 6, zIndex: 30 }}><div style={{ padding: '9px 11px 10px', borderBottom: '1px solid rgba(0,0,0,.06)', marginBottom: 4 }}><div style={{ fontWeight: 700, fontSize: 13 }}>{userName}</div><div style={{ fontSize: 11.5, color: 'var(--text-muted)', marginTop: 2 }}>{roleLabel[role]}</div></div><button className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start', fontSize: 13 }} onClick={() => { setProfileMenuOpen(false); setShowMyInfo(true) }}>ข้อมูลของฉัน</button><button className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start', fontSize: 13 }} onClick={() => void openSessions()}>อุปกรณ์ที่เข้าสู่ระบบ</button><button className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start', fontSize: 13 }} onClick={() => { setProfileMenuOpen(false); setNewUsername(accountUsername); setShowUsernameChange(true) }}>เปลี่ยนชื่อผู้ใช้</button><button className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start', fontSize: 13 }} onClick={() => { setProfileMenuOpen(false); setShowPasswordReset(true) }}>รีเซ็ตรหัสผ่าน</button>{role === 'admin' && <button className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start', fontSize: 13 }} onClick={() => { setProfileMenuOpen(false); setPage('dashboard'); setAnnouncementOpenSignal(value => value + 1) }}>ประกาศ</button>}<button className="btn btn-ghost" style={{ width: '100%', justifyContent: 'flex-start', color: '#C2413A', fontSize: 13 }} onClick={handleLogout}>ออกจากระบบ</button></div>}
          </div>
        </header>

        {showMyInfo && <Modal title="ข้อมูลของฉัน" onClose={() => setShowMyInfo(false)}><div className="flex flex-col gap-3"><div style={{ display: 'grid', gridTemplateColumns: '110px 1fr', gap: '10px 16px', fontSize: 14 }}><span style={{ color: 'var(--text-secondary)' }}>ชื่อ</span><strong>{userName}</strong><span style={{ color: 'var(--text-secondary)' }}>ชื่อผู้ใช้</span><strong style={{ fontFamily: 'monospace' }}>{accountUsername}</strong><span style={{ color: 'var(--text-secondary)' }}>สิทธิ์</span><strong>{roleLabel[role]}</strong>{userDepartment && <><span style={{ color: 'var(--text-secondary)' }}>ฝ่าย</span><strong>{userDepartment}</strong></>}</div><div className="flex justify-end"><button className="btn btn-secondary" onClick={() => setShowMyInfo(false)}>ปิด</button></div></div></Modal>}
        {showUsernameChange && <Modal title="เปลี่ยนชื่อผู้ใช้" onClose={() => !usernameSaving && setShowUsernameChange(false)}><div className="flex flex-col gap-3"><FormField label="ชื่อผู้ใช้ใหม่" required><input className="inp" value={newUsername} autoComplete="username" onChange={event => setNewUsername(event.target.value)} /></FormField><div style={{ fontSize: 12, color: 'var(--text-secondary)' }}>ใช้ตัวอักษรอังกฤษ ตัวเลข จุด หรือขีด โดยไม่เว้นวรรค หลังบันทึกต้องเข้าสู่ระบบใหม่</div><div className="flex justify-end gap-2"><button className="btn btn-secondary" disabled={usernameSaving} onClick={() => setShowUsernameChange(false)}>ยกเลิก</button><button className="btn btn-primary" disabled={usernameSaving || newUsername === accountUsername} onClick={() => void saveMyUsername()}><BusyLabel busy={usernameSaving} label="กำลังบันทึก…">บันทึก</BusyLabel></button></div></div></Modal>}
        {showSessions && <Modal title="อุปกรณ์ที่เข้าสู่ระบบ" onClose={() => setShowSessions(false)}><div className="flex flex-col gap-3"><div style={{ color: 'var(--text-secondary)', fontSize: 13 }}>บัญชีหนึ่งใช้งานพร้อมกันได้สูงสุด 2 อุปกรณ์</div>{sessionsLoading ? <div style={{ padding: 20, textAlign: 'center' }}><span className="btn-spinner" /> กำลังโหลด…</div> : authSessions.map(session => <div key={session.session_id} className="card" style={{ padding: 14, display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}><div><strong>{session.device_label}{session.is_current ? ' · เครื่องนี้' : ''}</strong><div style={{ marginTop: 4, color: 'var(--text-secondary)', fontSize: 12 }}>เข้าสู่ระบบ {new Date(session.created_at).toLocaleString('th-TH')} · IP {session.ip_address || 'ไม่ทราบ'}</div></div><button className="btn btn-danger btn-xs" onClick={() => void removeSession(session)}>ออกจากระบบ</button></div>)}</div></Modal>}
        {showPasswordReset && <Modal title="รีเซ็ตรหัสผ่าน" onClose={() => setShowPasswordReset(false)}><div className="flex flex-col gap-4"><FormField label="รหัสผ่านปัจจุบัน" required><input className="inp" type="password" value={currentPassword} onChange={event => setCurrentPassword(event.target.value)} /></FormField><FormField label="รหัสผ่านใหม่" required><input className="inp" type="password" minLength={8} value={newPassword} onChange={event => setNewPassword(event.target.value)} /></FormField><FormField label="ยืนยันรหัสผ่านใหม่" required><input className="inp" type="password" minLength={8} value={confirmNewPassword} onChange={event => setConfirmNewPassword(event.target.value)} /></FormField><div className="flex justify-end gap-3"><button className="btn btn-secondary" disabled={passwordSaving} onClick={() => setShowPasswordReset(false)}>ยกเลิก</button><button className="btn btn-primary" aria-busy={passwordSaving} disabled={passwordSaving || !currentPassword || !newPassword || !confirmNewPassword} onClick={() => void saveMyPassword()}><BusyLabel busy={passwordSaving} label="กำลังบันทึก…">บันทึกรหัสผ่านใหม่</BusyLabel></button></div></div></Modal>}

        {/* Content */}
        <main style={{ flex: 1, padding: '28px 32px', overflowY: 'auto' }}>
          {page === 'dashboard' && (
            <Dashboard role={role} canReview={canReview} userName={userName} userDepartment={userDepartment} periods={visiblePeriods}
              employees={visibleEmployees} departments={visibleDepartments} setPage={setPage}
              setActivePeriodId={setActivePeriodId} setActiveDeptId={setActiveDeptId} showToast={showToast} announcementOpenSignal={announcementOpenSignal} onAnnouncementOpenConsumed={() => setAnnouncementOpenSignal(0)} />
          )}
          {page === 'periods' && (
            <PeriodsPage periods={visiblePeriods} departments={visibleDepartments} setPage={setPage} setActivePeriodId={setActivePeriodId} setActiveDeptId={setActiveDeptId} role={role} userDepartment={userDepartment} reloadPayroll={loadEmployeeData} error={payrollError} showToast={showToast} />
          )}
          {page === 'period-detail' && activePeriod && (
            <PeriodDetail period={activePeriod} setPage={setPage} setActiveDeptId={setActiveDeptId} role={role} canReview={canReview} />
          )}
          {page === 'dept-table' && activePeriod && activeDept && (
            <DeptPayrollTable key={activeDept.databaseId ?? activeDept.id} period={activePeriod} dept={activeDept} setPeriods={setPeriods} setPage={setPage} showToast={showToast}
              databaseEmployees={visibleEmployees} departments={departments} positions={positions} payItemTypes={payItemTypes} setPayItemTypes={setPayItemTypes} reloadPayroll={loadEmployeeData} payrollReferenceReady={payrollReferenceReady} canApprovePayroll={canApprovePayroll} currentUserId={currentUserId} currentUserName={userName} canMergePayItemTypes={role === 'admin'} />
          )}
          {page === 'director-approvals' && (
            <DirectorApprovals periods={visiblePeriods} setPage={setPage} setActivePeriodId={setActivePeriodId} setActiveDeptId={setActiveDeptId} />
          )}
          {page === 'reviewer-approvals' && canReview && (
            <DirectorApprovals reviewer periods={visiblePeriods} setPage={setPage} setActivePeriodId={setActivePeriodId} setActiveDeptId={setActiveDeptId} />
          )}
          {page === 'director-detail' && activePeriod && activeDept && (
            <DirectorDetail period={activePeriod} dept={activeDept} setPeriods={setPeriods} setPage={setPage} showToast={showToast} reloadPayroll={loadEmployeeData} payItemTypes={payItemTypes} canApprovePayroll={canApprovePayroll} currentUserId={currentUserId} canManagePayroll={role === 'admin' || role === 'hr'} reviewer={canReview && activeDept.status === 'review_pending'} />
          )}
          {page === 'employees' && (
            <EmployeesPage
              employees={databaseEmployees}
              departments={departments}
              positions={positions}
              loading={employeeLoading}
              error={employeeError}
              role={role}
              setPage={setPage}
              setEditEmpId={setEditEmpId}
              onChanged={applyEmployeeDeactivated}
              showToast={showToast}
            />
          )}
          {page === 'employee-form' && (
            <EmployeeForm empId={editEmpId} employees={databaseEmployees} departments={departments} positions={positions} organizations={organizations}
              setPage={setPage} showToast={showToast} onSaved={async (employee, position) => { applyEmployeeSaved(employee, position); await loadEmployeeData() }} onOrganizationCreated={organization => setOrganizations(current => current.some(item => item.id === organization.id) ? current : [...current, organization])} />
          )}
          {page === 'payslip-status' && <PayslipStatus periods={visiblePeriods} onReload={loadEmployeeData} onEmployeeEmailUpdated={updateEmailLocally} showToast={showToast} readonly={role === 'reviewer'}
            onManageEmployees={() => setPage('employees')} />}
          {page === 'annual-tax' && <CombinedReportsPage role={role} periods={visiblePeriods} departments={visibleDepartments} organizations={organizations} userDepartment={userDepartment} showToast={showToast} />}
          {page === 'admin-users' && <AdminUsers employees={databaseEmployees} showToast={showToast} currentUserId={currentUserId} onCurrentApprovalPermissionChanged={setCanApprovePayroll} />}
          {page === 'admin-logs' && role === 'admin' && <AdminAuditLogs showToast={showToast} />}
        </main>
      </div>

      {toast && <Toast key={toast.key} msg={toast.msg} type={toast.type} onClose={() => setToast(null)} />}
    </div>
  )
}
