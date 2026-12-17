using System;
using System.Collections.Generic;
using System.Collections.ObjectModel;
using BillWorkflow.Common.Contracts;
using BillWorkflow.Common.Exceptions;
using BillWorkflow.Common.Validation;

namespace Forwarding.MvcApp.Models.Operations.Operations.BillWorkflow.Integration
{
    // Expands accepted group decisions into container positions. No database calls or writes.
    public class ContainerTypeAssignmentBuilder
    {
        public IReadOnlyDictionary<int, int> Build(IReadOnlyList<ReferenceResolution> references)
        {
            var assignments = new Dictionary<int, int>();
            var lookupKeys = new HashSet<string>(StringComparer.Ordinal);
            foreach (var saved in references ?? new List<ReferenceResolution>())
            {
                if (!IsContainerReference(saved)) continue;
                ValidateReference(saved);
                var lookupKey = saved.Reference.LookupKey;
                if (!lookupKeys.Add(lookupKey)) throw InvalidSelections(lookupKey);

                foreach (var index in saved.Source.ItemIndexes)
                {
                    if (assignments.ContainsKey(index)) throw InvalidSelections(lookupKey);
                    assignments.Add(index, saved.Reference.Id.Value);
                }
            }
            return new ReadOnlyDictionary<int, int>(assignments);
        }

        private static bool IsContainerReference(ReferenceResolution result)
        {
            if (result == null) return false;
            if (result.ResolverKey == ResolverKeys.ContainerType) return true;
            var reference = result.Reference;
            return reference != null && (reference.Role == ReferenceRoles.ContainerType ||
                (reference.LookupKey ?? "").StartsWith(ContainerTypeLookup.LookupKeyPrefix, StringComparison.Ordinal));
        }

        private static void ValidateReference(ReferenceResolution saved)
        {
            var reference = saved.Reference;
            if (reference == null || string.IsNullOrWhiteSpace(reference.LookupKey) ||
                reference.Id.GetValueOrDefault() <= 0 || reference.Role != ReferenceRoles.ContainerType ||
                saved.ResolverKey != ResolverKeys.ContainerType || saved.SourceParty != null)
                throw InvalidSelections(reference?.LookupKey);

            var source = saved.Source;
            if (source == null || source.FieldPath != ContainerTypeLookup.FieldPath ||
                source.ItemIndexes == null || source.ItemIndexes.Count == 0)
                throw InvalidSelections(reference.LookupKey);

            if (!saved.ResolutionMethod.HasValue || !Enum.IsDefined(typeof(ResolutionMethod), saved.ResolutionMethod.Value) ||
                saved.ConfirmedBy.GetValueOrDefault() <= 0 || !saved.ConfirmedAt.HasValue)
                throw InvalidSelections(reference.LookupKey);
        }

        private static DocumentReviewException InvalidSelections(string lookupKey = null)
        {
            return new DocumentReviewException(DocumentReviewFailure.Conflict,
                BillWorkflowCodes.ContainerTypeSelectionsInvalid, BillWorkflowMessages.ContainerTypeSelectionsInvalid,
                new List<ValidationIssue>
                {
                    new ValidationIssue
                    {
                        Code = BillWorkflowCodes.ContainerTypeSelectionsInvalid,
                        FieldPath = ValidationIssue.ResolvedReferencePath(lookupKey),
                        Message = BillWorkflowMessages.ContainerTypeSelectionsInvalid
                    }
                });
        }
    }
}
