-- One-time setup: creates the database and the login the API uses.
-- Run with Windows authentication, passing the same password as DB_PASSWORD in server/.env:
--   sqlcmd -S .\SQLEXPRESS -E -i server/db/create-database.sql -v AppPassword="your-password"

IF DB_ID('UniversityPortal') IS NULL
    CREATE DATABASE UniversityPortal;
GO

-- SQL Server Express turns this on by default: the database shuts down whenever nothing is connected.
ALTER DATABASE UniversityPortal SET AUTO_CLOSE OFF;
GO

IF SUSER_ID('ump_app') IS NULL
    CREATE LOGIN ump_app WITH PASSWORD = '$(AppPassword)', CHECK_POLICY = OFF;
GO

USE UniversityPortal;
GO

IF USER_ID('ump_app') IS NULL
BEGIN
    CREATE USER ump_app FOR LOGIN ump_app;
    ALTER ROLE db_owner ADD MEMBER ump_app;
END
GO
