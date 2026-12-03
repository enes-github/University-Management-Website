-- University Management Portal schema (Microsoft SQL Server).
-- Re-running this file drops and recreates every table.

DROP TABLE IF EXISTS dbo.InstructorBranches;
DROP TABLE IF EXISTS dbo.Rooms;
DROP TABLE IF EXISTS dbo.SchedulingSettings;
DROP TABLE IF EXISTS dbo.FacultyRegistration;
DROP TABLE IF EXISTS dbo.UniversityElectives;
DROP TABLE IF EXISTS dbo.ProgramElectiveSlots;
DROP TABLE IF EXISTS dbo.ProgramRequirements;
DROP TABLE IF EXISTS dbo.ProgramCourses;
DROP TABLE IF EXISTS dbo.AssessmentScores;
DROP TABLE IF EXISTS dbo.Assessments;
DROP TABLE IF EXISTS dbo.Announcements;
DROP TABLE IF EXISTS dbo.Attendance;
DROP TABLE IF EXISTS dbo.Enrollments;
DROP TABLE IF EXISTS dbo.SectionMeetings;
DROP TABLE IF EXISTS dbo.Sections;
DROP TABLE IF EXISTS dbo.CoursePrerequisites;
DROP TABLE IF EXISTS dbo.Courses;
DROP TABLE IF EXISTS dbo.Terms;
DROP TABLE IF EXISTS dbo.Students;
DROP TABLE IF EXISTS dbo.UserRoles;
DROP TABLE IF EXISTS dbo.OfficeHours;
DROP TABLE IF EXISTS dbo.Users;
DROP TABLE IF EXISTS dbo.Departments;
DROP TABLE IF EXISTS dbo.Faculties;
GO

-- Faculties and schools, e.g. Faculty of Engineering.
CREATE TABLE dbo.Faculties (
    FacultyId INT IDENTITY PRIMARY KEY,
    Code      NVARCHAR(10)  NOT NULL UNIQUE,
    Name      NVARCHAR(150) NOT NULL
);

CREATE TABLE dbo.Departments (
    DepartmentId INT IDENTITY PRIMARY KEY,
    FacultyId    INT NULL REFERENCES dbo.Faculties (FacultyId),
    Code         NVARCHAR(10)  NOT NULL UNIQUE,
    Name         NVARCHAR(150) NOT NULL
);

CREATE TABLE dbo.Users (
    UserId       INT IDENTITY PRIMARY KEY,
    Email        NVARCHAR(255) NOT NULL UNIQUE,
    PasswordHash NVARCHAR(100) NOT NULL,
    Title        NVARCHAR(40)  NULL, -- academic title, e.g. Asst. Prof. Dr.
    FirstName    NVARCHAR(50)  NOT NULL,
    LastName     NVARCHAR(50)  NOT NULL,
    -- Base role: a student, academic staff (who can all teach) or an IT admin. Academic duties are in UserRoles.
    Role         NVARCHAR(20)  NOT NULL CHECK (Role IN ('student', 'faculty', 'admin')),
    DepartmentId INT NULL REFERENCES dbo.Departments (DepartmentId), -- a student's program
    FacultyId    INT NULL REFERENCES dbo.Faculties (FacultyId),
    IsActive     BIT NOT NULL DEFAULT 1,
    IsDemo       BIT NOT NULL DEFAULT 0, -- created by db:reset for trying the portal; listed on the login page
    CreatedAt    DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME()
);

-- Duties academic staff hold on top of teaching, in any combination (e.g. advisor and coordinator).
CREATE TABLE dbo.UserRoles (
    UserId INT NOT NULL REFERENCES dbo.Users (UserId),
    Role   NVARCHAR(20) NOT NULL CHECK (Role IN ('advisor', 'coordinator', 'dean')),
    PRIMARY KEY (UserId, Role)
);

-- Weekly office hours academic staff set for themselves. They may not overlap their own classes.
CREATE TABLE dbo.OfficeHours (
    OfficeHourId INT IDENTITY PRIMARY KEY,
    UserId       INT NOT NULL REFERENCES dbo.Users (UserId),
    DayOfWeek    TINYINT NOT NULL CHECK (DayOfWeek BETWEEN 1 AND 7),
    StartTime    TIME(0) NOT NULL,
    EndTime      TIME(0) NOT NULL,
    Location     NVARCHAR(60) NULL, -- e.g. an office number, or "Online (Teams)"
    CHECK (EndTime > StartTime)
);

-- Rooms a faculty schedules its classes in, used by recommendations and to check seats.
-- Sections keep the room's code as text, so other faculties can still type a room that isn't listed.
CREATE TABLE dbo.Rooms (
    RoomId    INT IDENTITY PRIMARY KEY,
    Code      NVARCHAR(20) NOT NULL UNIQUE,
    FacultyId INT NOT NULL REFERENCES dbo.Faculties (FacultyId),
    Kind      NVARCHAR(10) NOT NULL DEFAULT 'classroom' CHECK (Kind IN ('classroom', 'lab')),
    Seats     SMALLINT NOT NULL CHECK (Seats BETWEEN 1 AND 1000),
    IsActive  BIT NOT NULL DEFAULT 1
);

-- A faculty's rules for recommendations. A faculty without a row uses the defaults in lib/scheduling.js.
CREATE TABLE dbo.SchedulingSettings (
    FacultyId         INT PRIMARY KEY REFERENCES dbo.Faculties (FacultyId),
    MaxHours          TINYINT NOT NULL,
    AssistantMaxHours TINYINT NOT NULL,
    DeanMaxHours      TINYINT NOT NULL,
    DayStart          CHAR(5) NOT NULL,
    DayEnd            CHAR(5) NOT NULL,
    ClassMinutes      SMALLINT NOT NULL,
    BreakMinutes      SMALLINT NOT NULL,
    EveningFrom       CHAR(5) NOT NULL
);

-- The departments a lecturer can teach for, besides their own (Users.DepartmentId).
CREATE TABLE dbo.InstructorBranches (
    UserId       INT NOT NULL REFERENCES dbo.Users (UserId),
    DepartmentId INT NOT NULL REFERENCES dbo.Departments (DepartmentId),
    -- listed: on FIU's staff pages; guess: a placeholder to confirm; coordinator: set in the portal.
    Source       NVARCHAR(12) NOT NULL DEFAULT 'guess' CHECK (Source IN ('listed', 'guess', 'coordinator')),
    PRIMARY KEY (UserId, DepartmentId)
);

-- Extra data for users whose role is 'student'.
CREATE TABLE dbo.Students (
    UserId         INT PRIMARY KEY REFERENCES dbo.Users (UserId),
    StudentNumber  NVARCHAR(20) NOT NULL UNIQUE,
    AdvisorId      INT NULL REFERENCES dbo.Users (UserId),
    EnrollmentYear SMALLINT NOT NULL
);

CREATE TABLE dbo.Terms (
    TermId           INT IDENTITY PRIMARY KEY,
    Name             NVARCHAR(30) NOT NULL UNIQUE,
    StartDate        DATE NOT NULL,
    EndDate          DATE NOT NULL,
    IsCurrent        BIT NOT NULL DEFAULT 0,
    RegistrationOpen BIT NOT NULL DEFAULT 0
);
-- Only one term can be the current one.
CREATE UNIQUE INDEX UX_Terms_Current ON dbo.Terms (IsCurrent) WHERE IsCurrent = 1;

CREATE TABLE dbo.Courses (
    CourseId     INT IDENTITY PRIMARY KEY,
    DepartmentId INT NOT NULL REFERENCES dbo.Departments (DepartmentId),
    Code         NVARCHAR(10)  NOT NULL UNIQUE,
    Title        NVARCHAR(150) NOT NULL,
    Credits      TINYINT NOT NULL CHECK (Credits BETWEEN 1 AND 30),
    Ects         TINYINT NOT NULL CHECK (Ects BETWEEN 1 AND 30),
    -- lecture-only, lab-only, or hybrid (lecture and lab hours). Lectures require 70% attendance and
    -- labs 80%, counted separately (see MIN_ATTENDANCE in academics.js).
    Kind         NVARCHAR(10) NOT NULL DEFAULT 'lecture' CHECK (Kind IN ('lecture', 'lab', 'hybrid')),
    Description  NVARCHAR(1000) NULL
);

CREATE TABLE dbo.CoursePrerequisites (
    CourseId       INT NOT NULL REFERENCES dbo.Courses (CourseId),
    PrerequisiteId INT NOT NULL REFERENCES dbo.Courses (CourseId),
    PRIMARY KEY (CourseId, PrerequisiteId),
    CHECK (CourseId <> PrerequisiteId)
);

-- A course offered in a specific term, taught by one instructor.
CREATE TABLE dbo.Sections (
    SectionId     INT IDENTITY PRIMARY KEY,
    CourseId      INT NOT NULL REFERENCES dbo.Courses (CourseId),
    TermId        INT NOT NULL REFERENCES dbo.Terms (TermId),
    SectionNumber TINYINT NOT NULL,
    InstructorId  INT NULL REFERENCES dbo.Users (UserId),
    Capacity      SMALLINT NOT NULL CHECK (Capacity > 0),
    Room          NVARCHAR(20) NULL,
    -- The faculty the section is held for, whose coordinators and dean manage it, e.g. Architecture's
    -- MATH125 sections although the course belongs to Engineering. NULL: university-wide, managed by admins.
    FacultyId     INT NULL REFERENCES dbo.Faculties (FacultyId),
    UNIQUE (CourseId, TermId, SectionNumber)
);

-- Weekly class times. DayOfWeek: 1 = Monday ... 7 = Sunday.
CREATE TABLE dbo.SectionMeetings (
    MeetingId INT IDENTITY PRIMARY KEY,
    SectionId INT NOT NULL REFERENCES dbo.Sections (SectionId) ON DELETE CASCADE,
    DayOfWeek TINYINT NOT NULL CHECK (DayOfWeek BETWEEN 1 AND 7),
    StartTime TIME(0) NOT NULL,
    EndTime   TIME(0) NOT NULL,
    -- Set by the coordinator; must fit the course kind (see meetingTypeProblem in academics.js).
    Type      NVARCHAR(10) NOT NULL DEFAULT 'lecture' CHECK (Type IN ('lecture', 'lab')),
    -- Where this meeting is held, e.g. the lab for a lab session. NULL: the section's room.
    Room      NVARCHAR(20) NULL,
    CHECK (EndTime > StartTime)
);

-- A student's registration in a section. New registrations wait for advisor approval.
CREATE TABLE dbo.Enrollments (
    EnrollmentId INT IDENTITY PRIMARY KEY,
    StudentId    INT NOT NULL REFERENCES dbo.Students (UserId),
    SectionId    INT NOT NULL REFERENCES dbo.Sections (SectionId),
    Status       NVARCHAR(10) NOT NULL DEFAULT 'pending'
        CHECK (Status IN ('pending', 'approved', 'rejected', 'dropped')),
    -- Published final grade. NG counts as 0 in GPA; S, U, I and W are not counted.
    LetterGrade  VARCHAR(2) NULL
        CHECK (LetterGrade IN ('A', 'A-', 'B+', 'B', 'B-', 'C+', 'C', 'C-', 'D+', 'D', 'D-', 'F',
                               'NG', 'S', 'U', 'I', 'W')),
    FinalScore   DECIMAL(5, 2) NULL, -- weighted 0-100 total when the grade was published
    RequestedAt  DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    DecidedAt    DATETIME2 NULL,
    DecidedBy    INT NULL REFERENCES dbo.Users (UserId),
    UNIQUE (StudentId, SectionId)
);

CREATE TABLE dbo.Attendance (
    SectionId   INT  NOT NULL REFERENCES dbo.Sections (SectionId),
    StudentId   INT  NOT NULL REFERENCES dbo.Students (UserId),
    SessionDate DATE NOT NULL,
    -- Lecture and lab sessions are counted separately (see MIN_ATTENDANCE in academics.js).
    Type        NVARCHAR(10) NOT NULL DEFAULT 'lecture' CHECK (Type IN ('lecture', 'lab')),
    Status      NVARCHAR(10) NOT NULL CHECK (Status IN ('present', 'absent', 'excused')),
    PRIMARY KEY (SectionId, StudentId, SessionDate, Type)
);

-- SectionId NULL means a university-wide announcement.
CREATE TABLE dbo.Announcements (
    AnnouncementId INT IDENTITY PRIMARY KEY,
    SectionId      INT NULL REFERENCES dbo.Sections (SectionId),
    AuthorId       INT NOT NULL REFERENCES dbo.Users (UserId),
    Title          NVARCHAR(150) NOT NULL,
    Body           NVARCHAR(MAX) NOT NULL,
    CreatedAt      DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    EditedAt       DATETIME2 NULL
);

-- Graded parts of a section, e.g. Quiz 1 (5%), Midterm (35%), Final (50%).
CREATE TABLE dbo.Assessments (
    AssessmentId INT IDENTITY PRIMARY KEY,
    SectionId    INT NOT NULL REFERENCES dbo.Sections (SectionId) ON DELETE CASCADE,
    Name         NVARCHAR(50) NOT NULL,
    Weight       DECIMAL(5, 2) NOT NULL CHECK (Weight > 0 AND Weight <= 100),
    SortOrder    INT NOT NULL DEFAULT 0,
    UNIQUE (SectionId, Name)
);

-- 0-100 score of one student in one assessment.
CREATE TABLE dbo.AssessmentScores (
    AssessmentId INT NOT NULL REFERENCES dbo.Assessments (AssessmentId) ON DELETE CASCADE,
    StudentId    INT NOT NULL REFERENCES dbo.Students (UserId),
    Score        DECIMAL(5, 2) NOT NULL CHECK (Score BETWEEN 0 AND 100),
    PRIMARY KEY (AssessmentId, StudentId)
);

-- A program's curriculum: which courses it contains, in which semester, and as what.
-- UC = University Core, FC = Faculty Core, AC = Area Core, AE = Area Elective, FE = Faculty Elective.
-- Any course outside a student's curriculum counts as a University Elective (UE) for them.
CREATE TABLE dbo.ProgramCourses (
    DepartmentId INT NOT NULL REFERENCES dbo.Departments (DepartmentId),
    CourseId     INT NOT NULL REFERENCES dbo.Courses (CourseId),
    Semester     TINYINT NULL CHECK (Semester BETWEEN 1 AND 12), -- NULL for electives
    Category     CHAR(2) NOT NULL CHECK (Category IN ('UC', 'FC', 'AC', 'AE', 'FE')),
    PRIMARY KEY (DepartmentId, CourseId)
);

-- Elective slots in each semester of a program's curriculum, e.g. "semester 5: one faculty elective".
-- Together with the program's courses for that semester they make up its normal course load.
CREATE TABLE dbo.ProgramElectiveSlots (
    DepartmentId INT NOT NULL REFERENCES dbo.Departments (DepartmentId),
    Semester     TINYINT NOT NULL CHECK (Semester BETWEEN 1 AND 12),
    Category     CHAR(2) NOT NULL CHECK (Category IN ('AE', 'FE', 'UE')),
    Slots        TINYINT NOT NULL,
    PRIMARY KEY (DepartmentId, Semester, Category)
);

-- Each faculty's dean opens and closes course registration for their own faculty. A faculty without
-- a row follows the term's RegistrationOpen.
CREATE TABLE dbo.FacultyRegistration (
    TermId    INT NOT NULL REFERENCES dbo.Terms (TermId),
    FacultyId INT NOT NULL REFERENCES dbo.Faculties (FacultyId),
    IsOpen    BIT NOT NULL,
    ChangedBy INT NULL REFERENCES dbo.Users (UserId),
    ChangedAt DATETIME2 NOT NULL DEFAULT SYSUTCDATETIME(),
    PRIMARY KEY (TermId, FacultyId)
);

-- Courses any student may take as a University Elective (UE). Courses outside a student's curriculum
-- count, and can be registered for, only if they are on this list.
CREATE TABLE dbo.UniversityElectives (
    CourseId INT NOT NULL PRIMARY KEY REFERENCES dbo.Courses (CourseId)
);

-- How many elective courses of each kind a program requires to graduate.
CREATE TABLE dbo.ProgramRequirements (
    DepartmentId INT NOT NULL REFERENCES dbo.Departments (DepartmentId),
    Category     CHAR(2) NOT NULL CHECK (Category IN ('AE', 'FE', 'UE')),
    Required     TINYINT NOT NULL,
    PRIMARY KEY (DepartmentId, Category)
);
GO

-- Audit log: every change made through the portal, every sign-in attempt and every refused request.
-- Unlike the other tables it is kept when this file runs again (db:reset), so the history survives;
-- it has no foreign keys and copies the user's name, since accounts can be recreated with new ids.
IF OBJECT_ID('dbo.AuditLog') IS NULL
CREATE TABLE dbo.AuditLog (
    AuditId    BIGINT IDENTITY PRIMARY KEY,
    At         DATETIME2(3) NOT NULL DEFAULT SYSUTCDATETIME(),
    UserId     INT NULL,            -- who did it; NULL for a failed sign-in or the system
    UserName   NVARCHAR(120) NULL,  -- their name at the time
    UserRoles  NVARCHAR(80) NULL,   -- e.g. 'faculty,advisor'
    Category   NVARCHAR(20) NOT NULL, -- e.g. 'sections', 'grades', 'auth' (see server/src/lib/audit.js)
    Action     NVARCHAR(60) NOT NULL, -- short label, e.g. 'Moved students'
    Summary    NVARCHAR(1000) NOT NULL, -- the whole story in one sentence
    Outcome    VARCHAR(10) NOT NULL CHECK (Outcome IN ('success', 'failed', 'denied', 'error')),
    Error      NVARCHAR(500) NULL,  -- the message the user saw when it did not work
    EntityType NVARCHAR(20) NULL,   -- the record it was about, e.g. 'section' 42
    EntityId   INT NULL,
    Method     VARCHAR(7) NULL,
    Path       NVARCHAR(300) NULL,
    Status     SMALLINT NULL,
    DurationMs INT NULL,
    Ip         VARCHAR(64) NULL,
    UserAgent  NVARCHAR(300) NULL,
    Details    NVARCHAR(MAX) NULL   -- JSON: the request (passwords removed), changes, the response id
);
GO
IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_AuditLog_At')
BEGIN
    CREATE INDEX IX_AuditLog_At ON dbo.AuditLog (At DESC);
    CREATE INDEX IX_AuditLog_User ON dbo.AuditLog (UserId, At DESC);
    CREATE INDEX IX_AuditLog_Entity ON dbo.AuditLog (EntityType, EntityId, At DESC);
END
GO
