-- Reporting (SPEC 9.2): per hour, how many minutes had a sample (n), and the lowest and highest
-- percent of each meter. Columns are only added; the one UPDATE refills existing hourly rows from
-- the minute rows that still exist. Nothing is deleted. wrangler records this file in
-- d1_migrations, so it runs once per database.
ALTER TABLE hourly ADD COLUMN n INTEGER NOT NULL DEFAULT 0;
ALTER TABLE hourly ADD COLUMN cpu_min REAL;
ALTER TABLE hourly ADD COLUMN cpu_max REAL;
ALTER TABLE hourly ADD COLUMN mem_min REAL;
ALTER TABLE hourly ADD COLUMN mem_max REAL;
ALTER TABLE hourly ADD COLUMN disk_min REAL;
ALTER TABLE hourly ADD COLUMN disk_max REAL;

-- A row whose minute rows are gone keeps n = 0 and nulls.
UPDATE hourly
SET n = m.n,
    cpu_min = m.cpu_min, cpu_max = m.cpu_max,
    mem_min = m.mem_min, mem_max = m.mem_max,
    disk_min = m.disk_min, disk_max = m.disk_max
FROM (
  SELECT machine_id, (ts / 3600) * 3600 AS h, COUNT(*) AS n,
         MIN(cpu_pct) AS cpu_min, MAX(cpu_pct) AS cpu_max,
         MIN(100.0 * mem_used / mem_total) AS mem_min, MAX(100.0 * mem_used / mem_total) AS mem_max,
         MIN(100.0 * disk_used / disk_total) AS disk_min, MAX(100.0 * disk_used / disk_total) AS disk_max
  FROM samples
  GROUP BY machine_id, (ts / 3600) * 3600
) AS m
WHERE m.machine_id = hourly.machine_id AND m.h = hourly.ts;
