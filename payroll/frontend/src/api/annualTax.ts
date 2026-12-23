import { authorizationHeaders } from './auth'

const API_URL = import.meta.env.VITE_API_URL || 'http://127.0.0.1:8000/api'

export type AnnualTaxRow = {
  employee_id: number
  full_name: string
  department_name: string
  position_name: string
  months: number[]
  approved_months: boolean[]
  total: number
}

export type AnnualReportType = 'tax' | 'income' | 'social_security'

export type MonthlyPayItemLine = {
  code: string
  name: string
  category: 'EARNING' | 'DEDUCTION'
  amount: number
}

export type MonthlyPayrollRow = {
  employee_id: number
  full_name: string
  department_name: string
  organization_id: number | null
  organization_name: string
  employee_type?: string | null
  batch_status?: string | null
  position_name: string
  base_salary: number
  total_earnings: number
  total_deductions: number
  net_pay: number
  lines: MonthlyPayItemLine[]
}

export async function getAnnualTaxReport(year: number, departmentId?: number, reportType: AnnualReportType = 'tax'): Promise<AnnualTaxRow[]> {
  const query = new URLSearchParams({ year: String(year), report_type: reportType })
  if (departmentId) query.set('department_id', String(departmentId))
  const response = await fetch(`${API_URL}/reports/annual-tax?${query.toString()}`, { headers: authorizationHeaders(), cache: 'no-store' })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(typeof body?.detail === 'string' ? body.detail : body?.detail?.message ?? 'ไม่สามารถโหลดรายงานภาษีประจำปีได้')
  }
  const body = await response.json()
  return body.data.rows as AnnualTaxRow[]
}

export type ReceiptsSummaryRow = { no: number; label: string; amount: number }
export type MonthlyPayrollReport = { rows: MonthlyPayrollRow[]; receipts_summary: ReceiptsSummaryRow[] }

export function mergeReceiptsSummaries(summaries: ReceiptsSummaryRow[][]): ReceiptsSummaryRow[] {
  const merged = new Map<number, ReceiptsSummaryRow>()
  summaries.flat().forEach(item => {
    const current = merged.get(item.no)
    merged.set(item.no, current ? { ...current, amount: Math.round((current.amount + item.amount) * 100) / 100 } : { ...item })
  })
  return [...merged.values()].sort((left, right) => left.no - right.no)
}

export async function getMonthlyPayrollReport(year: number, month: number, departmentId?: number, organizationId?: number): Promise<MonthlyPayrollReport> {
  const query = new URLSearchParams({ year: String(year), month: String(month) })
  if (departmentId) query.set('department_id', String(departmentId))
  if (organizationId) query.set('organization_id', String(organizationId))
  const response = await fetch(`${API_URL}/reports/monthly-payroll?${query.toString()}`, { headers: authorizationHeaders(), cache: 'no-store' })
  if (!response.ok) {
    const body = await response.json().catch(() => null)
    throw new Error(typeof body?.detail === 'string' ? body.detail : body?.detail?.message ?? 'ไม่สามารถโหลดรายงานประจำเดือนได้')
  }
  const body = await response.json()
  return { rows: body.data.rows as MonthlyPayrollRow[], receipts_summary: (body.data.receipts_summary ?? []) as ReceiptsSummaryRow[] }
}
