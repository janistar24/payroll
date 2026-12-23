-- พนักงานจ้างตามภารกิจ: a separate employee type from general employees.
ALTER TYPE public.employee_type ADD VALUE IF NOT EXISTS 'MISSION_EMPLOYEE'
