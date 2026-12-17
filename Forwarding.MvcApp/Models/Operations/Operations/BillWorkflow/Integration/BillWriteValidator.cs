using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using BillWorkflow.Common.Contracts;
using BillWorkflow.Common.Validation;

namespace Forwarding.MvcApp.Models.Operations.Operations.BillWorkflow.Integration
{
    // Business rules for prepared sources; scanned fields belong to BillDataValidator.
    // ID eligibility is checked during preparation;
    // duplicate bills and master-container reuse must be checked in the write transaction.
    public class BillWriteValidator
    {
        public List<ValidationIssue> Validate(BillWriteSources sources)
        {
            var issues = new List<ValidationIssue>();
            if (!HasRequiredSources(sources))
            {
                AddIssue(issues, BillWorkflowCodes.BillWriteSourcesRequired, "",
                    BillWorkflowMessages.BillWriteSourcesRequired);
                return issues;
            }

            ValidateMaster(sources, issues);
            ValidateParties(sources, issues);
            ValidatePort(sources.PortOfLoading, ReferenceRoles.PortOfLoading, issues);
            ValidatePort(sources.PortOfDischarge, ReferenceRoles.PortOfDischarge, issues);
            ValidateContainerAssignments(sources, issues);
            return issues;
        }

        private static bool HasRequiredSources(BillWriteSources sources)
        {
            return sources != null && sources.Review != null && sources.Review.Bill != null &&
                sources.Review.Context != null && sources.Master != null &&
                sources.PortOfLoading != null && sources.PortOfDischarge != null &&
                sources.Review.Bill.Containers != null && sources.ContainerTypeIds != null;
        }

        private static void ValidateMaster(BillWriteSources sources, List<ValidationIssue> issues)
        {
            var review = sources.Review;
            var master = sources.Master;
            if (review.DocumentReviewId == Guid.Empty || review.BillReviewId == Guid.Empty || review.Version <= 0)
                AddIssue(issues, BillWorkflowCodes.BillWriteSourcesRequired, "BillReviewId",
                    BillWorkflowMessages.BillWriteSourcesRequired);

            long masterId;
            if (master.MasterOperationID <= 0 || string.IsNullOrWhiteSpace(master.Version) ||
                !long.TryParse(review.Context.ParentReference, NumberStyles.None, CultureInfo.InvariantCulture, out masterId) ||
                masterId != master.MasterOperationID || master.Version != review.Context.Version ||
                review.Context.Direction != OperationCodes.GetDirectionName(master.DirectionType))
                AddIssue(issues, BillWorkflowCodes.MasterContextChanged, "Master",
                    BillWorkflowMessages.MasterContextChanged);
            if (!OperationCodes.IsSupportedDirection(master.DirectionType))
                AddIssue(issues, BillWorkflowCodes.UnsupportedDirection, "Master.DirectionType",
                    BillWorkflowMessages.UnsupportedDirection);
            if (master.TransportType != OperationCodes.OceanTransport)
                AddIssue(issues, BillWorkflowCodes.BillWriteTransportNotSupported, "Master.TransportType",
                    BillWorkflowMessages.BillWriteTransportNotSupported);
            if (!master.ShipmentType.HasValue || master.ShipmentType.Value <= 0)
                AddIssue(issues, BillWorkflowCodes.BillWriteShipmentTypeRequired, "Master.ShipmentType",
                    BillWorkflowMessages.BillWriteShipmentTypeRequired);
        }

        private static void ValidateParties(BillWriteSources sources, List<ValidationIssue> issues)
        {
            if (sources.ShipperID <= 0)
                AddIssue(issues, BillWorkflowCodes.RequiredReferencesNotConfirmed, nameof(sources.ShipperID),
                    string.Format(CultureInfo.InvariantCulture, BillWorkflowMessages.RequiredReferencesNotConfirmed,
                        ReferenceRoles.GetDisplayName(ReferenceRoles.Shipper)));
            if (sources.ConsigneeID <= 0)
                AddIssue(issues, BillWorkflowCodes.RequiredReferencesNotConfirmed, nameof(sources.ConsigneeID),
                    string.Format(CultureInfo.InvariantCulture, BillWorkflowMessages.RequiredReferencesNotConfirmed,
                        ReferenceRoles.GetDisplayName(ReferenceRoles.Consignee)));
        }

        private static void ValidatePort(PortRecord port, string field, List<ValidationIssue> issues)
        {
            if (port.Id <= 0)
                AddIssue(issues, BillWorkflowCodes.PortNotAvailable, field, BillWorkflowMessages.PortNotAvailable);
            if (!port.CountryID.HasValue || port.CountryID.Value <= 0)
                AddIssue(issues, BillWorkflowCodes.BillWritePortCountryRequired, field + ".CountryID",
                    BillWorkflowMessages.BillWritePortCountryRequired);
        }

        private static void ValidateContainerAssignments(BillWriteSources sources, List<ValidationIssue> issues)
        {
            var containers = sources.Review.Bill.Containers;
            for (int index = 0; index < containers.Count; index++)
            {
                int typeId;
                if (!sources.ContainerTypeIds.TryGetValue(index, out typeId) || typeId <= 0)
                    AddIssue(issues, BillWorkflowCodes.ContainerTypeNotAvailable,
                        "Containers[" + index.ToString(CultureInfo.InvariantCulture) + "].Type",
                        BillWorkflowMessages.ContainerTypeNotAvailable);
            }
            if (sources.ContainerTypeIds.Keys.Any(index => index < 0 || index >= containers.Count))
                AddIssue(issues, BillWorkflowCodes.ContainerTypeAssignmentsInvalid, nameof(sources.ContainerTypeIds),
                    BillWorkflowMessages.ContainerTypeAssignmentsInvalid);
        }

        private static void AddIssue(List<ValidationIssue> issues, string code, string field, string message)
        {
            issues.Add(new ValidationIssue { Code = code, FieldPath = field, Message = message });
        }
    }
}
