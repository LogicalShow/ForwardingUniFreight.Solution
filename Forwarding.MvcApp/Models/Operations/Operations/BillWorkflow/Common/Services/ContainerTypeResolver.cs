using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text;
using System.Text.RegularExpressions;
using BillWorkflow.Common.Abstractions;
using BillWorkflow.Common.Contracts;
using BillWorkflow.Common.Exceptions;
using BillWorkflow.Common.Validation;

namespace BillWorkflow.Common.Services
{
    public class ContainerTypeResolver : IReferenceResolver
    {
        public const decimal MinimumSuggestionScore = 75m;
        private const int MaximumSuggestions = 3;
        private readonly IContainerTypeDirectory containerTypes;

        public ContainerTypeResolver(IContainerTypeDirectory containerTypes)
        {
            if (containerTypes == null) throw new ArgumentNullException("containerTypes");
            this.containerTypes = containerTypes;
        }

        public ReferenceMatchResult Resolve(BillLookupRequirement requirement, BillContext context, int actingUserId)
        {
            if (requirement == null || context == null)
                throw new ArgumentNullException(BillWorkflowMessages.LookupInputsRequired);
            if (requirement.ResolverKey != "ContainerType")
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.UnsupportedContainerTypeLookup, BillWorkflowMessages.UnsupportedContainerTypeLookup);

            var result = new ReferenceMatchResult();
            var value = requirement.SearchValue;
            if (!ReferenceSearchRules.HasSearchValue(value) || !ContainerTypeGrouping.HasTypeValue(value)) return result;

            var exact = containerTypes.FindExactMatches(value.Trim(), context, actingUserId)
                .GroupBy(type => type.Id).Select(group => group.First()).ToList();
            if (exact.Count == 1 && IsStrictExact(value, exact[0]))
            {
                var type = exact[0];
                result.Match = new ReferenceOption
                {
                    Id = type.Id, Code = type.Code, Name = type.Name, LocalName = type.LocalName
                };
                result.ResolutionMethod = IsDirectMatch(value, type)
                    ? ResolutionMethod.AutomaticExactMatch : ResolutionMethod.AutomaticAliasMatch;
                return result;
            }
            if (exact.Count > 1)
            {
                result.Candidates = RankCandidates(value, exact, false);
                return result;
            }

            var search = containerTypes.FindCandidates(value.Trim(), context, actingUserId);
            result.CandidateSearchLimited = search.IsLimited;
            result.Candidates = RankCandidates(value, exact.Concat(search.ContainerTypes), true);
            return result;
        }

        // Short labels need both numeric size and letter tokens: 40HC becomes 40 and HC.
        public static List<string> GetSearchWords(string value)
        {
            return Regex.Matches((value ?? "").ToUpperInvariant(), @"\p{L}+|\d+")
                .Cast<Match>().Select(match => match.Value).Where(word => word.Length >= 2).Distinct().ToList();
        }

        private static bool IsDirectMatch(string value, ContainerTypeRecord type)
        {
            return IsStrictExact(value, type.Code) || IsStrictExact(value, type.Name) ||
                IsStrictExact(value, type.LocalName) || IsStrictExact(value, type.ISOCode);
        }

        private static bool IsStrictExact(string value, ContainerTypeRecord type)
        {
            return IsDirectMatch(value, type) || IsAliasMatch(value, type);
        }

        private static bool IsStrictExact(string left, string right)
        {
            return right != null && string.Equals(left.Trim(), right.Trim(), StringComparison.OrdinalIgnoreCase);
        }

        private static bool IsAliasMatch(string value, ContainerTypeRecord type)
        {
            return !string.IsNullOrEmpty(type.MatchedAlias) &&
                ReferenceAliasRules.Normalize(value) == ReferenceAliasRules.Normalize(type.MatchedAlias);
        }

        private static List<ReferenceCandidate> RankCandidates(string value, IEnumerable<ContainerTypeRecord> records,
            bool applyMinimumScore)
        {
            return records.GroupBy(type => type.Id).Select(group => group.First())
                .Where(type => !applyMinimumScore || HasCompatibleSize(value, type))
                .Select(type => CreateCandidate(value, type))
                .Where(candidate => !applyMinimumScore || candidate.Score >= MinimumSuggestionScore)
                .OrderByDescending(candidate => candidate.Score).ThenBy(candidate => candidate.Id)
                .Take(MaximumSuggestions).ToList();
        }

        private static ReferenceCandidate CreateCandidate(string value, ContainerTypeRecord type)
        {
            var fields = new[] { type.Code, type.Name, type.LocalName, type.ISOCode, type.Notes };
            var names = new[] { "Code", "Name", "LocalName", "ISOCode", "Notes" };
            var score = 0m;
            var matchedField = "Code";
            for (var index = 0; index < fields.Length; index++)
            {
                var fieldScore = CalculateSimilarity(value, fields[index]);
                if (fieldScore <= score) continue;
                score = fieldScore;
                matchedField = names[index];
            }
            if (IsAliasMatch(value, type))
            {
                score = 100m;
                matchedField = "Alias";
            }
            return new ReferenceCandidate
            {
                Id = type.Id, Code = type.Code, Name = type.Name, LocalName = type.LocalName,
                Score = score, MatchedField = matchedField
            };
        }

        private static bool HasCompatibleSize(string value, ContainerTypeRecord type)
        {
            var inputSize = GetSize(value);
            var typeSize = GetSize(type.Code) ?? GetSize(type.Name) ?? GetSize(type.LocalName);
            return inputSize == null || typeSize == null || inputSize == typeSize;
        }

        private static string GetSize(string value)
        {
            // ISO size/type codes are not literal lengths: 45G1 does not mean 45 feet.
            var normalized = NormalizeForSuggestions(value);
            if (Regex.IsMatch(normalized, @"^\d{2}[A-Z]\d$")) return null;
            var match = Regex.Match(value ?? "", @"(?<!\d)\d{2,3}(?!\d)");
            return match.Success ? match.Value : null;
        }

        private static decimal CalculateSimilarity(string value, string candidate)
        {
            var input = NormalizeForSuggestions(value);
            var target = NormalizeForSuggestions(candidate);
            if (input.Length == 0 || target.Length == 0) return 0m;
            return 100m * (1m - (decimal)LevenshteinDistance(input, target) / Math.Max(input.Length, target.Length));
        }

        private static string NormalizeForSuggestions(string value)
        {
            var result = new StringBuilder();
            foreach (var character in (value ?? "").Normalize(NormalizationForm.FormD))
            {
                if (CharUnicodeInfo.GetUnicodeCategory(character) == UnicodeCategory.NonSpacingMark) continue;
                if (char.IsLetterOrDigit(character)) result.Append(char.ToUpperInvariant(character));
            }
            return result.ToString();
        }

        private static int LevenshteinDistance(string left, string right)
        {
            var previous = Enumerable.Range(0, right.Length + 1).ToArray();
            for (var row = 1; row <= left.Length; row++)
            {
                var current = new int[right.Length + 1];
                current[0] = row;
                for (var column = 1; column <= right.Length; column++)
                    current[column] = Math.Min(Math.Min(current[column - 1] + 1, previous[column] + 1),
                        previous[column - 1] + (left[row - 1] == right[column - 1] ? 0 : 1));
                previous = current;
            }
            return previous[right.Length];
        }
    }
}
