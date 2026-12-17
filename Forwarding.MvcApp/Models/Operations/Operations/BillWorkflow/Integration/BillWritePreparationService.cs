using System;
using System.Collections.Generic;
using System.Linq;
using BillWorkflow.Common.Abstractions;
using BillWorkflow.Common.Contracts;
using BillWorkflow.Common.Exceptions;
using BillWorkflow.Common.Services;
using BillWorkflow.Common.Validation;

namespace Forwarding.MvcApp.Models.Operations.Operations.BillWorkflow.Integration
{
    public class BillWritePreparationService
    {
        private readonly int userId;
        private readonly DocumentReviewService reviewService;
        private readonly BillContextProvider contextProvider;
        private readonly IPortDirectory ports;
        private readonly IContainerTypeDirectory containerTypes;

        public BillWritePreparationService(int userId, DocumentReviewService reviewService,
            BillContextProvider contextProvider, IPortDirectory ports, IContainerTypeDirectory containerTypes)
        {
            if (reviewService == null || contextProvider == null || ports == null || containerTypes == null)
                throw new ArgumentNullException(BillWorkflowMessages.ServiceDependenciesRequired);
            this.userId = userId;
            this.reviewService = reviewService;
            this.contextProvider = contextProvider;
            this.ports = ports;
            this.containerTypes = containerTypes;
        }

        public BillWriteSet Prepare(Guid billReviewId, int expectedVersion)
        {
            var sources = LoadSources(billReviewId, expectedVersion);
            return new BillWriteSetBuilder().Build(sources);
        }

        private BillWriteSources LoadSources(Guid billReviewId, int expectedVersion)
        {
            // Preserves the existing review, access, source, reference and version checkpoints.
            var review = reviewService.GetConfirmedBill(billReviewId, expectedVersion);
            var master = contextProvider.LoadMasterOperationContext(review.Context, userId);
            if (master.TransportType != OperationCodes.OceanTransport)
                throw new DocumentReviewException(DocumentReviewFailure.InvalidInput,
                    BillWorkflowCodes.BillWriteTransportNotSupported, BillWorkflowMessages.BillWriteTransportNotSupported);

            var shipperId = GetConfirmedReferenceId(review, ReferenceRoles.Shipper);
            var consigneeId = GetConfirmedReferenceId(review, ReferenceRoles.Consignee);
            var loadingPort = RequirePort(review, ReferenceRoles.PortOfLoading);
            var dischargePort = RequirePort(review, ReferenceRoles.PortOfDischarge);
            var containerTypeIds = GetContainerTypeIdsByIndex(review);
            return new BillWriteSources
            {
                Review = review, Master = master, ShipperID = shipperId, ConsigneeID = consigneeId,
                PortOfLoading = loadingPort, PortOfDischarge = dischargePort, ContainerTypeIds = containerTypeIds
            };
        }

        private IReadOnlyDictionary<int, int> GetContainerTypeIdsByIndex(ConfirmedBill review)
        {
            var assignments = new ContainerTypeAssignmentBuilder().Build(review.ReferenceResolutions);
            foreach (var typeId in assignments.Values.Distinct())
                if (containerTypes.GetById(typeId, review.Context, userId) == null)
                    throw new DocumentReviewException(DocumentReviewFailure.Conflict,
                        BillWorkflowCodes.ContainerTypeNotAvailable, BillWorkflowMessages.ContainerTypeNotAvailable);
            return assignments;
        }

        private PortRecord RequirePort(ConfirmedBill review, string role)
        {
            var selected = ports.GetById(GetConfirmedReferenceId(review, role), review.Context, userId);
            if (selected == null)
                throw new DocumentReviewException(DocumentReviewFailure.Conflict,
                    BillWorkflowCodes.PortNotAvailable, BillWorkflowMessages.PortNotAvailable);
            return selected;
        }

        private static int GetConfirmedReferenceId(ConfirmedBill review, string role)
        {
            var saved = review.ReferenceResolutions.SingleOrDefault(result => result.Reference.Role == role);
            if (saved == null || !saved.Reference.Id.HasValue || saved.Reference.Id.Value <= 0)
                throw new DocumentReviewException(DocumentReviewFailure.Conflict,
                    BillWorkflowCodes.RequiredReferencesNotConfirmed,
                    string.Format(BillWorkflowMessages.RequiredReferencesNotConfirmed, ReferenceRoles.GetDisplayName(role)));
            return saved.Reference.Id.Value;
        }
    }
}
