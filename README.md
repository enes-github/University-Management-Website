# University Student and Course Management Portal

Final project — Computer Engineering, Final International University (Fall 2026–2027).

A web portal where students register for courses and follow their schedule, attendance and grades; faculty manage their sections; advisors approve registrations; and administrators manage accounts.

**Stack:** React (Vite) · Node.js + Express · Microsoft SQL Server

## Features

Roles add up on the academic side. Every account is a **student**, **academic staff** or an **IT admin**; every academic staff member is a lecturer who can teach sections, and can also be any mix of **advisor**, **coordinator** and **dean** (e.g. a lecturer who advises students and coordinates sections). They get every page and permission of each of their roles, and the dashboard shows a summary for each. The admin sets duties with tick boxes when creating or editing a user; duties are stored in `dbo.UserRoles` and checked on every request, so a change applies straight away.

| Role | What they can do |
| --- | --- |
| Student | Course pages with announcements, attendance history and grade; register/drop with a live timetable preview and prerequisite/clash hints; clickable weekly timetable; grades with term and cumulative GPA; attendance rates |
| Faculty | Gradebook per section: graded parts (Quiz 1, Midterm, Final…) with % weights, 0–100 scores, live weighted totals and letter grades, publishing of final grades with special grades (NG, S, U, I, W); course announcements; attendance week by week for the section's scheduled classes; capacity; create courses with credits, ECTS and prerequisites |
| Advisor | One expandable list of advisees (pending ones first): profile, a Courses / Schedule switch to add or remove courses, and semester-wide approval |
| Coordinator | Assign students to their faculty's advisors (Advisors page); create, edit and delete sections; assign instructors and rooms; set weekly class times with live instructor/room clash checks; open a section's students (program, semester, CGPA, advisor, this term's courses) and move the chosen ones to another section of the course; see terms and registration status (read-only) |
| Dean | Overview of their own faculty; everything the coordinator does for its sections (including moving students); adding courses and university electives for it, creating and editing terms (name and dates) and choosing the current one, opening and closing registration for their faculty, university-wide announcements |
| IT Admin | An Audit Log of every change, sign-in and refused request, with search, filters and CSV export; a System Health panel on the dashboard (online users, requests per minute, response times, server errors, database latency, network traffic, memory, CPU, and warnings and faults); create and edit users (name, title, email, department, password; a student's number, entry year and advisor), activate/deactivate accounts, plus everything the coordinator and dean can see |

Registration rules are enforced on the server: prerequisites must be passed (DD or better), sections cannot exceed capacity, timetable clashes are refused, and a course can only be taken once per term. Sections cannot double-book an instructor or a room.

### Grading

Final scores are rounded to a whole number, then mapped to a letter:

| A | A- | B+ | B | B- | C+ | C | C- | D+ | D | D- | F |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 90–100 | 85–89 | 80–84 | 75–79 | 70–74 | 65–69 | 60–64 | 57–59 | 54–56 | 50–53 | 45–49 | 0–44 |
| 4.00 | 3.70 | 3.30 | 3.00 | 2.70 | 2.30 | 2.00 | 1.70 | 1.30 | 1.00 | 0.70 | 0.00 |

NG counts as 0.00; S, U, I and W do not affect GPA. D- and F are failing (prerequisites need D or better). GPA is weighted by local credits; ECTS earned are tracked alongside. Only the latest attempt of a repeated course counts. The scale lives in `server/src/lib/academics.js` and `client/src/grading.js`.

The interface uses toast notifications, confirmation dialogs, sortable and filterable tables, skeleton loaders, "New" markers for unread announcements with a sidebar counter, and a mobile menu.

### System Health (admin dashboard)

The API keeps its own measurements in memory (`server/src/lib/monitor.js`), and the admin's dashboard refreshes them every 10 seconds:

- **Online users:** anyone who made a request in the last 5 minutes, by role.
- **Traffic:** requests per minute, average and 95th-percentile response time, server error rate, data sent and received, the slowest endpoints, and charts for the last 30 minutes.
- **Health:** database latency and connections (checked every 30 seconds even when no one is looking), API memory and CPU, event-loop delay, and the server computer's free memory.
- **Warnings and faults:** shown at the top of the panel when a limit in `THRESHOLDS` is crossed (database down or slow, server error rate of 5% or more, slow responses, low memory, high CPU), plus a log of server errors, slow requests and database outages.

Restarting the API starts the numbers again.

### Audit Log (admin)

Every change made through the portal is stored for good in `dbo.AuditLog`: who did it (with their roles at the time), what they did in plain words, which record it was about, whether it worked (and the message they saw if not), the request's IP address, browser and response time, and the data sent (passwords and tokens removed). Sign-ins, failed sign-ins, sign-outs and refused requests (no permission) are recorded too. Opening pages is not, so the log stays readable.

Summaries name the records and show what changed, for example *"Edited ARCH121-1 (Fall 2026): instructor Deniz Aksoy → Emre Zengin; capacity 40 → 45"* or *"Moved 3 students from CMPE215-1 to CMPE215-2: …"*. The descriptions live in `ROUTES` in `server/src/lib/audit.js`. A new endpoint without one is still recorded, with its method and path.

The **Audit Log** page has:
- the last 24 hours at a glance, and a warning when one email has 3 or more failed sign-ins;
- search (summaries, people, emails, IPs, the data sent) and filters for time range, category, outcome, role and person;
- a details panel on each entry, with links to *all activity by this person* and *the history of this record*;
- a CSV export of up to 5,000 entries.

`npm run db:reset` keeps the audit log, and adds an entry saying the database was reset.

## Project structure

```
client/              React front end (Vite)
  src/pages/         One folder per role
  src/routes.jsx     Pages and which roles can open them
server/              Express REST API
  src/routes/        auth, common, student, faculty, advisor, admin, dean
  src/lib/           Auth helpers and GPA rules
  db/schema.sql      Database tables
  db/reset.js        Recreates tables (except the audit log) and loads demo data
```

## Setup

Requirements: Node.js 22+, SQL Server (Express is fine) with TCP enabled on port 1433 and SQL Server authentication ("mixed mode") turned on.

1. Install packages:
   ```
   npm install
   ```
2. Copy `server/.env.example` to `server/.env` and choose a database password and a long random `JWT_SECRET`.
3. Create the database and login (one time), using the same password:
   ```
   sqlcmd -S .\SQLEXPRESS -E -i server/db/create-database.sql -v AppPassword="your-password"
   ```
4. Create tables and demo data (also use this any time to start fresh):
   ```
   npm run db:reset
   ```
5. Start the API and the website together:
   ```
   npm run dev
   ```
   Open http://localhost:5173.

## Importing real university data

Put your faculties, departments, academic staff and courses in the CSV files in `server/db/import/` (edit them in Excel and save as **CSV UTF-8**), then run:

```
npm run db:import
```

The same files are loaded automatically after every `npm run db:reset`. Records are matched by code or email, so re-running updates them instead of duplicating. If a row has a problem, nothing is saved and the error names the file and line.

| File | Columns |
| --- | --- |
| `faculties.csv` | `code,name` — e.g. `ENGR,Faculty of Engineering` |
| `departments.csv` | `code,name,faculty_code` — e.g. `CMPE,Computer Engineering,ENGR` |
| `staff.csv` | `title,first_name,last_name,email,role,department_code,faculty_code` — role is `faculty` (a lecturer), `admin`, or any of `advisor`, `coordinator` and `dean` separated by `;` (e.g. `advisor;coordinator`), which are added on top of teaching |
| `courses.csv` | `code,title,credits,ects,type,department_code,prerequisites,description` — type is `lecture`, `lab` or `hybrid` (lecture and lab hours); separate several prerequisites with `;` |
| `curriculum.csv` | `program_code,course_code,semester,category` — category is `UC` (university core), `FC` (faculty core), `AC` (area core), `AE` (area elective) or `FE` (faculty elective); leave semester empty for electives |
| `requirements.csv` | `program_code,category,required` — how many `AE`, `FE` and `UE` (university elective) courses a program requires |
| `electives.csv` | `program_code,semester,category,slots` — elective slots in each semester, e.g. `CMPE,5,FE,1`; with the semester's courses they make up the normal course load |
| `university_electives.csv` | `course_code` — the courses any student may take as a university elective (UE); replaces the current list |

Any course outside a student's curriculum counts as a university elective for that student. The included files contain the faculties, programs and academic staff published on final.edu.tr and the 2026–2027 curricula of the five engineering programs.

Imported staff can sign in with `Password123!` (set `IMPORT_DEFAULT_PASSWORD` in `server/.env` to change it). Wrap values that contain commas in double quotes.

## Advisors

Coordinators, deans and the admin have an **Advisors** page: the advisors of their faculty (every advisor for the admin) with how many students each has. Opening an advisor shows their contact details, office hours and students. From there you can remove students from them, or pick students of the faculty (search, filter by department, "without an advisor only") and assign them, which also moves students from another advisor after a confirmation. Coordinators and deans only see and assign their own faculty's advisors and students. A warning at the top lists how many students have no advisor, since nobody can approve their registration. To add an advisor, the admin ticks the Advisor duty for a lecturer on the Users page.

## Office hours

Every academic staff member (lecturer, advisor, coordinator or dean) sets their own weekly office hours under **My Sections**: weekday, time and place (an office or "Online"). They appear as grey "Office hours" blocks in the same weekly timetable as their classes, even while being edited. Office hours can never overlap the person's own classes this term: the page warns while they edit and the server refuses to save. It works both ways, so a coordinator can't schedule a section, or give it a lecturer, at a time that lecturer holds office hours.

Students see their advisor (name, email, department and office hours) on the dashboard and on Course Registration, and each lecturer's office hours on the course page. The demo staff accounts get two office-hour slots each from `db:reset`; staff imported from `staff.csv` start with none and set their own.

## Attendance

Attendance is marked Present, Absent or Excused (excused counts as attended). Lecturers take it week by week: each week lists the section's classes from its timetable, and the server refuses any other day, days outside the term and classes that haven't happened yet. Lecture and lab sessions are counted separately: students need **70%** of lectures and **80%** of labs (a hybrid course has to meet both); students below the minimum are flagged for both the student and the instructor. The limits live in `MIN_ATTENDANCE` in `server/src/lib/academics.js`.

Students plan their term without server calls: courses are added to a draft (kept in the browser while they switch pages) and the whole plan goes to the advisor with **Send to advisor** (`PUT /api/student/registration`), which applies it in one transaction or not at all. The course list on Course Registration opens with a **Recommended for you** segment (above all courses, under the same search and filters): failed courses to retake first, then the current semester's courses, missed ones from earlier semesters and the semester's elective slots; "Add all recommended" fills the plan within all registration rules.

**University electives** are a list of their own (Course Catalog → University electives). A course outside a student's curriculum counts, and can be registered for, only if it is on that list, so a Law student can't take another faculty's core courses. FIU doesn't publish its list online, so the starter list in `university_electives.csv` is a selection of 35 general-interest courses from the faculties' elective pools; admins (and deans, for their own faculty's courses) add or remove courses from the catalog. Programs without a curriculum in the portal may still take any course.

Course load follows FIU's Öğretim, Sınav ve Başarı Yönetmeliği (article 10), for students and advisors alike, counting courses waiting for approval:

- **Normal load:** the number of credit courses, elective slots included, in the student's semester of their curriculum.
- **Extra courses:** after two completed semesters, a GPA (cumulative or last semester) of 2.50–2.99 allows one extra course and 3.00 or more allows two.
- **Academic probation** (CGPA below 2.00): at most two new courses (three in the Faculty of Law) within the normal load.

The rules live in `LOAD_RULES` in `server/src/lib/academics.js`.

**Which faculty manages a section:** the faculty it is held for, not the faculty that owns the course. MATH125 belongs to Engineering, but its sections are held for Architecture students, so Architecture's coordinator and dean manage them and Engineering's can't. A coordinator or dean can open sections of their own faculty's courses, university-wide courses and other faculties' courses that appear in their own programs' curricula. When choosing a lecturer they see their own faculty's staff plus the staff of the course's faculty (for service courses), and the section's current lecturer always stays in the list. Sections created by the admin go to the course's faculty unless another faculty is chosen; sections of university-wide courses with no faculty are managed by the admin.

**Moving students between sections** (Sections & Timetable → Students): coordinators, deans and the admin pick students by hand, for example to even out a full section and an almost empty one, and move them to another section of the same course in the same term. Nothing moves unless every chosen student fits: enough free seats, no clash with their other classes and no published final grade. Attendance moves with the student, and scores move to the graded part with the same name in the new section (scores for parts the new section doesn't have stay with the old one).

Each weekly meeting can also have its own room, so a lab can be held in a lab while the lectures stay in the section's room (an empty meeting room means the section's room). Room clashes are checked per meeting with the room it is actually held in, and timetables, course pages and lists show each meeting's room (e.g. "A102 · Lab LAB2"). The demo data puts lab sessions in a lab next to the section's room (e.g. `LAB-A102`) unless the room already is a lab.

The dean decides a course's type when creating it. The coordinator then marks each weekly meeting of a section as a lecture or a lab, and the portal refuses meetings that don't fit: no labs on a lecture-only course, no lectures on a lab-only course, and at least one of each on a hybrid course.

## Recommended scheduling

In **Sections & Timetable**, coordinators, deans and the admin press **Recommended** to open an overlay with these tabs. It recommends; nothing changes until someone applies it.

- **Recommendations:** gives existing sections a listed room and, if they have none, an instructor, keeping their days and times. Opens sections for courses this term's program semesters need, and gives lecturers without classes a second section of a widely shared course or an elective of their branch. A full timetable still gets optional improvements, which start unticked: a lecturer of the course's branch instead of one outside it, a section handed from a busy lecturer to a much lighter one, a section's lectures in one room, sections without students moved onto the school's class periods or out of late hours, and a second section where one is nearly full. Tick what you want and apply. If anything has changed in the meantime, nothing is applied.
- **Room & instructor weeks:** one room's or one lecturer's week.
- **Rooms:** a faculty's classrooms and labs with their seats, each with an **Edit** button. A new room code also follows to the sections held there. Engineering lists CR120, CR124, CR125 and CR126 plus six labs (`server/db/import/rooms.csv`). The 40 seats per room and the lab names are placeholders to correct.
- **Instructors:** each lecturer's branches. A lecturer's department is always one; `server/db/import/staff_branches.csv` adds the rest. `guess` rows are placeholders shown as *Unconfirmed*, to confirm or deny.
- **Settings:** a faculty's teaching day and class periods (by default 08:30 to 17:35, 45-minute classes with 5-minute breaks), late hours and weekly teaching limits.
- The section form's **Recommend** button lists the best time, room and instructor options for that section, ready to fill in.

**Rules** (`server/src/lib/scheduling.js`). Never: an instructor in two places or during their office hours, a room used twice, too few seats, a lab outside a lab room, a clash within one semester of a program, or a clash with the other courses of a section's registered students. Weekly hours come from each course's published lecture, tutorial and lab hours. Preferred: a lecturer of the course's branch with the lightest load, daytime hours, and an even week. Default load limits: 16 hours a week, 8 for research assistants, 6 for deans.

Saving any section also checks the room's seats, and treats `cr 120`, `CR-120` and `CR120` as the same room.

`npm run db:schedule -w server` loads the two files and applies the plan's required items (not the optional improvements) to the current term's Engineering timetable, keeping accounts, grades and attendance (`-- --dry` previews it). `db:reset` runs it too.

University courses (the `UNIC` department, e.g. TARH and TUOG) are run by the administrators. Coordinators and deans don't see or manage them, and they can't be a lecturer's branch; a room's week shows them only as "University course", so the room doesn't look free.

## Demo accounts

All demo accounts use the password `Password123!`.

| Role | Email |
| --- | --- |
| Student | student@final.edu.tr (also zeynep.arslan@, can.ozturk@) |
| Faculty | ayse.yilmaz@final.edu.tr, mehmet.demir@final.edu.tr |
| Advisor | advisor@final.edu.tr |
| Coordinator | mostafa.mobarhan@final.edu.tr |
| Dean | dean@final.edu.tr |
| IT Admin | admin@final.edu.tr |

Every other faculty also has `lecturer.<faculty>@`, `advisor.<faculty>@`, `coordinator.<faculty>@` and `dean.<faculty>@` accounts (e.g. `dean.law@final.edu.tr`). Deans (and the admin) create terms and choose the current one; terms are university-wide, so this affects every faculty. Course registration is opened and closed per faculty by its dean (Terms & Registration → Registration period); the admin can switch any faculty or all at once, and coordinators only see the terms and the status. While a faculty's registration is closed its students can't send or drop courses, but advisors still can. Deans and coordinators work within their own faculty: a dean adds courses to and sees the overview of their own faculty only; the admin covers every faculty.

Each faculty also has a demo student, `student.<faculty>@final.edu.tr` (e.g. `student.law@`), in the third semester of one of its programs; the login page lists them with their faculty's staff. Educational Sciences' demo student is Nazlı Çiftçigil (`student.edu@`), a second-year English Language Teaching student with every first-year course passed (GPA 3.58), taking German-I as her university elective and Cooperative Education as her faculty elective; both courses are added by hand because FIU's published curricula don't list them.

The curricula of 36 undergraduate and associate programs come from FIU's official curriculum PDFs. `db:reset` generates their sections for Fall 2025, Spring 2026 and Fall 2026 from the curricula (`server/db/programs.js`): clash-free weekly timetables, real lecturers from the faculty, and lab blocks for courses with lab hours. Engineering's timetable is written by hand in `reset.js`.

`db:reset` also creates about 170 fictional students (`server/db/bots.js`), the same ones every time: four per program outside Engineering and 32 in Engineering. Third-semester students have two graded terms (some with failed courses or on probation); everyone registers for Fall 2026 within all of the registration rules, and some are waiting for advisor approval. They are not shown on the login page; find them on the admin's Users page or under My Students. They use the same password.

## Planned next (phase 2)

- Password change and reset
- Email notifications for approvals and announcements
- Automated tests
