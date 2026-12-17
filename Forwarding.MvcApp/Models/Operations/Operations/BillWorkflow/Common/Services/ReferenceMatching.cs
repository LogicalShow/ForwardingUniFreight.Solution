using System;
using System.Collections.Generic;
using System.Linq;
using BillWorkflow.Common.Contracts;
using BillWorkflow.Common.Validation;

namespace BillWorkflow.Common.Services
{
    internal static class ReferenceMatching
    {
        public const decimal MinimumSuggestionScore = 75m;

        public static List<ReferenceCandidate> GetTopCandidates(
            IEnumerable<ReferenceCandidate> candidates, bool applyMinimumScore)
        {
            // Ambiguous exact matches bypass the minimum score.
            if (applyMinimumScore)
                candidates = candidates.Where(candidate => candidate.Score >= MinimumSuggestionScore);

            return candidates.OrderByDescending(candidate => candidate.Score)
                .ThenBy(candidate => candidate.Id)
                .Take(ReferenceSearchRules.MaximumSuggestions)
                .ToList();
        }

        public static decimal CalculateEditSimilarity(string first, string second)
        {
            if (string.IsNullOrEmpty(first) || string.IsNullOrEmpty(second)) return 0m;

            var distance = LevenshteinDistance(first, second);
            var length = Math.Max(first.Length, second.Length);
            return 100m * (1m - (decimal)distance / length);
        }

        public static int LevenshteinDistance(string first, string second)
        {
            var previous = Enumerable.Range(0, second.Length + 1).ToArray();
            var current = new int[second.Length + 1];
            for (var row = 1; row <= first.Length; row++)
            {
                current[0] = row;
                for (var column = 1; column <= second.Length; column++)
                {
                    var substitution = previous[column - 1] + (first[row - 1] == second[column - 1] ? 0 : 1);
                    current[column] = Math.Min(Math.Min(previous[column] + 1, current[column - 1] + 1), substitution);
                }
                var swap = previous;
                previous = current;
                current = swap;
            }
            return previous[second.Length];
        }
    }
}
