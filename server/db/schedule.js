// Loads Engineering's rooms and lecturers' branches (server/db/import/rooms.csv and staff_branches.csv) and
// applies the required part of the recommended plan to the current term (optional improvements are left to the coordinator). Accounts, grades, attendance and existing
// sections' days and times are kept, so it is safe on a database in use; running it again only fills gaps.
//   npm run db:schedule             apply
//   npm run db:schedule -- --dry    show the plan without changing the timetable
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { closePool, query, withTransaction } from '../src/db.js';
import { applyPlanItem, buildPlan } from '../src/lib/scheduling.js';

const csv = async (name) => {
  const text = (await readFile(new URL(`./import/${name}`, import.meta.url), 'utf8')).replace(/^﻿/, '').trim();
  const [head, ...rows] = text.split(/\r?\n/).map((line) => line.split(','));
  return rows.map((r) => Object.fromEntries(head.map((h, i) => [h.trim(), r[i]?.trim()])));
};

/** Creates the tables on a database from before this feature (db:reset creates them from schema.sql). */
async function ensureTables() {
  await query(`IF OBJECT_ID('dbo.Rooms') IS NULL
    CREATE TABLE dbo.Rooms (
      RoomId INT IDENTITY PRIMARY KEY, Code NVARCHAR(20) NOT NULL UNIQUE,
      FacultyId INT NOT NULL REFERENCES dbo.Faculties (FacultyId),
      Kind NVARCHAR(10) NOT NULL DEFAULT 'classroom' CHECK (Kind IN ('classroom', 'lab')),
      Seats SMALLINT NOT NULL CHECK (Seats BETWEEN 1 AND 1000), IsActive BIT NOT NULL DEFAULT 1)`);
  await query(`IF OBJECT_ID('dbo.InstructorBranches') IS NULL
    CREATE TABLE dbo.InstructorBranches (
      UserId INT NOT NULL REFERENCES dbo.Users (UserId), DepartmentId INT NOT NULL REFERENCES dbo.Departments (DepartmentId),
      Source NVARCHAR(12) NOT NULL DEFAULT 'guess' CHECK (Source IN ('listed', 'guess', 'coordinator')),
      PRIMARY KEY (UserId, DepartmentId))`);
  await query(`IF OBJECT_ID('dbo.SchedulingSettings') IS NULL
    CREATE TABLE dbo.SchedulingSettings (
      FacultyId INT PRIMARY KEY REFERENCES dbo.Faculties (FacultyId), MaxHours TINYINT NOT NULL, AssistantMaxHours TINYINT NOT NULL,
      DeanMaxHours TINYINT NOT NULL, DayStart CHAR(5) NOT NULL, DayEnd CHAR(5) NOT NULL, ClassMinutes SMALLINT NOT NULL,
      BreakMinutes SMALLINT NOT NULL, EveningFrom CHAR(5) NOT NULL)`);
}

/** Adds what's missing from the files; anything a coordinator has changed in the portal stays. */
async function loadRoomsAndBranches() {
  for (const r of await csv('rooms.csv')) {
    await query(
      `IF NOT EXISTS (SELECT 1 FROM dbo.Rooms WHERE Code = @code)
       INSERT INTO dbo.Rooms (Code, FacultyId, Kind, Seats)
       SELECT @code, FacultyId, @kind, @seats FROM dbo.Faculties WHERE Code = @faculty`,
      { code: r.code, kind: r.kind, seats: Number(r.seats), faculty: r.faculty_code },
    );
  }
  for (const b of await csv('staff_branches.csv')) {
    await query(
      `IF NOT EXISTS (SELECT 1 FROM dbo.InstructorBranches x JOIN dbo.Users u ON u.UserId = x.UserId WHERE u.Email = @email)
       INSERT INTO dbo.InstructorBranches (UserId, DepartmentId, Source)
       SELECT u.UserId, d.DepartmentId, @source FROM dbo.Users u CROSS JOIN dbo.Departments d WHERE u.Email = @email AND d.Code = @branch`,
      { email: b.email, branch: b.branch, source: b.source },
    );
  }
}

export async function fillEngineering({ dry = false } = {}) {
  await ensureTables();
  await loadRoomsAndBranches();
  const [{ facultyId }] = await query("SELECT FacultyId AS facultyId FROM dbo.Faculties WHERE Code = 'ENGR'");
  const [{ termId }] = await query('SELECT TermId AS termId FROM dbo.Terms WHERE IsCurrent = 1');
  const plan = await buildPlan(termId, facultyId);
  const required = plan.items.filter((i) => !i.optional);
  if (!dry && required.length) {
    await withTransaction(async (tx) => {
      for (const item of required) await applyPlanItem(item, { termId, facultyId }, tx);
    });
    const created = required.filter((i) => i.action === 'create').length;
    await query(
      `INSERT INTO dbo.AuditLog (Category, Action, Summary, Outcome)
       VALUES ('sections', 'Filled Engineering timetable', @summary, 'success')`,
      { summary: `npm run db:schedule: ${created} sections created and ${required.length - created} given a room or instructor` },
    );
  }
  return plan;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const dry = process.argv.includes('--dry');
  try {
    const plan = await fillEngineering({ dry });
    for (const i of plan.items) {
      const times = i.meetings.map((m) => `${'MTWRF'[m.day - 1]}${m.startTime}-${m.endTime}${m.type === 'lab' ? 'L' : ''}@${m.room}`).join(' ');
      console.log(`${i.optional ? 'opt' : i.action === 'create' ? 'NEW' : 'upd'} ${i.code}-${i.sectionNumber} cap${i.capacity} ${i.instructor ?? 'NO INSTRUCTOR'} [${i.branchSource ?? '-'}] ${times}${i.optional ? ` :: ${i.reason}` : ''}`);
    }
    console.log('Could not place:', plan.unplaced);
    console.log(JSON.stringify({ before: plan.before, after: plan.after, roomHours: plan.roomHours }));
    console.log(dry ? 'Dry run: the timetable was not changed.' : 'Applied.');
  } catch (err) {
    console.error('Scheduling failed:', err.message);
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}
