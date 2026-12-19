import os,sys
from dotenv import dotenv_values
c=dotenv_values('.env')
import psycopg
conn=psycopg.connect(host=c['POSTGRES_HOST'],port=c.get('POSTGRES_PORT','5432'),user=c['POSTGRES_USER'],password=c['POSTGRES_PASSWORD'],dbname=c['POSTGRES_DB'],sslmode='require',connect_timeout=10)
conn.read_only=True
cur=conn.cursor()
cur.execute("""SELECT t.code,t.name,t.category,t.is_active,t.id FROM public.pay_item_types t WHERE t.name ILIKE '%กรุงไทย%' ORDER BY t.id""")
for r in cur.fetchall(): print('TYPE',r)
cur.execute("""
SELECT d.name AS dept, p.id AS period, b.id AS batch, b.status, t.code, t.name, COUNT(*) AS n, SUM(l.amount) AS total
FROM public.payroll_item_lines l
JOIN public.pay_item_types t ON t.id=l.pay_item_type_id
JOIN public.payroll_items i ON i.id=l.payroll_item_id
JOIN public.payroll_department_batches b ON b.id=i.department_batch_id
JOIN public.payroll_periods p ON p.id=b.payroll_period_id
JOIN public.departments d ON d.id=b.department_id
WHERE t.name ILIKE '%กรุงไทย%' AND l.amount<>0
GROUP BY d.name,p.id,b.id,b.status,t.code,t.name ORDER BY p.id,d.name,t.code""")
for r in cur.fetchall(): print('LINE',r)
