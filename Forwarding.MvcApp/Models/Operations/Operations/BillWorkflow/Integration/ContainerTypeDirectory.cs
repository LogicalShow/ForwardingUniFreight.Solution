using System;
using System.Collections.Generic;
using System.Data;
using System.Data.SqlClient;
using System.Globalization;
using System.Linq;
using BillWorkflow.Common.Abstractions;
using BillWorkflow.Common.Contracts;
using BillWorkflow.Common.Exceptions;
using BillWorkflow.Common.Services;
using BillWorkflow.Common.Validation;

namespace Forwarding.MvcApp.Models.Operations.Operations.BillWorkflow.Integration
{
    public class ContainerTypeDirectory : IContainerTypeDirectory
    {
        private readonly string connectionString;

        public ContainerTypeDirectory(string connectionString)
        {
            if (string.IsNullOrWhiteSpace(connectionString))
                throw new ArgumentException(BillWorkflowMessages.ConnectionRequired);
            this.connectionString = connectionString;
        }

        public IReadOnlyList<ContainerTypeRecord> FindExactMatches(string value, BillContext context, int actingUserId)
        {
            ReferenceSearchRules.ValidateSearch(value, 1, 1);
            using (var connection = new SqlConnection(connectionString))
            {
                connection.Open();
                var eligibility = LoadEligibility(connection, context, actingUserId);
                using (var command = connection.CreateCommand())
                {
                    // Check the full eligible scope before limiting approximate candidates.
                    command.CommandText = @"WITH MatchingTypes AS
(
 SELECT ID FROM dbo.ContainerTypes
 WHERE LTRIM(RTRIM(Code)) COLLATE Latin1_General_100_CI_AS = @Value COLLATE Latin1_General_100_CI_AS
    OR LTRIM(RTRIM(Name)) COLLATE Latin1_General_100_CI_AS = @Value COLLATE Latin1_General_100_CI_AS
    OR LTRIM(RTRIM(LocalName)) COLLATE Latin1_General_100_CI_AS = @Value COLLATE Latin1_General_100_CI_AS
    OR LTRIM(RTRIM(ISOCode)) COLLATE Latin1_General_100_CI_AS = @Value COLLATE Latin1_General_100_CI_AS
 UNION
 SELECT ContainerTypeID FROM dbo.ContainerTypeAliases
 WHERE IsActive = 1 AND AliasHash = @AliasHash AND NormalizedAlias = @NormalizedAlias
)
SELECT TOP (@ExactMatchLimit) t.ID, t.Code, t.Name, t.LocalName, t.ISOCode, t.Notes, a.Alias AS MatchedAlias
FROM MatchingTypes m JOIN dbo.ContainerTypes t ON t.ID = m.ID
OUTER APPLY (SELECT TOP (1) ca.Alias FROM dbo.ContainerTypeAliases ca
 WHERE ca.ContainerTypeID = t.ID AND ca.IsActive = 1 AND ca.AliasHash = @AliasHash
   AND ca.NormalizedAlias = @NormalizedAlias ORDER BY ca.ID) a
WHERE " + eligibility + " ORDER BY t.ID;";
                    command.Parameters.Add("@Value", SqlDbType.NVarChar, ReferenceSearchRules.MaximumSearchTextLength).Value = value.Trim();
                    command.Parameters.Add("@ExactMatchLimit", SqlDbType.Int).Value = ReferenceSearchRules.ExactMatchLimit;
                    var normalizedAlias = ReferenceAliasRules.Normalize(value);
                    command.Parameters.Add("@NormalizedAlias", SqlDbType.NVarChar, ReferenceSearchRules.MaximumSearchTextLength).Value = normalizedAlias;
                    command.Parameters.Add("@AliasHash", SqlDbType.Binary, 32).Value = ReferenceAliasRules.GetHash(normalizedAlias);
                    return ReadContainerTypes(command, true);
                }
            }
        }

        public ContainerTypeSearchResult FindCandidates(string value, BillContext context, int actingUserId)
        {
            ReferenceSearchRules.ValidateSearch(value, 1, 1);
            var words = ContainerTypeResolver.GetSearchWords(value)
                .OrderByDescending(word => word.Length).Take(ReferenceSearchRules.MaximumSearchWords).ToList();
            if (words.Count == 0) return new ContainerTypeSearchResult();
            var fragments = words.SelectMany(word => Enumerable.Range(0, Math.Max(1, word.Length - 2))
                .Select(index => word.Substring(index, Math.Min(3, word.Length)))).Distinct().ToList();
            using (var connection = new SqlConnection(connectionString))
            {
                connection.Open();
                var eligibility = LoadEligibility(connection, context, actingUserId);
                using (var command = connection.CreateCommand())
                {
                    var conditions = new List<string>();
                    var wordScores = new List<string>();
                    for (var index = 0; index < words.Count; index++)
                        wordScores.Add("CASE WHEN " + AddSearchCondition(command, "@Word" + index, words[index]) + " THEN 1 ELSE 0 END");
                    for (var index = 0; index < fragments.Count; index++)
                        conditions.Add(AddSearchCondition(command, "@Fragment" + index, fragments[index]));
                    command.CommandText = "SELECT TOP (@Limit) t.ID, t.Code, t.Name, t.LocalName, t.ISOCode, t.Notes FROM dbo.ContainerTypes t WHERE " +
                        eligibility + " AND (" + string.Join(" OR ", conditions) + ") ORDER BY (" +
                        string.Join(" + ", wordScores) + ") DESC, (" +
                        string.Join(" + ", conditions.Select(condition => "CASE WHEN " + condition + " THEN 1 ELSE 0 END")) + ") DESC, t.ID;";
                    command.Parameters.Add("@Limit", SqlDbType.Int).Value = ReferenceSearchRules.CandidateSearchLimit + 1;
                    var records = ReadContainerTypes(command);
                    return new ContainerTypeSearchResult
                    {
                        ContainerTypes = records.Take(ReferenceSearchRules.CandidateSearchLimit).ToList(),
                        IsLimited = records.Count > ReferenceSearchRules.CandidateSearchLimit
                    };
                }
            }
        }

        public ContainerTypeLookupPage Search(string searchText, int page, int pageSize, BillContext context, int actingUserId)
        {
            ReferenceSearchRules.ValidateSearch(searchText, page, pageSize);
            using (var connection = new SqlConnection(connectionString))
            {
                connection.Open();
                var eligibility = LoadEligibility(connection, context, actingUserId);
                using (var command = connection.CreateCommand())
                {
                    command.CommandText = @"
SELECT ID, Code, Name, LocalName, ISOCode, Notes FROM
(
 SELECT t.ID, t.Code, t.Name, t.LocalName, t.ISOCode, t.Notes,
        ROW_NUMBER() OVER (ORDER BY t.Code, t.ID) AS RowNumber
 FROM dbo.ContainerTypes t WHERE " + eligibility + " AND " + AddSearchCondition(command, "@Text", searchText.Trim()) + @"
) AS Matches WHERE RowNumber > @Skip AND RowNumber <= @LastRow ORDER BY RowNumber;";
                    var skip = (page - 1) * pageSize;
                    command.Parameters.Add("@Skip", SqlDbType.Int).Value = skip;
                    command.Parameters.Add("@LastRow", SqlDbType.Int).Value = skip + pageSize + 1;
                    var records = ReadContainerTypes(command);
                    return new ContainerTypeLookupPage
                    {
                        Page = page, PageSize = pageSize, HasMore = records.Count > pageSize,
                        ContainerTypes = records.Take(pageSize).ToList()
                    };
                }
            }
        }

        public ContainerTypeRecord GetById(int containerTypeId, BillContext context, int actingUserId)
        {
            if (containerTypeId <= 0) throw new ArgumentException(BillWorkflowMessages.ContainerTypeIdRequired);
            using (var connection = new SqlConnection(connectionString))
            {
                connection.Open();
                return GetById(containerTypeId, context, actingUserId, connection, null);
            }
        }

        internal ContainerTypeRecord GetById(int containerTypeId, BillContext context, int actingUserId,
            SqlConnection connection, SqlTransaction transaction)
        {
            var eligibility = LoadEligibility(connection, context, actingUserId, transaction);
            using (var command = connection.CreateCommand())
            {
                command.Transaction = transaction;
                command.CommandText = "SELECT t.ID, t.Code, t.Name, t.LocalName, t.ISOCode, t.Notes FROM dbo.ContainerTypes t WHERE " +
                    eligibility + " AND t.ID = @ContainerTypeID;";
                command.Parameters.Add("@ContainerTypeID", SqlDbType.Int).Value = containerTypeId;
                return ReadContainerTypes(command).SingleOrDefault();
            }
        }

        private static string LoadEligibility(SqlConnection connection, BillContext context, int actingUserId,
            SqlTransaction transaction = null)
        {
            long masterId;
            if (context == null || !long.TryParse(context.ParentReference, NumberStyles.None,
                CultureInfo.InvariantCulture, out masterId) || masterId <= 0 || actingUserId <= 0)
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.InvalidContainerTypeScope, BillWorkflowMessages.InvalidContainerTypeScope);
            using (var command = connection.CreateCommand())
            {
                command.Transaction = transaction;
                // Operation visibility is authorized by the workflow service, as for the port directory.
                command.CommandText = @"SELECT 1 FROM dbo.Operations o CROSS JOIN dbo.Users u
WHERE o.ID = @MasterID AND u.ID = @UserID AND ISNULL(u.IsInactive, 0) = 0;";
                command.Parameters.Add("@MasterID", SqlDbType.BigInt).Value = masterId;
                command.Parameters.Add("@UserID", SqlDbType.Int).Value = actingUserId;
                if (command.ExecuteScalar() == null)
                    throw new DocumentReviewException(DocumentReviewFailure.Forbidden,
                        BillWorkflowCodes.InvalidContainerTypeScope, BillWorkflowMessages.InvalidContainerTypeScope);
            }
            return "ISNULL(t.IsInactive, 0) = 0";
        }

        private static string AddSearchCondition(SqlCommand command, string parameter, string value)
        {
            command.Parameters.Add(parameter, SqlDbType.NVarChar, ReferenceSearchRules.MaximumSearchTextLength * 2 + 2)
                .Value = "%" + EscapeSearchText(value) + "%";
            return "(t.Code COLLATE Latin1_General_100_CI_AS LIKE " + parameter + " ESCAPE N'~' OR " +
                "t.Name COLLATE Latin1_General_100_CI_AS LIKE " + parameter + " ESCAPE N'~' OR " +
                "t.LocalName COLLATE Latin1_General_100_CI_AS LIKE " + parameter + " ESCAPE N'~' OR " +
                "t.ISOCode COLLATE Latin1_General_100_CI_AS LIKE " + parameter + " ESCAPE N'~' OR " +
                "t.Notes COLLATE Latin1_General_100_CI_AS LIKE " + parameter + " ESCAPE N'~')";
        }

        private static string EscapeSearchText(string value)
        {
            return value.Replace("~", "~~").Replace("%", "~%").Replace("_", "~_").Replace("[", "~[");
        }

        private static List<ContainerTypeRecord> ReadContainerTypes(SqlCommand command, bool readAlias = false)
        {
            var result = new List<ContainerTypeRecord>();
            using (var reader = command.ExecuteReader())
                while (reader.Read())
                    result.Add(new ContainerTypeRecord
                    {
                        Id = Convert.ToInt32(reader["ID"], CultureInfo.InvariantCulture),
                        Code = reader["Code"] as string, Name = reader["Name"] as string,
                        LocalName = reader["LocalName"] as string, ISOCode = reader["ISOCode"] as string,
                        Notes = reader["Notes"] as string,
                        MatchedAlias = readAlias ? reader["MatchedAlias"] as string : null
                    });
            return result;
        }
    }
}
