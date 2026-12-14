USE [ForwardingUniFreight];
GO

-- Fresh installation for document extraction and bill workflow (Phases 1, 2 and 3).
-- Run the whole file in the restored application database before enabling DocAi.
-- Existing Operations, Customers, Ports, ContainerTypes and Users tables are prerequisites.
-- Creates final table definitions directly: no ALTER/rename migration sequence.
-- GUID IDs and the singular foreign-key name AIDocumentExtractionID are retained.
-- Audit dates use local server/application time.
--
-- Company identity: ProductCode FWD + TenantCode UNF produces ConsumerCode FWD-UNF.
-- Insert/update the two source columns; ConsumerCode is computed and read-only.
DECLARE @ProductCode varchar(20) = 'FWD';
DECLARE @TenantCode varchar(20) = 'UNF';

SET NOCOUNT ON;
SET XACT_ABORT ON;
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
SET ANSI_PADDING ON;
SET ANSI_WARNINGS ON;
SET ARITHABORT ON;
SET CONCAT_NULL_YIELDS_NULL ON;
SET NUMERIC_ROUNDABORT OFF;

IF ISNULL(CONVERT(int, SERVERPROPERTY('ProductMajorVersion')), 0) < 13
    THROW 51000, 'SQL Server 2016 (13.x) or later is required for the extraction and review JSON checks.', 1;
IF @@TRANCOUNT <> 0
    THROW 51000, 'Run this setup outside an existing transaction; it owns one transaction for all database changes.', 1;
IF OBJECT_ID(N'dbo.Operations', N'U') IS NULL OR OBJECT_ID(N'dbo.Customers', N'U') IS NULL
   OR OBJECT_ID(N'dbo.Ports', N'U') IS NULL OR OBJECT_ID(N'dbo.ContainerTypes', N'U') IS NULL
   OR OBJECT_ID(N'dbo.Users', N'U') IS NULL
    THROW 51000, 'Select the restored application database containing Operations, Customers, Ports, ContainerTypes and Users.', 1;
IF NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.Customers') AND name = N'ID' AND system_type_id = TYPE_ID(N'int'))
   OR NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.Ports') AND name = N'ID' AND system_type_id = TYPE_ID(N'int'))
   OR NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.ContainerTypes') AND name = N'ID' AND system_type_id = TYPE_ID(N'int'))
   OR NOT EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.Operations') AND name = N'ID' AND system_type_id = TYPE_ID(N'bigint'))
    THROW 51000, 'Expected Customers.ID, Ports.ID and ContainerTypes.ID as int, and Operations.ID as bigint. Review the target database schema.', 1;
-- An old singular table is intentionally rejected, never silently abandoned or renamed.
IF OBJECT_ID(N'dbo.AIDocumentExtraction', N'U') IS NOT NULL
    THROW 51000, 'The old singular extraction table exists. This file is for a fresh restored database, not a data migration.', 1;
IF OBJECT_ID(N'dbo.AIDocumentExtractions', N'U') IS NOT NULL OR OBJECT_ID(N'dbo.AIDocumentBills', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.CustomerAliases', N'U') IS NOT NULL OR OBJECT_ID(N'dbo.PortAliases', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.ContainerTypeAliases', N'U') IS NOT NULL
   OR OBJECT_ID(N'dbo.DocAiIdentity', N'U') IS NOT NULL OR TYPE_ID(N'dbo.AIDocumentBillRows') IS NOT NULL
    THROW 51000, 'Feature objects already exist. This is an initial-install script; no existing tables, types or records are replaced.', 1;
BEGIN TRY
    BEGIN TRANSACTION;

    -- 1. Product/company identity used by Phase 1. No API keys are stored here.
    CREATE TABLE dbo.DocAiIdentity
    (
        ProductCode varchar(20) NOT NULL,
        TenantCode varchar(20) NOT NULL,
        ConsumerCode AS (ProductCode + '-' + TenantCode) PERSISTED,
        CONSTRAINT PK_DocAiIdentity PRIMARY KEY (ProductCode),
        CONSTRAINT CK_DocAiIdentity_ProductCode CHECK (LEN(ProductCode) > 0),
        CONSTRAINT CK_DocAiIdentity_TenantCode CHECK (LEN(TenantCode) > 0)
    );
    IF NOT EXISTS (SELECT 1 FROM dbo.DocAiIdentity)
        INSERT dbo.DocAiIdentity (ProductCode, TenantCode) VALUES (@ProductCode, @TenantCode);

    -- 2. Phase 1 job, retry, result and retention data, plus document review context.
    CREATE TABLE dbo.AIDocumentExtractions
    (
        ID uniqueidentifier NOT NULL,
        RemoteJobId uniqueidentifier NULL,
        RemoteRunNo smallint NULL,
        RunReason varchar(20) NULL,
        ChangesJson nvarchar(max) NULL,
        SupersededByExtractionID uniqueidentifier NULL,
        ExtractionStatus varchar(12) NOT NULL CONSTRAINT DF_AIDocumentExtractions_ExtractionStatus DEFAULT ('Pending'),
        RequestedDocumentTypeCode varchar(20) NOT NULL,
        ResolvedDocumentTypeCode varchar(20) NULL,
        ResultType varchar(32) NULL,
        RequestedShippingLineCode varchar(20) NULL,
        Reprocess bit NOT NULL CONSTRAINT DF_AIDocumentExtractions_Reprocess DEFAULT (0),
        IsDemo bit NOT NULL CONSTRAINT DF_AIDocumentExtractions_IsDemo DEFAULT (0),
        EntityName varchar(50) NULL,
        EntityID bigint NULL,
        StoredFileName varchar(64) NOT NULL,
        OriginalFileName nvarchar(260) NOT NULL,
        FileSha256 binary(32) NOT NULL,
        PageCount smallint NULL,
        BillsStatus varchar(12) NULL,
        BillsExpectedCount int NULL,
        ResultJson nvarchar(max) NULL,
        ErrorCode varchar(50) NULL,
        ErrorMessage nvarchar(500) NULL,
        SubmitAttempts tinyint NOT NULL CONSTRAINT DF_AIDocumentExtractions_SubmitAttempts DEFAULT (0),
        NextSubmitAt datetime NULL,
        CreatedByUserID int NULL,
        CreatedAt datetime NOT NULL CONSTRAINT DF_AIDocumentExtractions_CreatedAt DEFAULT (GETDATE()),
        SubmittedAt datetime NULL,
        CompletedAt datetime NULL, -- Phase 1 completion; independent from bill completion.
        LastCheckedAt datetime NULL,
        ClaimToken uniqueidentifier NULL,
        StoredFileDeletedAt datetime NULL,
        ResultPurgedAt datetime NULL,
        RowVersion rowversion NOT NULL,
        ReviewOwnerUserID int NULL,
        ReviewContextJson nvarchar(max) NULL,
        CONSTRAINT PK_AIDocumentExtractions PRIMARY KEY (ID),
        CONSTRAINT CK_AIDocumentExtractions_ExtractionStatus CHECK (ExtractionStatus IN ('Pending', 'Submitted', 'Completed', 'Failed', 'Cancelled')),
        CONSTRAINT CK_AIDocumentExtractions_BillsStatus CHECK (BillsStatus IN ('Ready', 'Failed')),
        CONSTRAINT CK_AIDocumentExtractions_ReviewOwnerUserID CHECK (ReviewOwnerUserID > 0),
        CONSTRAINT CK_AIDocumentExtractions_ReviewContextJson CHECK (ISJSON(ReviewContextJson) = 1)
    );

    -- Non-unique: separate entities/modes can legitimately share a remote job/run.
    CREATE INDEX IX_AIDocumentExtractions_RemoteRun
        ON dbo.AIDocumentExtractions(RemoteJobId, RemoteRunNo, IsDemo)
        INCLUDE (EntityName, EntityID, SupersededByExtractionID, ExtractionStatus, CreatedAt)
        WHERE RemoteJobId IS NOT NULL AND RemoteRunNo IS NOT NULL;
    CREATE INDEX IX_AIDocumentExtractions_File
        ON dbo.AIDocumentExtractions(FileSha256, RequestedDocumentTypeCode, IsDemo, EntityID, CreatedAt DESC)
        INCLUDE (RequestedShippingLineCode, EntityName, ExtractionStatus, RemoteJobId, RemoteRunNo, SupersededByExtractionID, ResultPurgedAt);
    CREATE INDEX IX_AIDocumentExtractions_Due
        ON dbo.AIDocumentExtractions(IsDemo, ExtractionStatus, NextSubmitAt)
        INCLUDE (LastCheckedAt, SubmittedAt);
    CREATE INDEX IX_AIDocumentExtractions_Recent
        ON dbo.AIDocumentExtractions(IsDemo, CreatedAt DESC, ID DESC);
    CREATE INDEX IX_AIDocumentExtractions_Superseded
        ON dbo.AIDocumentExtractions(SupersededByExtractionID) INCLUDE (ExtractionStatus)
        WHERE SupersededByExtractionID IS NOT NULL;

    -- 3. Phase 1 extracted bills and their final Phase 2/3 workflow fields.
    -- ReviewStatus: 0 NotStarted, 1 InReview, 2 ReferencesConfirmed, 3 Completed.
    CREATE TABLE dbo.AIDocumentBills
    (
        ID uniqueidentifier NOT NULL CONSTRAINT DF_AIDocumentBills_ID DEFAULT (NEWID()),
        AIDocumentExtractionID uniqueidentifier NOT NULL,
        BillIndex int NOT NULL,
        BillJson nvarchar(max) NOT NULL,
        BillWithConfidenceJson nvarchar(max) NOT NULL,
        Version int NOT NULL CONSTRAINT DF_AIDocumentBills_Version DEFAULT (1),
        ReviewStatus int NOT NULL CONSTRAINT DF_AIDocumentBills_ReviewStatus DEFAULT (0),
        ReferenceResolutionsJson nvarchar(max) NULL,
        IssuesJson nvarchar(max) NULL,
        ReferencesConfirmedBy int NULL,
        ReferencesConfirmedAt datetime2(7) NULL,
        UpdatedBy int NULL,
        UpdatedAt datetime2(7) NULL,
        CompletedBy int NULL,
        CompletedAt datetime2(7) NULL,
        OperationID bigint NULL, -- Created child operation; API name: CreatedOperationID.
        CONSTRAINT PK_AIDocumentBills PRIMARY KEY (ID),
        CONSTRAINT UQ_AIDocumentBills_Extraction_BillIndex UNIQUE (AIDocumentExtractionID, BillIndex),
        CONSTRAINT FK_AIDocumentBills_AIDocumentExtractions FOREIGN KEY (AIDocumentExtractionID) REFERENCES dbo.AIDocumentExtractions(ID),
        CONSTRAINT FK_AIDocumentBills_Operations FOREIGN KEY (OperationID) REFERENCES dbo.Operations(ID),
        CONSTRAINT CK_AIDocumentBills_BillIndex CHECK (BillIndex >= 0),
        CONSTRAINT CK_AIDocumentBills_Version CHECK (Version >= 1),
        CONSTRAINT CK_AIDocumentBills_ReviewStatus CHECK (ReviewStatus IN (0,1,2,3)),
        CONSTRAINT CK_AIDocumentBills_ReviewData CHECK (
            (ReviewStatus = 0 AND ReferenceResolutionsJson IS NULL AND IssuesJson IS NULL AND UpdatedBy IS NULL AND UpdatedAt IS NULL)
            OR (ReviewStatus <> 0 AND ReferenceResolutionsJson IS NOT NULL AND IssuesJson IS NOT NULL
                AND UpdatedBy IS NOT NULL AND UpdatedBy > 0 AND UpdatedAt IS NOT NULL)),
        CONSTRAINT CK_AIDocumentBills_Json CHECK (
            ISJSON(BillJson) = 1 AND ISJSON(BillWithConfidenceJson) = 1
            AND (ReferenceResolutionsJson IS NULL OR ISJSON(ReferenceResolutionsJson) = 1)
            AND (IssuesJson IS NULL OR ISJSON(IssuesJson) = 1)),
        CONSTRAINT CK_AIDocumentBills_ReferencesConfirmed CHECK (
            (ReviewStatus IN (2,3) AND ReferencesConfirmedBy IS NOT NULL AND ReferencesConfirmedBy > 0 AND ReferencesConfirmedAt IS NOT NULL)
            OR (ReviewStatus IN (0,1) AND ReferencesConfirmedBy IS NULL AND ReferencesConfirmedAt IS NULL)),
        CONSTRAINT CK_AIDocumentBills_Completion CHECK (
            (ReviewStatus = 3 AND OperationID IS NOT NULL AND OperationID > 0
             AND CompletedBy IS NOT NULL AND CompletedBy > 0 AND CompletedAt IS NOT NULL)
            OR (ReviewStatus <> 3 AND OperationID IS NULL AND CompletedBy IS NULL AND CompletedAt IS NULL))
    );
    CREATE UNIQUE INDEX UX_AIDocumentBills_OperationID ON dbo.AIDocumentBills(OperationID) WHERE OperationID IS NOT NULL;

    -- AiDocumentsStore sends extracted bills through this table-valued parameter.
    CREATE TYPE dbo.AIDocumentBillRows AS TABLE
    (
        BillIndex int NOT NULL PRIMARY KEY,
        BillJson nvarchar(max) NOT NULL,
        BillWithConfidenceJson nvarchar(max) NOT NULL
    );

    -- 4. Customer aliases. Source bill ID is informational so aliases survive retention.
    CREATE TABLE dbo.CustomerAliases
    (
        ID bigint IDENTITY(1,1) NOT NULL,
        CustomerID int NOT NULL,
        Alias nvarchar(500) NOT NULL,
        NormalizedAlias nvarchar(500) NOT NULL,
        AliasHash binary(32) NOT NULL,
        IsActive bit NOT NULL CONSTRAINT DF_CustomerAliases_IsActive DEFAULT (1),
        CreatedBy int NOT NULL,
        CreatedAt datetime2(7) NOT NULL CONSTRAINT DF_CustomerAliases_CreatedAt DEFAULT (SYSDATETIME()),
        SourceAIDocumentBillID uniqueidentifier NULL,
        CONSTRAINT PK_CustomerAliases PRIMARY KEY (ID),
        CONSTRAINT FK_CustomerAliases_Customers FOREIGN KEY (CustomerID) REFERENCES dbo.Customers(ID),
        CONSTRAINT CK_CustomerAliases_Name CHECK (LEN(NormalizedAlias) > 0),
        CONSTRAINT CK_CustomerAliases_Hash CHECK (AliasHash = CONVERT(binary(32), HASHBYTES('SHA2_256', NormalizedAlias)))
    );
    CREATE UNIQUE INDEX UX_CustomerAliases_Customer_Hash ON dbo.CustomerAliases(CustomerID, AliasHash);
    CREATE INDEX IX_CustomerAliases_Hash_Active ON dbo.CustomerAliases(AliasHash, IsActive) INCLUDE (CustomerID, NormalizedAlias, Alias);

    -- 5. Port aliases use the same storage and audit conventions.
    CREATE TABLE dbo.PortAliases
    (
        ID bigint IDENTITY(1,1) NOT NULL,
        PortID int NOT NULL,
        Alias nvarchar(500) NOT NULL,
        NormalizedAlias nvarchar(500) NOT NULL,
        AliasHash binary(32) NOT NULL,
        IsActive bit NOT NULL CONSTRAINT DF_PortAliases_IsActive DEFAULT (1),
        CreatedBy int NOT NULL,
        CreatedAt datetime2(7) NOT NULL CONSTRAINT DF_PortAliases_CreatedAt DEFAULT (SYSDATETIME()),
        SourceAIDocumentBillID uniqueidentifier NULL,
        CONSTRAINT PK_PortAliases PRIMARY KEY (ID),
        CONSTRAINT FK_PortAliases_Ports FOREIGN KEY (PortID) REFERENCES dbo.Ports(ID)
    );
    CREATE UNIQUE INDEX UX_PortAliases_Port_Hash ON dbo.PortAliases(PortID, AliasHash);
    CREATE INDEX IX_PortAliases_Hash_Active ON dbo.PortAliases(AliasHash, IsActive) INCLUDE (PortID, NormalizedAlias, Alias);

    -- 6. Container-type aliases are learned at final reference confirmation, never while saving a step.
    CREATE TABLE dbo.ContainerTypeAliases
    (
        ID bigint IDENTITY(1,1) NOT NULL,
        ContainerTypeID int NOT NULL,
        Alias nvarchar(500) NOT NULL,
        NormalizedAlias nvarchar(500) NOT NULL,
        AliasHash binary(32) NOT NULL,
        IsActive bit NOT NULL CONSTRAINT DF_ContainerTypeAliases_IsActive DEFAULT (1),
        CreatedBy int NOT NULL,
        CreatedAt datetime2(7) NOT NULL CONSTRAINT DF_ContainerTypeAliases_CreatedAt DEFAULT (SYSDATETIME()),
        SourceAIDocumentBillID uniqueidentifier NULL,
        CONSTRAINT PK_ContainerTypeAliases PRIMARY KEY (ID),
        CONSTRAINT FK_ContainerTypeAliases_ContainerTypes FOREIGN KEY (ContainerTypeID) REFERENCES dbo.ContainerTypes(ID),
        CONSTRAINT CK_ContainerTypeAliases_Name CHECK (LEN(NormalizedAlias) > 0),
        CONSTRAINT CK_ContainerTypeAliases_Hash CHECK (AliasHash = CONVERT(binary(32), HASHBYTES('SHA2_256', NormalizedAlias)))
    );
    CREATE UNIQUE INDEX UX_ContainerTypeAliases_Type_Hash ON dbo.ContainerTypeAliases(ContainerTypeID, AliasHash);
    CREATE INDEX IX_ContainerTypeAliases_Hash_Active ON dbo.ContainerTypeAliases(AliasHash, IsActive)
        INCLUDE (ContainerTypeID, NormalizedAlias, Alias);

    -- Supports Phase 3's transactional duplicate-house check.
    CREATE INDEX IX_Operations_BillWorkflow_HouseNumber ON dbo.Operations(HouseNumber) INCLUDE (ID, MasterOperationID) WHERE BLType = 2;

    COMMIT TRANSACTION;
    PRINT N'Document extraction and bill workflow tables, type and indexes are ready.';
END TRY
BEGIN CATCH
    IF XACT_STATE() <> 0 ROLLBACK TRANSACTION;
    THROW;
END CATCH;

