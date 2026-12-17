using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text.RegularExpressions;
using BillWorkflow.Common.Contracts;

namespace BillWorkflow.Common.Services
{
    public static class ContainerTypeGrouping
    {
        public static BillReferenceStep CreateStep(IReadOnlyList<Container> containers)
        {
            if (containers == null || containers.Count == 0) return null;

            var lookups = new List<BillReferenceLookup>();
            var groups = new Dictionary<string, BillReferenceLookup>(StringComparer.OrdinalIgnoreCase);
            for (int index = 0; index < containers.Count; index++)
            {
                var container = containers[index];
                var value = container == null ? null : container.Type;
                var normalized = Normalize(value);
                var missingType = IsMissingType(normalized);
                BillReferenceLookup lookup;
                // Missing/placeholder text cannot establish that two types are equivalent.
                if (missingType || !groups.TryGetValue(normalized, out lookup))
                {
                    lookup = new BillReferenceLookup
                    {
                        LookupKey = ContainerTypeLookup.LookupKeyPrefix + lookups.Count.ToString(CultureInfo.InvariantCulture),
                        Role = ReferenceRoles.ContainerType,
                        SearchValue = value,
                        Source = new BillLookupSource(ContainerTypeLookup.FieldPath)
                    };
                    lookups.Add(lookup);
                    if (!missingType) groups.Add(normalized, lookup);
                }
                lookup.Source.ItemIndexes.Add(index);
            }
            return new BillReferenceStep { StepKey = ContainerTypeLookup.StepKey, Lookups = lookups.AsReadOnly() };
        }

        private static string Normalize(string value)
        {
            if (string.IsNullOrWhiteSpace(value)) return "";
            // Preserve numbers and punctuation; size/type aliases belong to the resolver.
            return Regex.Replace(value.Trim(), @"\s+", " ");
        }

        public static bool HasTypeValue(string value)
        {
            return !IsMissingType(Normalize(value));
        }

        private static bool IsMissingType(string value)
        {
            return value.Length == 0 || string.Equals(value, "UNKNOWN", StringComparison.OrdinalIgnoreCase) ||
                string.Equals(value, "N/A", StringComparison.OrdinalIgnoreCase);
        }
    }
}
